from contextlib import closing
from zipfile import ZipFile
import io
from pathlib import Path

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.db_maintenance import backup_database, read_only, restore_database, verify
from backend.storage import Store
from test_assignment_gradebook import confirm, setup, submit
from test_v2 import review_body


def test_correction_updates_exports_and_preserves_first_record_bytes(settings, store):
    app, service, assignment = setup(settings, store)
    frozen = confirm(service, submit(service, assignment, "root", "匿名-001"))
    frozen_id = frozen["record_id"]
    record_url = f"/api/v3/records/{frozen_id}/export"
    gradebook = f"/api/v3/assignments/{assignment}/gradebook"
    path = f"/api/v3/tasks/{frozen['id']}/correction"
    with TestClient(app) as client:
        original = client.get(record_url).content
        initial = client.get(gradebook).json()
        body = {key: frozen[key] for key in ("input_version", "rubric_hash", "context_hash")}
        body.update(expected_record_id=frozen_id, correction_reason="教师重新核查权重", dimensions=review_body(frozen)["dimensions"])
        assert client.post(path, json=body).json()["error"]["code"] == "UNCHANGED_CORRECTION"
        for dimension in body["dimensions"]:
            dimension.update(level_id="excellent", reason="更正后发给学生的评语")
        assert client.post(path, json={**body, "correction_reason": " "}).status_code == 422
        result = client.post(path, json=body)
        assert result.status_code == 200, result.text
        new = result.json()
        assert new["review"]["total"] == "100.00" and new["record_id"] != frozen_id
        assert new["history"][0]["supersedes_record_id"] == frozen_id
        assert client.post(path, json=body).json()["error"]["code"] == "RECORD_CONFLICT"
        assert client.get(record_url).content == original
        assert store.export_task(frozen["id"])["record_id"] == frozen_id
        assert client.get(gradebook + "/export-csv", params={"version": initial["version"]}).status_code == 409
        current = client.get(gradebook).json()
        assert current["items"][0]["selected"]["record_id"] == new["record_id"]
        params = {"version": current["version"]}
        assert new["record_id"] in client.get(gradebook + "/export-csv", params=params).text
        response = client.get(gradebook + "/feedback-zip", params=params)
        with ZipFile(io.BytesIO(response.content)) as bundle:
            filename = next(name for name in bundle.namelist() if name.endswith(".txt"))
            assert filename.startswith("feedback-匿名-001-")
            assert "更正后发给学生的评语" in bundle.read(filename).decode("utf-8-sig")
            assert "教师重新核查权重" not in bundle.read(filename).decode("utf-8-sig")
            assert "100.00,是" in bundle.read("index.csv").decode("utf-8-sig")


def test_relabel_and_void_preserve_record_and_reconcile_roster(settings, store):
    app, service, assignment = setup(settings, store)
    frozen = confirm(service, submit(service, assignment, "root", "misspelled.txt"))
    duplicate = confirm(service, submit(service, assignment, "duplicate", "0001.md"))
    task_url = f"/api/v3/tasks/{frozen['id']}"
    assignment_url = f"/api/v3/assignments/{assignment}"
    book = assignment_url + "/gradebook"
    root = book + "/" + duplicate["id"]
    snapshot = store.export_task(frozen["id"])
    with TestClient(app) as client:
        assert client.put(assignment_url + "/submission-tracking/roster", json={"text": "0001", "expected_revision": 0}).status_code == 200
        initial = client.get(book).json()["version"]
        result = client.patch(task_url + "/submission-label", json={"submission_label": "0001", "expected_gradebook_version": initial})
        assert result.status_code == 200 and result.json()["submission_label"] == "0001"
        assert service.task(frozen["id"])["input_version"] == frozen["input_version"]
        assert service.task(frozen["id"])["trace"][-1]["kind"] == "label_updated"
        assert store.export_task(frozen["id"]) == snapshot
        assert client.get(assignment_url + "/submission-tracking").json()["counts"]["duplicate"] == 1
        assert client.post(root + "/void", json={"reason": "重复误传", "version": initial}).status_code == 409
        current = client.get(book).json()
        assert client.post(root + "/void", json={"reason": "重复误传", "version": current["version"]}).status_code == 200
        assert client.get(assignment_url + "/submission-tracking").json()["counts"]["duplicate"] == 0
        voided = client.get(book, params={"status": "voided"}).json()
        assert voided["total"] == 1 and voided["statistics"]["count"] == 1
        assert voided["items"][0]["void_reason"] == "重复误传"
        csv = client.get(book + "/export-csv", params={"version": voided["version"]})
        assert duplicate["id"] not in csv.text and csv.headers["X-Excluded-Count"] == "0"
        assert client.post(root + "/restore", json={"reason": "核查恢复", "version": voided["version"]}).status_code == 200
        assert client.get(book).json()["total"] == 2


def test_batch_capacity_failure_retry_idempotence_and_close(settings, store, monkeypatch):
    app, service, assignment = setup(settings, store)
    scheduled = []
    monkeypatch.setattr(app.state.v2_runner, "schedule", lambda identifier: scheduled.append(identifier))
    files = [{"filename": f"{index}.md", "submission_label": str(index), "text": "a" * 50000} for index in range(100)]
    with TestClient(app) as client:
        batch_body = {"assignment_id": assignment, "name": "百份容量", "files": files}
        batches = "/api/v3/manual-batches"
        files[-1]["text"] = "字" * 50000
        assert client.post(batches, json=batch_body, headers={"Idempotency-Key": "raw"}).status_code == 413
        assert service.submissions(assignment)["total"] == 0
        files[-1]["text"] = "a" * 50000
        payload = client.post(batches, json=batch_body, headers={"Idempotency-Key": "raw"})
        assert payload.status_code == 201 and payload.json()["total_count"] == 100
        seed = payload.json()
        broken = seed["items"][0]["task_id"]
        service.change(broken, {"status": "failed", "review": None, "error": {"code": "model_http_429", "message": "仅供内部"}}, "failed")
        first = client.get(f"/api/v2/batches/{seed['id']}").json()["items"][0]
        assert first["error"]["code"] == "model_http_429" and "仅供内部" not in first["error"]["message"]
        retry = f"/api/v3/batches/{seed['id']}/retry-failures"
        accepted = client.post(retry, headers={"Idempotency-Key": "retry"}).json()
        task_id = accepted["task_ids"][0]
        assert service.task(task_id)["parent_id"] == broken and scheduled == [task_id]
        assert client.post(retry, headers={"Idempotency-Key": "retry"}).json()["task_ids"] == [task_id]
        assert client.post(retry, headers={"Idempotency-Key": "new"}).status_code == 200
        assert accepted["batch"]["total_count"] == 100 and accepted["batch"]["pending_review_count"] == 99
        path = f"/api/v3/assignments/{assignment}"
        version = service.get("assignments", assignment)["revision"]
        closed = client.post(path + "/close", json={"expected_revision": version}).json()
        assert client.post("/api/v3/manual-submissions", json={"assignment_id": assignment, "submission_label": "补交", "text": "原文"},
                           headers={"Idempotency-Key": "closed"}).json()["error"]["code"] == "ASSIGNMENT_CLOSED"
        copy = client.post(path + "/copy", json={"expected_revision": closed["revision"]}).json()
        assert copy["state"] == "draft" and copy["id"] != assignment and not copy.get("closed_at")
        assert client.post(path + "/reopen", json={"expected_revision": closed["revision"]}).json()["closed_at"] is None


def test_retention_and_verified_backup_restore_on_isolated_database(settings, store, tmp_path):
    app, service, assignment = setup(settings, store)
    original = confirm(service, submit(service, assignment, "backup", "敏感提交号"))
    first = store.export_task(original["id"])
    path = f"/api/v3/assignments/{assignment}"
    backup, restored = tmp_path / "backup.sqlite3", tmp_path / "restored.sqlite3"
    with TestClient(app) as client:
        request = {"mode": "redact", "confirm_title": service.get("assignments", assignment)["title"], "confirmed_export": True}
        assert client.post(path + "/purge", json=request).status_code == 409
        client.post(path + "/close", json={"expected_revision": service.get("assignments", assignment)["revision"]})
        assert client.post(path + "/purge", json={**request, "confirm_title": "错误标题"}).status_code == 422
        with closing(read_only(settings.database_path)) as source:
            expected = backup_database(source, backup)
        retained = client.post(path + "/purge", json=request)
        assert retained.status_code == 200, retained.text
        record = store.export_task(original["id"])
        assert original["text"] not in record["task"]["text"] and record["task"]["input_version"] == original["input_version"]
        assert client.get(path + "/gradebook").json()["statistics"]["average"] == "70.00"
        assert client.post(path + "/purge", json={**request, "mode": "delete"}).status_code == 200
        assert client.get(path + "/gradebook").json()["total"] == 0
    assert restore_database(backup, restored, offline=True) == expected
    with closing(read_only(restored)) as connection:
        assert verify(connection) == expected
    restored_store = Store(restored)
    try:
        assert restored_store.export_task(original["id"]) == first
    finally:
        restored_store.close()


def test_vnext_migration_backs_up_old_tasks_and_leaves_record_bytes(settings, store):
    _, service, assignment = setup(settings, store)
    original = confirm(service, submit(service, assignment, "migration"))
    with store.transaction():
        record_bytes = store._connection.execute("SELECT body FROM records WHERE id=?", (original["record_id"],)).fetchone()[0]
        store._connection.execute("DROP TABLE grade_corrections")
        store._connection.execute("DROP TABLE schema_migrations")
    for _ in range(2):
        create_app(settings=settings, store=store)
    with store._snapshot():
        paths = store._connection.execute("SELECT backup_path FROM schema_migrations").fetchall()
        assert len(paths) == 1 and Path(paths[0][0]).is_file()
        assert store._connection.execute("SELECT body FROM records WHERE id=?", (original["record_id"],)).fetchone()[0] == record_bytes
    with closing(read_only(paths[0][0])) as connection:
        assert connection.execute("SELECT body FROM records WHERE id=?", (original["record_id"],)).fetchone()[0] == record_bytes
