import csv
import io
from zipfile import ZipFile

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.assignment_gradebook import AssignmentGradebook
from test_v2 import configured, review_body, versions


def setup(settings, store):
    app = create_app(settings=settings, store=store)
    svc = app.state.v2_service
    _, assignment = configured(svc)
    return app, svc, assignment["id"]


def submit(svc, assignment, key, label="匿名-01"):
    return svc.submit({"assignment_id": assignment, "submission_label": label, "text": "初稿原文"}, key, manual=True)


def confirm(svc, job, level=None):
    payload = review_body(job)
    if level:
        for dimension in payload["dimensions"]:
            dimension["level_id"] = level
    saved = svc.review(job["id"], payload)
    return svc.confirm(job["id"], versions(saved))


def test_assignment_summary_partitions_and_exports_mixed_sources(settings, store):
    app, svc, assignment = setup(settings, store)
    _, other = configured(svc)
    batch = svc.submit({"assignment_id": assignment, "name": "+实验批次", "files": [
        {"filename": "a.txt", "submission_label": "=相同匿名号", "text": "批次原文"},
    ]}, "batch", batch=True, manual=True)
    batch_task = confirm(svc, svc.task(batch["items"][0]["task_id"]))
    single = confirm(svc, submit(svc, assignment, "single", "=相同匿名号"))
    pending = submit(svc, assignment, "pending")
    confirm(svc, submit(svc, other["id"], "other", "其他作业不要导出"))
    path = f"/api/v3/assignments/{assignment}/gradebook"
    with TestClient(app) as client:
        summary = client.get(path, params={"status": "ready", "limit": 1}).json()
        assert summary["counts"] == {"ready": 2, "pending": 1, "conflict": 0}
        assert len(summary["items"]) == 1 and summary["filtered_total"] == 2
        assert summary["items"][0]["root_id"] == single["id"]
        assert "text" not in summary["items"][0] and "text" not in summary["items"][0]["selected"]
        older = client.get(path, params={"status": "ready", "limit": 1, "offset": 1}).json()
        assert older["items"][0]["batch_name"] == "+实验批次"
        assert older["version"] == summary["version"]
        response = client.get(path + "/export-csv", params={"version": summary["version"]})
        assert response.content.startswith(b"\xef\xbb\xbf")
        assert response.headers["X-Exported-Count"] == "2" and response.headers["X-Excluded-Count"] == "1"
        rows = list(csv.DictReader(io.StringIO(response.content.decode("utf-8-sig"))))
        assert len(rows) == 2 and {row["原提交编号"] for row in rows} == {single["id"], batch_task["id"]}
        assert all(row["匿名提交号"] == "'=相同匿名号" and row["总分"] == "70.00" for row in rows)
        assert {row["来源批次"] for row in rows} == {"'+实验批次", ""}
        confirm(svc, pending)
        assert client.get(path + "/export-csv", params={"version": summary["version"]}).json()["error"]["code"] == "GRADEBOOK_CHANGED"


def test_retry_and_linear_revisions_keep_the_last_confirmed_result(settings, store):
    app, svc, assignment = setup(settings, store)
    initial = svc.submit({"assignment_id": assignment, "submission_label": "被重试稿", "text": "初稿"}, "ai")
    svc.change(initial["id"], {"status": "failed"}, "failed")
    retry = svc.retry(initial["id"], "retry")
    svc.change(retry["id"], {"status": "failed"}, "failed")
    first = confirm(svc, svc.manual(retry["id"]))
    second = app.state.learning.revise(first["id"], "修改稿", "second", manual=True)
    path = f"/api/v3/assignments/{assignment}/gradebook"
    with TestClient(app) as client:
        row = client.get(path).json()["items"][0]
        assert row["root_id"] == initial["id"] and row["attempt_count"] == 3
        assert row["selected"]["task_id"] == first["id"]
        assert row["heads"][0]["status"] == "pending_review"
        frozen = svc.store.export_task(first["id"])
        confirm(svc, second, "excellent")
        end = client.get(path).json()
        assert end["total"] == 1 and end["items"][0]["selected"]["total"] == "100.00"
        assert end["items"][0]["selected"]["revision"] == 2
        assert svc.store.export_task(first["id"]) == frozen


def test_forks_require_a_fresh_explicit_selection(settings, store):
    app, svc, assignment = setup(settings, store)
    base = confirm(svc, submit(svc, assignment, "base"))
    learning = app.state.learning
    a = confirm(svc, learning.revise(base["id"], "左分支", "a", manual=True))
    b = confirm(svc, learning.revise(base["id"], "右分支", "b", manual=True), "excellent")
    waiting = learning.revise(a["id"], "左分支继续", "a2", manual=True)
    path = f"/api/v3/assignments/{assignment}/gradebook"
    selection = f"{path}/{base['id']}/selection"
    before = {j["id"]: svc.store.export_task(j["id"]) for j in (base, a, b)}
    with TestClient(app) as client:
        conflict = client.get(path).json()
        row = conflict["items"][0]
        assert row["state"] == "conflict" and row["selected"] is None
        assert {c["task_id"] for c in row["candidates"]} == {a["id"], b["id"]}
        assert client.get(path + "/export-csv", params={"version": conflict["version"]}).status_code == 409
        body = {"task_id": a["id"], "version": row["selection_version"], "reason": "教师核对后采用左分支"}
        assert client.post(selection, json={**body, "task_id": waiting["id"]}).status_code == 422
        assert client.post(selection, json={**body, "reason": "  "}).status_code == 422
        assert client.post(selection, json=body).status_code == 201
        assert client.post(selection, json=body).status_code == 409
        after = client.get(path).json()
        assert after["items"][0]["choice"]["reason"] == body["reason"]
        assert after["items"][0]["selected"]["task_id"] == a["id"]
        assert client.get(path + "/export-csv", params={"version": after["version"]}).status_code == 200
        confirm(svc, waiting)
        reset = client.get(path).json()
        assert reset["items"][0]["state"] == "conflict" and reset["items"][0]["choice"] is None
        assert client.get(path + "/export-csv", params={"version": after["version"]}).status_code == 409
        assert {i: svc.store.export_task(i) for i in before} == before


def test_search_keeps_whole_assignment_statistics_and_export(settings, store):
    app, svc, assignment = setup(settings, store)
    lower = confirm(svc, submit(svc, assignment, "one", "Group-A"))
    confirm(svc, submit(svc, assignment, "two", "Group-B"), "excellent")
    submit(svc, assignment, "waiting", "Group-A")
    path = f"/api/v3/assignments/{assignment}/gradebook"
    with TestClient(app) as client:
        result = client.get(path, params={"q": " group-a ", "status": "ready"}).json()
        assert result["filtered_total"] == 1 and result["items"][0]["root_id"] == lower["id"]
        stats = result["statistics"]
        assert (stats["count"], stats["minimum"], stats["average"], stats["maximum"]) == (2, "70.00", "85.00", "100.00")
        assert [band["count"] for band in stats["bands"]] == [0, 0, 1, 0, 1]
        assert client.get(path, params={"q": lower["id"][:15]}).json()["filtered_total"] == 1
        csv_result = client.get(path + "/export-csv", params={"version": result["version"]})
        assert csv_result.headers["X-Exported-Count"] == "2"


def test_score_bands_and_empty_statistics():
    gradebook = AssignmentGradebook
    scores = [{"selected": {"total": score}} for score in ("0.00", "59.99", "60.00", "70.00", "80.00", "90.00", "100.00")]
    assert [band["count"] for band in gradebook._statistics(scores)["bands"]] == [2, 1, 1, 1, 2]
    assert gradebook._statistics([{"selected": None}])["average"] is None


def test_feedback_matches_approved_revision_and_never_exposes_internal_fields(settings, store, monkeypatch):
    app, svc, assignment = setup(settings, store)
    initial = confirm(svc, submit(svc, assignment, "initial", "=../../same"))
    separate = confirm(svc, submit(svc, assignment, "separate", "=../../same"))
    revised = app.state.learning.revise(initial["id"], "学生私有修改稿正文", "next", manual=True)
    result = confirm(svc, revised, "excellent")
    pending = submit(svc, assignment, "pending", "未确认不得打包")
    path = f"/api/v3/assignments/{assignment}/gradebook"
    target = f"{path}/{initial['id']}/feedback"
    with TestClient(app) as client:
        version = client.get(path).json()["version"]
        preview = client.get(target, params={"version": version}).json()
        assert set(preview) == {"text", "filename"}
        assert "采用稿次：第 2 稿" in preview["text"] and "总分：100.00" in preview["text"]
        assert "教师独立核查后调整" in preview["text"]
        assert all(private not in preview["text"] for private in ("学生私有修改稿正文", "初稿原文", "仅供教师比较", result["id"]))
        assert "/" not in preview["filename"] and ".." not in preview["filename"]
        single = client.get(target, params={"version": version, "download": "true"})
        assert single.content.decode("utf-8-sig") == preview["text"]
        assert "attachment;" in single.headers["Content-Disposition"]
        response = client.get(path + "/feedback-zip", params={"version": version})
        assert response.headers["X-Exported-Count"] == "2" and response.headers["X-Excluded-Count"] == "1"
        with ZipFile(io.BytesIO(response.content)) as bundle:
            assert len(bundle.namelist()) == len(set(bundle.namelist())) == 3
            index = list(csv.DictReader(io.StringIO(bundle.read("index.csv").decode("utf-8-sig"))))
            assert {row["原提交编号"] for row in index} == {initial["id"], separate["id"]}
            assert all(row["匿名号"] == "'=../../same" and row["反馈文件名"] in bundle.namelist() for row in index)
            assert bundle.read(preview["filename"]) == single.content
        assert client.get(f"{path}/{pending['id']}/feedback", params={"version": version}).status_code == 409
        monkeypatch.setattr("backend.assignment_gradebook.FEEDBACK_PACKAGE_LIMIT", 1)
        assert client.get(path + "/feedback-zip", params={"version": version}).status_code == 413
        assert client.get(target, params={"version": version}).status_code == 200
        confirm(svc, pending)
        assert client.get(target, params={"version": version, "download": "true"}).status_code == 409
        assert client.get(path + "/feedback-zip", params={"version": version}).status_code == 409
