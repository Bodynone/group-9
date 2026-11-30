from datetime import UTC, datetime, timedelta
import json

from fastapi.testclient import TestClient
import pytest

from backend.app import create_app
from backend.classroom import MEDIA, grade
from backend.config import Settings

BASE = "/api/classroom"
COURSE = BASE + "/courses/software-engineering"
TEACHER_PASSWORD = "test-teacher-pass"
STUDENT_PASSWORD = "test-student-pass"


def sign_in(app, role):
    client = TestClient(app)
    response = client.post(BASE + "/login", json={
        "login": f"demo-{role}", "password": TEACHER_PASSWORD if role == "teacher" else STUDENT_PASSWORD,
    })
    assert response.status_code == 200, response.text
    assert "HttpOnly" in response.headers["set-cookie"]
    return client


@pytest.fixture
def classroom(tmp_path):
    app = create_app(Settings(database_path=tmp_path / "classroom.sqlite3"))
    assert app.state.classroom.seed(TEACHER_PASSWORD, STUDENT_PASSWORD)
    assert not app.state.classroom.seed("unchanged-teacher", "unchanged-student")
    yield app, sign_in(app, "teacher"), sign_in(app, "student")
    app.state.store.close()


def test_roles_scope_password_and_graph(classroom):
    app, teacher, student = classroom
    anon = TestClient(app)
    assert anon.get(COURSE).status_code == 401
    assert student.get(COURSE + "/dashboard").status_code == 403
    assert student.post(COURSE + "/chapters", json={"title": "越权"}).status_code == 403
    assert teacher.post(BASE + "/login", json={"login": "demo-teacher", "password": "wrong"}).status_code == 401
    assert teacher.post(BASE + "/courses", json={"title": "第二门课程"},
                        headers={"origin": "https://other.example"}).status_code == 403
    separate = teacher.post(BASE + "/courses", json={"title": "第二门课程"}).json()
    assert student.get(BASE + "/courses/" + separate["id"]).status_code == 404
    info = student.get(COURSE).json()
    assert len(info["topics"]) == 30 and len(info["chapters"]) == 3 and len(info["edges"]) >= 40
    assert teacher.post(COURSE + "/edges", json={"prerequisite": "recovery", "topic": "stakeholders"}).status_code == 409
    assert len(teacher.get(COURSE + "/bank").json()) == 120
    practice = student.get(COURSE + "/topics/verification/practice")
    assert practice.status_code == 200 and len(practice.json()) == 4
    assert student.get(COURSE + "/bank").status_code == 403
    with app.state.store._snapshot():
        users = app.state.classroom.rows("SELECT password,salt FROM cl_users")
        assert all(isinstance(row["password"], bytes) and len(row["salt"]) == 16 for row in users)
    assert student.post(BASE + "/logout").status_code == 200
    assert student.get(COURSE).status_code == 401


def test_installed_legacy_guard(tmp_path, monkeypatch):
    monkeypatch.setenv("CLASSROOM_REQUIRE_LOGIN", "1")
    app = create_app(Settings(database_path=tmp_path / "guard.sqlite3"))
    try:
        app.state.classroom.seed(TEACHER_PASSWORD, STUDENT_PASSWORD)
        assert TestClient(app).get("/api/v2/courses").status_code == 401
        assert sign_in(app, "student").get("/api/v2/courses").status_code == 403
        assert sign_in(app, "teacher").get("/api/v2/courses").status_code == 200
        assert TestClient(app).get("/api/health").status_code == 200
    finally:
        app.state.store.close()


def test_resources_range_progress_and_retrieval(classroom):
    _, teacher, student = classroom
    args = {"params": {"topic": "verification", "title": "课程补充讲义"}}
    assert teacher.post(COURSE + "/resources/pdf", content=b"bad", **args).status_code == 415
    assert student.post(COURSE + "/resources/pdf", content=b"bad", **args).status_code == 403
    uploaded = teacher.post(COURSE + "/resources/pdf", content=(MEDIA / "verification.pdf").read_bytes(), **args)
    assert uploaded.status_code == 201, uploaded.text
    file_path = COURSE + "/resources/" + uploaded.json()["id"] + "/file"
    assert student.get(file_path).headers["content-type"] == "application/pdf"
    assert "attachment" in student.get(file_path, params={"download": "true"}).headers["content-disposition"]
    assert teacher.post(COURSE + "/resources/video", content=b"bad", **args).status_code == 415
    video = teacher.post(COURSE + "/resources/video", content=(MEDIA / "verification.mp4").read_bytes(), **args)
    assert video.status_code == 201 and video.json()["duration"] == 48
    path = COURSE + "/resources/" + video.json()["id"]
    ranged = student.get(path + "/file", headers={"range": "bytes=0-127"})
    assert ranged.status_code == 206 and len(ranged.content) == 128
    assert student.get(path + "/file", headers={"range": "bytes=99999999-"}).status_code == 416

    def record(number, action, start, position, millis):
        response = student.post(path + "/video", json={
            "id": f"{number:032x}", "action": action, "start": start, "position": position, "speed": 1, "milliseconds": millis,
        })
        assert response.status_code == 200, response.text
        return response.json()

    record(1, "progress", 0, 3, 3000)
    record(2, "seeked", 3, 30, 100)
    record(3, "progress", 30, 32, 2000)
    record(3, "progress", 30, 32, 2000)
    record(4, "progress", 30, 33, 3000)
    position = student.get(path + "/position").json()
    assert position["position"] == 33 and position["seconds"] == 6
    sources = student.post(COURSE + "/assistant", json={"question": "验证和确认有什么区别？", "topic": "verification"})
    assert sources.status_code == 200, sources.text
    reply = sources.json()
    assert reply["mode"] == "reference" and any(item["page"] for item in reply["sources"])
    assert student.post(COURSE + f"/assistant/{reply['event']}/feedback",
                        json={"helpful": True, "reason": "区分清楚"}).status_code == 200
    assert student.post(COURSE + "/assistant", json={"question": "今天的天气如何？"}).json()["mode"] == "unavailable"
    events = student.get(COURSE + "/events", params={"actor": "fake-teacher", "topic": "verification"}).json()
    assert {"viewed", "downloaded", "seeked", "asked", "tutor_feedback"} <= {event["verb"] for event in events}
    assert sum(event["id"] == f"{3:032x}" for event in events) == 1


def test_quiz_diagnosis_profile_and_teacher_intervention(classroom):
    app, teacher, student = classroom
    first = student.post(COURSE + "/assistant", json={"topic": "verification", "question": "验证和确认是一样的吗？"})
    assert first.status_code == 200
    attempt = student.post(COURSE + "/quizzes/demo-quiz/start").json()
    assert len(attempt["questions"]) == 4 and "answer" not in attempt["questions"][0]
    path = COURSE + "/attempts/" + attempt["id"]
    assert student.post(COURSE + "/assistant", json={"question": "验证与确认？"}).status_code == 409
    assert student.get(COURSE + "/topics/verification/practice").status_code == 409
    assert student.put(path + "/answers/invalid", json={"value": []}).status_code == 404
    correct, wrong = attempt["questions"][0]["options"]
    multi = attempt["questions"][1]["options"][1]
    for question, value in (("verification-single", [correct]), ("verification-single", [wrong]),
                            ("validation-multi", [multi]), ("validation-fill", ["实际需要"])):
        response = student.put(path + "/answers/" + question, json={"value": value, "milliseconds": 1200})
        assert response.status_code == 200, response.text
    result = student.post(path + "/submit").json()
    assert result["score"] == 37.5
    assert result["questions"][0]["edits"] == 1
    assert result["questions"][0]["milliseconds"] == 2400
    assert result == student.post(path + "/submit").json()
    assert student.post(path + "/explanation/verification-single").status_code == 200
    profile = student.get(COURSE + "/profile").json()
    weak = next(item for item in profile["mastery"] if item["topic"] == "verification")
    assert weak["category"] == "验证与确认混淆"
    assert first.json()["event"] in weak["evidence"]
    assert profile["path"] and profile["path"][-1]["topic"] == "verification"
    assert "validation" not in [step["topic"] for step in profile["path"]]
    board = teacher.get(COURSE + "/dashboard").json()
    assert board["average"] == 37.5 and board["active"] == 1
    verify = next(item for item in board["questions"] if item["id"] == "verification-single")
    assert verify["correct_rate"] == 0.0 and verify["errors"] == {wrong: 1}
    student_id = student.get(BASE + "/me").json()["user"]["id"]
    note = teacher.post(COURSE + "/interventions", json={
        "student": student_id, "topic": "verification", "message": "请对照规格检查 CSV，再结合真实用户场景复习确认。",
    })
    assert note.status_code == 201
    assert student.get(COURSE + "/profile").json()["inbox"][0]["message"].startswith("请对照")
    assert student.post(COURSE + f"/interventions/{note.json()['id']}/ack").status_code == 200
    assert teacher.get(COURSE + f"/students/{student_id}").json()["interventions"][0]["acknowledged"]
    assert teacher.post(COURSE + f"/students/{student_id}/diagnose/{attempt['id']}").status_code == 202
    assert not app.state.classroom.store._connection.in_transaction


def test_quiz_deadline_window_and_attempt_count(classroom):
    app, teacher, student = classroom
    now = datetime.now(UTC)
    form = {"title": "边界测验", "questions": ["verification-single"], "seconds": 60, "max_attempts": 2}
    future = teacher.post(COURSE + "/quizzes", json={**form, "opens": (now + timedelta(days=1)).isoformat()}).json()["id"]
    assert student.post(COURSE + f"/quizzes/{future}/start").status_code == 409
    quiz = teacher.post(COURSE + "/quizzes", json=form).json()["id"]
    url = COURSE + f"/quizzes/{quiz}/start"
    first = student.post(url).json()["id"]
    assert student.post(url, params={"restart": "true"}).json()["id"] == first
    with app.state.store.transaction():
        app.state.classroom.run("UPDATE cl_attempts SET deadline=? WHERE id=?", ((now - timedelta(seconds=1)).isoformat(), first))
    assert student.put(COURSE + f"/attempts/{first}/answers/verification-single", json={"value": []}).status_code == 409
    assert student.get(COURSE + "/profile").json()["diagnoses"][0]["attempt"] == first
    assert student.post(url).json()["result"]["score"] == 0.0
    second = student.post(url, params={"restart": "true"}).json()["id"]
    assert first != second
    student.post(COURSE + f"/attempts/{second}/submit")
    assert student.post(url, params={"restart": "true"}).status_code == 409


@pytest.mark.parametrize(("answer", "expected"), [(["甲"], .5), (["甲", "丙"], 0), (["乙", "甲"], 1)])
def test_multiselect_partial_credit(answer, expected):
    assert grade("multi", ["甲", "乙"], answer) == expected


class CourseModel:
    def __init__(self, invalid=False):
        self.invalid = invalid

    async def complete(self, messages, tools):
        payload = json.loads(messages[1]["content"])
        if "question" in payload:
            data = {"answer": "验证关注规格，确认关注真实用户的需求。", "sources": [99 if self.invalid else 1]}
        else:
            data = {"topics": [{"topic": topic["topic"], "mastery": 0.4, "category": "概念理解偏差",
                                "evidence": ["fake"] if self.invalid else topic["evidence"]}
                               for topic in payload["baseline"]["topics"]]}
        return {"content": json.dumps(data, ensure_ascii=False)}


@pytest.mark.parametrize("invalid", [False, True])
def test_model_evidence_is_checked(tmp_path, invalid):
    app = create_app(Settings(database_path=tmp_path / "model.sqlite3", api_key="test-only"), provider=CourseModel(invalid))
    try:
        app.state.classroom.seed(TEACHER_PASSWORD, STUDENT_PASSWORD)
        student = sign_in(app, "student")
        answer = student.post(COURSE + "/assistant", json={"question": "验证和确认有什么区别？"}).json()
        assert answer["mode"] == ("reference_model_unavailable" if invalid else "model")
        current = student.post(COURSE + "/quizzes/demo-quiz/start").json()
        assert student.post(COURSE + "/attempts/" + current["id"] + "/submit").status_code == 200
        diagnosis = student.get(COURSE + "/profile").json()["diagnoses"][0]
        assert diagnosis["baseline"]["topics"]
        assert bool(diagnosis["model"]) is not invalid
    finally:
        app.state.store.close()
