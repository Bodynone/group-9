import csv
import io

from fastapi.testclient import TestClient

from backend.app import create_app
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
