"""Persistence and deterministic learning rules for the classroom."""

from collections import Counter, defaultdict
from datetime import UTC, datetime, timedelta
import hashlib
import hmac
import json
from pathlib import Path
import secrets
import unicodedata
from uuid import uuid4

from fastapi import HTTPException

from .classroom_content import CHAPTERS, EXTRA_EDGES, questions


SCHEMA = (
    """CREATE TABLE IF NOT EXISTS cl_users (
        id TEXT PRIMARY KEY, login TEXT NOT NULL UNIQUE, name TEXT NOT NULL, role TEXT NOT NULL
        CHECK(role IN ('teacher','student')), salt BLOB NOT NULL, password BLOB NOT NULL)""",
    """CREATE TABLE IF NOT EXISTS cl_sessions (
        hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES cl_users(id), expires TEXT NOT NULL)""",
    """CREATE TABLE IF NOT EXISTS cl_courses (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, teacher TEXT NOT NULL REFERENCES cl_users(id))""",
    """CREATE TABLE IF NOT EXISTS cl_enrollments (
        course TEXT NOT NULL REFERENCES cl_courses(id), student TEXT NOT NULL REFERENCES cl_users(id),
        PRIMARY KEY(course, student))""",
    """CREATE TABLE IF NOT EXISTS cl_chapters (
        id TEXT PRIMARY KEY, course TEXT NOT NULL REFERENCES cl_courses(id), title TEXT NOT NULL)""",
    """CREATE TABLE IF NOT EXISTS cl_topics (
        id TEXT PRIMARY KEY, chapter TEXT NOT NULL REFERENCES cl_chapters(id), title TEXT NOT NULL,
        summary TEXT NOT NULL, misconception TEXT NOT NULL, difficulty INTEGER NOT NULL, goal TEXT NOT NULL)""",
    """CREATE TABLE IF NOT EXISTS cl_edges (
        prerequisite TEXT NOT NULL REFERENCES cl_topics(id), topic TEXT NOT NULL REFERENCES cl_topics(id),
        PRIMARY KEY(prerequisite, topic), CHECK(prerequisite <> topic))""",
    """CREATE TABLE IF NOT EXISTS cl_resources (
        id TEXT PRIMARY KEY, topic TEXT NOT NULL REFERENCES cl_topics(id), title TEXT NOT NULL,
        kind TEXT NOT NULL, filename TEXT NOT NULL, chunks TEXT NOT NULL, data BLOB NOT NULL,
        duration REAL)""",
    """CREATE TABLE IF NOT EXISTS cl_questions (
        id TEXT PRIMARY KEY, topic TEXT NOT NULL REFERENCES cl_topics(id), kind TEXT NOT NULL,
        prompt TEXT NOT NULL, options TEXT NOT NULL, answer TEXT NOT NULL, explanation TEXT NOT NULL,
        difficulty INTEGER NOT NULL)""",
    """CREATE TABLE IF NOT EXISTS cl_quizzes (
        id TEXT PRIMARY KEY, course TEXT NOT NULL REFERENCES cl_courses(id), title TEXT NOT NULL,
        seconds INTEGER NOT NULL, questions TEXT NOT NULL, opens TEXT, closes TEXT, max_attempts INTEGER NOT NULL)""",
    """CREATE TABLE IF NOT EXISTS cl_attempts (
        id TEXT PRIMARY KEY, quiz TEXT NOT NULL REFERENCES cl_quizzes(id),
        student TEXT NOT NULL REFERENCES cl_users(id), started TEXT NOT NULL, deadline TEXT NOT NULL,
        submitted TEXT, result TEXT)""",
    "CREATE INDEX IF NOT EXISTS cl_attempts_quiz_student ON cl_attempts(quiz,student)",
    "CREATE INDEX IF NOT EXISTS cl_attempts_due ON cl_attempts(deadline) WHERE submitted IS NULL",
    """CREATE TABLE IF NOT EXISTS cl_answers (
        attempt TEXT NOT NULL REFERENCES cl_attempts(id), question TEXT NOT NULL REFERENCES cl_questions(id),
        value TEXT NOT NULL, updated TEXT NOT NULL, edits INTEGER NOT NULL, milliseconds INTEGER NOT NULL,
        PRIMARY KEY(attempt, question))""",
    """CREATE TABLE IF NOT EXISTS cl_events (
        id TEXT PRIMARY KEY, course TEXT NOT NULL REFERENCES cl_courses(id),
        actor TEXT NOT NULL REFERENCES cl_users(id), verb TEXT NOT NULL, object TEXT NOT NULL,
        topic TEXT, result TEXT NOT NULL, context TEXT NOT NULL, timestamp TEXT NOT NULL)""",
    "CREATE INDEX IF NOT EXISTS cl_events_course_actor_time ON cl_events(course,actor,timestamp)",
    "CREATE INDEX IF NOT EXISTS cl_events_course_topic_time ON cl_events(course,topic,timestamp)",
    """CREATE TABLE IF NOT EXISTS cl_video (
        resource TEXT NOT NULL REFERENCES cl_resources(id), student TEXT NOT NULL REFERENCES cl_users(id),
        position REAL NOT NULL, spans TEXT NOT NULL, updated TEXT NOT NULL,
        PRIMARY KEY(resource, student))""",
    """CREATE TABLE IF NOT EXISTS cl_diagnoses (
        attempt TEXT PRIMARY KEY REFERENCES cl_attempts(id), baseline TEXT NOT NULL, model TEXT)""",
    """CREATE TABLE IF NOT EXISTS cl_interventions (
        id TEXT PRIMARY KEY, course TEXT NOT NULL REFERENCES cl_courses(id),
        student TEXT NOT NULL REFERENCES cl_users(id), topic TEXT NOT NULL REFERENCES cl_topics(id),
        message TEXT NOT NULL, sent TEXT NOT NULL, acknowledged TEXT)""",
)

MEDIA = Path(__file__).with_name("classroom_media")


def stamp():
    return datetime.now(UTC).isoformat()


def encode(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def password_hash(password, salt):
    return hashlib.scrypt(password.encode(), salt=salt, n=16384, r=8, p=1)


def id_key():
    return uuid4().hex


def decode_fields(row, *fields):
    return {**row, **{field: json.loads(row[field]) if row[field] is not None else None for field in fields}}


def normalized(value):
    return unicodedata.normalize("NFKC", value).strip().casefold()


def grade(kind, expected, supplied):
    if not supplied:
        return 0.0
    if kind == "blank":
        return float(any(normalized(supplied[0]) == normalized(answer) for answer in expected))
    good, chosen = set(expected), set(supplied)
    if kind == "multi":
        return max(0, len(good & chosen) - len(chosen - good)) / len(good)
    return float(good == chosen)


def merge_spans(spans, start, end):
    merged = []
    for left, right in sorted([*spans, [start, end]]):
        if merged and left <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], right)
        else:
            merged.append([left, right])
    return merged


class Classroom:
    def __init__(self, store):
        self.store = store
        with store.transaction():
            for sql in SCHEMA:
                self.run(sql)

    def run(self, sql, values=()):
        return self.store._connection.execute(sql, values)

    def rows(self, sql, values=()):
        cursor = self.run(sql, values)
        columns = [column[0] for column in cursor.description]
        return [dict(zip(columns, row, strict=True)) for row in cursor.fetchall()]

    def one(self, sql, values=()):
        return next(iter(self.rows(sql, values)), None)

    def account(self, login, name, password, role):
        user = id_key()
        salt = secrets.token_bytes(16)
        self.run("INSERT INTO cl_users VALUES (?,?,?,?,?,?)",
                 (user, login, name, role, salt, password_hash(password, salt)))
        return user

    def sign_in(self, login, password):
        with self.store._snapshot():
            user = self.one("SELECT * FROM cl_users WHERE login=?", (login,))
        salt = user["salt"] if user else bytes(16)
        computed = password_hash(password, salt)
        if not user or not hmac.compare_digest(computed, user["password"]):
            raise HTTPException(401, "账号或密码有误")
        token = secrets.token_urlsafe(32)
        with self.store.transaction():
            self.run("DELETE FROM cl_sessions WHERE expires<=?", (stamp(),))
            expires = (datetime.now(UTC) + timedelta(hours=8)).isoformat()
            self.run("INSERT INTO cl_sessions VALUES (?,?,?)", (digest(token), user["id"], expires))
        return token, {key: user[key] for key in ("id", "login", "name", "role")}

    def course(self, user, course):
        query = ("SELECT c.* FROM cl_courses c WHERE c.id=? AND c.teacher=?"
                 if user["role"] == "teacher" else
                 "SELECT c.* FROM cl_courses c JOIN cl_enrollments e ON e.course=c.id WHERE c.id=? AND e.student=?")
        row = self.one(query, (course, user["id"]))
        if not row:
            raise HTTPException(404, "课程不可用")
        return row

    def courses(self, user):
        if user["role"] == "teacher":
            return self.rows("SELECT id,title FROM cl_courses WHERE teacher=? ORDER BY title", (user["id"],))
        return self.rows("""SELECT c.id,c.title FROM cl_courses c JOIN cl_enrollments e ON e.course=c.id
                           WHERE e.student=? ORDER BY c.title""", (user["id"],))

    def topics(self, course):
        return self.rows("""SELECT t.* FROM cl_topics t JOIN cl_chapters c ON t.chapter=c.id
                            WHERE c.course=? ORDER BY c.rowid,t.rowid""", (course,))

    def edges(self, course):
        return self.rows("""SELECT e.* FROM cl_edges e JOIN cl_topics t ON e.topic=t.id
                            JOIN cl_chapters c ON c.id=t.chapter WHERE c.course=?""", (course,))

    def topic(self, course, topic):
        row = self.one("""SELECT t.* FROM cl_topics t JOIN cl_chapters c ON c.id=t.chapter
                          WHERE c.course=? AND t.id=?""", (course, topic))
        if not row:
            raise HTTPException(404, "知识点不存在")
        return row

    def add_edge(self, course, prerequisite, topic):
        self.topic(course, prerequisite)
        self.topic(course, topic)
        descendants = defaultdict(set)
        for edge in self.edges(course):
            descendants[edge["prerequisite"]].add(edge["topic"])
        pending, visited = [topic], set()
        while pending:
            current = pending.pop()
            if current == prerequisite:
                raise HTTPException(409, "这条先修关系会形成环路")
            if current not in visited:
                pending.extend(descendants[current])
                visited.add(current)
        self.run("INSERT OR IGNORE INTO cl_edges VALUES (?,?)", (prerequisite, topic))

    def resources(self, course):
        return self.rows("""SELECT r.id,r.topic,r.title,r.kind,r.duration FROM cl_resources r
                            JOIN cl_topics t ON t.id=r.topic JOIN cl_chapters c ON c.id=t.chapter
                            WHERE c.course=? ORDER BY r.rowid""", (course,))

    def resource(self, course, resource):
        row = self.one("""SELECT r.* FROM cl_resources r JOIN cl_topics t ON t.id=r.topic
                          JOIN cl_chapters c ON c.id=t.chapter WHERE c.course=? AND r.id=?""",
                       (course, resource))
        if not row:
            raise HTTPException(404, "资源不存在")
        return row

    def source_chunks(self, course):
        return self.rows("""SELECT r.id,r.topic,r.title,r.kind,r.chunks FROM cl_resources r JOIN cl_topics t
                            ON t.id=r.topic JOIN cl_chapters c ON c.id=t.chapter WHERE c.course=?""", (course,))

    def event(self, course, actor, verb, obj, topic=None, result=None, context=None, event_id=None):
        event_id = event_id or id_key()
        self.run("INSERT INTO cl_events VALUES (?,?,?,?,?,?,?,?,?)",
                 (event_id, course, actor, verb, obj, topic, encode(result or {}), encode(context or {}), stamp()))
        return event_id

    def timeline(self, course, actor=None, topic=None, since=None, until=None):
        sql = """SELECT id,actor,verb,object,topic,result,context,timestamp FROM cl_events WHERE course=?"""
        args = [course]
        for column, op, value in (("actor", "=", actor), ("topic", "=", topic),
                                  ("timestamp", ">=", since), ("timestamp", "<=", until)):
            if value:
                sql += f" AND {column}{op}?"
                args.append(value)
        return [decode_fields(row, "result", "context")
                for row in self.rows(sql + " ORDER BY timestamp DESC LIMIT 250", args)]

    def attempt(self, course, attempt, student):
        row = self.one("""SELECT a.*,q.course,q.questions,q.title FROM cl_attempts a JOIN cl_quizzes q ON q.id=a.quiz
                         WHERE a.id=? AND a.student=? AND q.course=?""", (attempt, student, course))
        if not row:
            raise HTTPException(404, "测验答卷不存在")
        return decode_fields(row, "questions", "result")

    def active(self, course, student):
        return self.one("""SELECT a.id FROM cl_attempts a JOIN cl_quizzes q ON a.quiz=q.id
                           WHERE q.course=? AND a.student=? AND a.submitted IS NULL AND a.deadline>?""",
                        (course, student, stamp())) is not None

    def question(self, question):
        return decode_fields(self.one("SELECT * FROM cl_questions WHERE id=?", (question,)), "options", "answer")

    def answer(self, attempt, question, value, milliseconds):
        if attempt["submitted"] or attempt["deadline"] <= stamp():
            raise HTTPException(409, "答题时间已结束，请交卷")
        if question not in attempt["questions"]:
            raise HTTPException(404, "此题不在本次测验中")
        item = self.question(question)
        options = set(item["options"])
        if len(set(value)) != len(value) or (
            item["kind"] != "blank" and not set(value) <= options
        ) or (item["kind"] != "multi" and len(value) > 1):
            raise HTTPException(422, "答案格式不符合题型")
        self.run("""INSERT INTO cl_answers VALUES (?,?,?,?,0,?)
                    ON CONFLICT(attempt,question) DO UPDATE SET value=excluded.value,
                    updated=excluded.updated, edits=edits+(value<>excluded.value),
                    milliseconds=milliseconds+excluded.milliseconds""",
                 (attempt["id"], question, encode(value), stamp(), milliseconds))
        return self.event(attempt["course"], attempt["student"], "answered", question, item["topic"],
                          {"milliseconds": milliseconds}, {"attempt": attempt["id"]})

    def submit(self, attempt):
        if attempt["submitted"]:
            return attempt["result"]
        answers = {a["question"]: a for a in self.rows(
            "SELECT * FROM cl_answers WHERE attempt=?", (attempt["id"],))}
        items = []
        for index, question_id in enumerate(attempt["questions"]):
            question = self.question(question_id)
            saved = answers.get(question_id, {})
            value = json.loads(saved.get("value", "[]"))
            score = grade(question["kind"], question["answer"], value)
            event = self.event(attempt["course"], attempt["student"], "graded", question_id, question["topic"],
                               {"score": score}, {"attempt": attempt["id"]})
            items.append({"question": question_id, "prompt": question["prompt"], "topic": question["topic"],
                          "order": index + 1, "score": score, "answer": question["answer"], "supplied": value,
                          "explanation": question["explanation"], "edits": saved.get("edits", 0),
                          "milliseconds": saved.get("milliseconds", 0), "evidence": event})
        summary = {"score": round(100 * sum(row["score"] for row in items) / len(items), 2),
                   "questions": items}
        self.run("UPDATE cl_attempts SET submitted=?,result=? WHERE id=?",
                 (stamp(), encode(summary), attempt["id"]))
        self.event(attempt["course"], attempt["student"], "submitted", attempt["id"],
                   result={"score": summary["score"]}, context={"quiz": attempt["quiz"]})
        self.diagnose({**attempt, "submitted": stamp()}, summary)
        return summary

    def diagnose(self, attempt, result):
        by_topic = defaultdict(list)
        for item in result["questions"]:
            by_topic[item["topic"]].append(item)
        topics = []
        for topic, items in by_topic.items():
            mastery = round(sum(item["score"] for item in items) / len(items), 3)
            missed = [item for item in items if item["score"] < 1]
            reference = self.topic(attempt["course"], topic)
            category = "未观察到弱项"
            if missed:
                category = "知识缺口" if all(not item["supplied"] for item in missed) else "概念理解偏差"
            topics.append({"topic": topic, "mastery": mastery, "category": category,
                           "confidence": round(min(0.95, 0.50 + len(items) * 0.10), 2),
                           "evidence": [item["evidence"] for item in items],
                           "note": reference["summary"] if missed else "",
                           "recommendation": f"复习「{reference['title']}」并完成关联练习" if missed else ""})
        window = (datetime.fromisoformat(attempt["started"]) - timedelta(days=7)).isoformat()
        timeline = self.timeline(attempt["course"], attempt["student"], since=window, until=attempt["submitted"])
        previous = self.diagnoses(attempt["course"], attempt["student"])
        evidence = {item["topic"]: item for item in topics}
        issues = []
        for topic, item in evidence.items():
            if item["mastery"] >= 0.7:
                continue
            local = [event for event in timeline if event["topic"] == topic]
            for event in local:
                question = event["result"].get("question", "")
                if event["verb"] == "asked" and "验证" in question and "确认" in question and any(
                    marker in question for marker in ("一样", "等于", "就是", "混", "相同")
                ):
                    item["category"] = "验证与确认混淆"
                    item["evidence"].append(event["id"])
                    break
            if any(edge["topic"] == topic and evidence.get(edge["prerequisite"], {}).get("mastery", 1) < 0.7
                   for edge in self.edges(attempt["course"])):
                issues.append({"topic": topic, "type": "前置知识缺失", "evidence": item["evidence"]})
            seeks = [event["id"] for event in local if event["verb"] == "seeked"]
            if len(seeks) >= 2 and not any(event["verb"] == "completed" for event in local):
                issues.append({"topic": topic, "type": "跳看或投入不足", "evidence": seeks[:5]})
            if any(old["attempt"] != attempt["id"] and any(
                row["topic"] == topic and row["mastery"] < 0.7 for row in old["baseline"]["topics"]
            ) for old in previous):
                issues.append({"topic": topic, "type": "反复同类错误", "evidence": item["evidence"]})
            answers = [event["id"] for event in local if event["verb"] == "answered"]
            if len(answers) >= 4 and not any(event["verb"] in ("viewed", "downloaded", "progress") for event in local):
                issues.append({"topic": topic, "type": "刷题缺少资源学习", "evidence": answers[:5]})
        baseline = {"method": "rule-v1", "topics": topics, "issues": issues, "generated_at": stamp()}
        self.run("INSERT OR IGNORE INTO cl_diagnoses(attempt,baseline) VALUES (?,?)",
                 (attempt["id"], encode(baseline)))
        return baseline

    def diagnoses(self, course, student):
        return [decode_fields(row, "baseline", "model") for row in self.rows(
            """SELECT d.*,a.submitted,q.title FROM cl_diagnoses d JOIN cl_attempts a ON a.id=d.attempt
               JOIN cl_quizzes q ON a.quiz=q.id WHERE q.course=? AND a.student=? ORDER BY a.submitted DESC""",
            (course, student))]

    def profile(self, course, student):
        diagnoses = self.diagnoses(course, student)
        mastery = {}
        for diagnosis in diagnoses:
            for topic in diagnosis["baseline"]["topics"]:
                mastery.setdefault(topic["topic"], topic)
        counts = {row["verb"]: row["count"] for row in self.rows(
            "SELECT verb,count(*) AS count FROM cl_events WHERE course=? AND actor=? GROUP BY verb", (course, student))}
        resources = self.resources(course)
        media_seconds = 0.0
        for row in self.rows("""SELECT v.spans FROM cl_video v JOIN cl_resources r ON r.id=v.resource
                              JOIN cl_topics t ON t.id=r.topic JOIN cl_chapters c ON c.id=t.chapter
                              WHERE c.course=? AND v.student=?""", (course, student)):
            media_seconds += sum(end - start for start, end in json.loads(row["spans"]))
        preference = {"视频": round(media_seconds, 1), "课件": counts.get("viewed", 0),
                      "测验": counts.get("submitted", 0), "助教": counts.get("asked", 0)}
        weak = sorted((row for row in mastery.values() if row["mastery"] < 0.7),
                      key=lambda row: (row["mastery"], row["topic"]))
        requirements = defaultdict(list)
        titles = {topic["id"]: topic["title"] for topic in self.topics(course)}
        for edge in self.edges(course):
            requirements[edge["topic"]].append(edge["prerequisite"])
        ordered = {}

        def recommend(topic, reason):
            if topic in ordered or (topic in mastery and mastery[topic]["mastery"] >= 0.7):
                return
            for prerequisite in requirements[topic]:
                recommend(prerequisite, f"{titles[topic]}的先修知识")
            ordered[topic] = {"topic": topic, "title": titles[topic], "reason": reason,
                              "resources": [r for r in resources if r["topic"] == topic],
                              "question_count": self.one(
                                  "SELECT count(*) AS n FROM cl_questions WHERE topic=?", (topic,))["n"],
                              "evidence": mastery.get(topic, {}).get("evidence", [])}

        for row in weak:
            recommend(row["topic"], f"最近一次测验该知识点得分率 {row['mastery']:.0%}")
        recent = self.timeline(course, student)
        finished = {event["object"] for event in recent if event["verb"] in ("viewed", "downloaded", "completed")}
        activity = {"video_seconds": round(media_seconds, 2), "resources_read": len(finished),
                    "resources_total": len(resources),
                    "active_days": len({event["timestamp"][:10] for event in recent})}
        preference_event_counts = {"视频": counts.get("played", 0), "课件": counts.get("viewed", 0),
                                   "测验": counts.get("submitted", 0), "助教": counts.get("asked", 0)}
        total = sum(preference_event_counts.values())
        shares = {name: round(value / total, 3) if total else 0 for name, value in preference_event_counts.items()}
        return {"mastery": list(mastery.values()), "engagement": counts, "preference": preference,
                "preference_shares": shares, "activity": activity,
                "risk": "待测验" if not mastery else ("需复习" if weak else "稳定"),
                "path": list(ordered.values()), "diagnoses": diagnoses,
                "learned": [resource for resource in resources if resource["id"] in finished]}

    def roster(self, course):
        return self.rows("""SELECT u.id,u.name,u.login FROM cl_enrollments e JOIN cl_users u ON u.id=e.student
                            WHERE e.course=? ORDER BY u.name""", (course,))

    def interventions(self, course, student):
        interventions = self.rows("""SELECT * FROM cl_interventions WHERE course=?
                                     AND student=? ORDER BY sent DESC""", (course, student))
        reports = self.diagnoses(course, student)
        for intervention in interventions:
            measures = {"before": None, "after": None}
            for report in reports:
                match = next((item for item in report["baseline"]["topics"]
                              if item["topic"] == intervention["topic"]), None)
                position = "after" if report["submitted"] >= intervention["sent"] else "before"
                if match and measures[position] is None:
                    measures[position] = {"mastery": match["mastery"], "time": report["submitted"],
                                          "evidence": match["evidence"]}
            intervention["followup"] = measures
        return interventions

    def dashboard(self, course):
        roster = self.roster(course)
        profiles = {student["id"]: self.profile(course, student["id"]) for student in roster}
        latest = {student: {row["topic"]: row for row in profile["mastery"]}
                  for student, profile in profiles.items()}
        activity_window = (datetime.now(UTC) - timedelta(days=7)).isoformat()
        active = self.one("""SELECT count(DISTINCT e.actor) AS n FROM cl_events e
                            JOIN cl_enrollments n ON n.course=e.course AND n.student=e.actor
                            WHERE e.course=? AND e.timestamp>=?""", (course, activity_window))["n"]
        distribution = {"0–59": 0, "60–79": 0, "80–100": 0}
        quizzes = self.rows("""SELECT a.result FROM cl_attempts a JOIN cl_quizzes q ON q.id=a.quiz
                              WHERE q.course=? AND a.submitted IS NOT NULL""", (course,))
        item_scores = defaultdict(list)
        item_time = defaultdict(list)
        item_options = defaultdict(Counter)
        item_errors = defaultdict(Counter)
        all_scores = []
        for row in quizzes:
            result = json.loads(row["result"])
            score = result["score"]
            all_scores.append(score)
            distribution["80–100" if score >= 80 else "60–79" if score >= 60 else "0–59"] += 1
            for item in result["questions"]:
                question = item["question"]
                item_scores[question].append(item["score"])
                item_time[question].append(item["milliseconds"])
                item_options[question].update(item["supplied"])
                item_errors[question].update(value for value in item["supplied"] if value not in item["answer"])
        heatmap, weak = [], []
        topic_events = self.rows("""SELECT topic,verb,count(*) AS n FROM cl_events
                                     WHERE course=? AND topic IS NOT NULL AND verb IN ('asked','seeked','progress')
                                     GROUP BY topic,verb""", (course,))
        topic_activity = defaultdict(dict)
        for event in topic_events:
            topic_activity[event["topic"]][event["verb"]] = event["n"]
        dependencies = Counter(edge["prerequisite"] for edge in self.edges(course))
        for topic in self.topics(course):
            values = [latest[s["id"]].get(topic["id"]) for s in roster]
            present = [value for value in values if value is not None]
            heatmap.append({"topic": topic["id"], "title": topic["title"],
                            "values": [v["mastery"] if v else None for v in values],
                            "average": round(sum(v["mastery"] for v in present) / len(present), 3) if present else None})
            if present:
                below = [v for v in present if v["mastery"] < 0.7]
                if below:
                    weak.append({"topic": topic["id"], "title": topic["title"], "affected": len(below),
                                 "observed": len(present), "groups": dict(Counter(v["category"] for v in below)),
                                 "chapter": topic["chapter"], "signals": topic_activity[topic["id"]],
                                 "priority": round(len(below) / len(present) +
                                                   min(0.2, topic_activity[topic["id"]].get("asked", 0) / 20), 3)})
        completed = self.rows("""SELECT DISTINCT e.actor,e.object FROM cl_events e
                                 JOIN cl_enrollments n ON n.student=e.actor AND n.course=e.course
                                 WHERE e.course=? AND e.verb IN ('viewed','downloaded','completed')""", (course,))
        return {"roster": roster, "active": active, "resource_completions": len(completed),
                "resource_opportunities": len(roster) * len(self.resources(course)),
                "distribution": distribution, "heatmap": heatmap,
                "average": round(sum(all_scores) / len(all_scores), 2) if all_scores else None,
                "weak": sorted(weak, key=lambda row: (-row["priority"], -row["affected"], row["topic"])),
                "key_topics": [{"topic": topic["id"], "title": topic["title"],
                                "dependents": dependencies[topic["id"]], "goal": topic["goal"]}
                               for topic in sorted(self.topics(course), key=lambda t: -dependencies[t["id"]])[:5]
                               if dependencies[topic["id"]]],
                "questions": [{"id": q, "prompt": self.question(q)["prompt"], "n": len(scores),
                               "average": round(sum(scores) / len(scores), 3),
                               "correct_rate": round(scores.count(1.0) / len(scores), 3),
                               "average_milliseconds": round(sum(item_time[q]) / len(scores)),
                               "options": {choice: round(count / len(scores), 3) for choice, count in item_options[q].items()},
                               "errors": dict(item_errors[q])} for q, scores in item_scores.items()]}

    def seed(self, teacher_password, student_password):
        with self.store.transaction():
            if self.one("SELECT id FROM cl_courses WHERE id=?", ("software-engineering",)):
                return False
            teacher = self.account("demo-teacher", "演示教师", teacher_password, "teacher")
            student = self.account("demo-student", "演示学生", student_password, "student")
            course = "software-engineering"
            self.run("INSERT INTO cl_courses VALUES (?,?,?)", (course, "软件工程基础", teacher))
            self.run("INSERT INTO cl_enrollments VALUES (?,?)", (course, student))
            for chapter, name, topics in CHAPTERS:
                self.run("INSERT INTO cl_chapters VALUES (?,?,?)", (chapter, course, name))
                for topic in topics:
                    key, title, correct, wrong, _ = topic
                    self.run("INSERT INTO cl_topics VALUES (?,?,?,?,?,?,?)",
                             (key, chapter, title, correct, wrong, 2, "应用"))
                    for q, kind, prompt, choices, answers, explanation, difficulty in questions(topic):
                        self.run("INSERT INTO cl_questions VALUES (?,?,?,?,?,?,?,?)",
                                 (q, key, kind, prompt, encode(choices), encode(answers), explanation, difficulty))
            for before, after in EXTRA_EDGES:
                self.add_edge(course, before, after)
            selected = ["verification-single", "validation-multi", "verification-bool", "validation-fill"]
            self.run("INSERT INTO cl_quizzes VALUES (?,?,?,?,?,NULL,NULL,1)",
                     ("demo-quiz", course, "单元测验 · 验证与确认", 300, encode(selected)))
            from .classroom_api import pdf_chunks
            handout = (MEDIA / "verification.pdf").read_bytes()
            handout_chunks = pdf_chunks(handout)
            self.run("INSERT INTO cl_resources VALUES (?,?,?,?,?,?,?,?)", (
                "verification-handout", "verification", "验证与确认 · 学习讲义", "pdf", "verification.pdf",
                encode(handout_chunks), handout, None))
            self.run("INSERT INTO cl_resources VALUES (?,?,?,?,?,?,?,?)", (
                "validation-handout", "validation", "核对规格还是核对实际需求？", "pdf", "verification.pdf",
                encode([chunk for chunk in handout_chunks if chunk["page"] in (1, 3, 4)]), handout, None))
            self.run("INSERT INTO cl_resources VALUES (?,?,?,?,?,?,?,?)", (
                "verification-video", "verification", "一分钟区分验证与确认", "video", "verification.mp4",
                encode([
                    {"page": None, "seconds": 0, "text": "同一个功能，可以分别做验证和确认。两者的区别在于依据和收集的证据。"},
                    {"page": None, "seconds": 12, "text": "依据：已经写明的规格。例：规格要求 CSV 包含匿名号和成绩。用测试检查字段、编码、行数是否一致。"},
                    {"page": None, "seconds": 24, "text": "依据：目标用户的真实需要。例：观察教师能否在办公环境发还成绩。访谈和试用可以发现规格遗漏的需求。"},
                    {"page": None, "seconds": 36, "text": "检查 CSV 字段齐全，是验证。观察教师能否按时发放成绩，是确认。"},
                ]),
                (MEDIA / "verification.mp4").read_bytes(), 48.0))
            return True
