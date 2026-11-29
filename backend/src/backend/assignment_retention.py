"""Explicit course-work retention after the teacher has archived the results."""

import json

from .schemas_v2 import V2Error, canonical
from .storage import now


REDACTED = "[结课已脱敏]"


def redact_task(task, stamp):
    task.update(text=REDACTED, submission_label=f"归档-{task['id'][:12]}", retained_at=stamp, draft=None, trace=[])
    for key in ("filename", "error", "security_detail", "void_reason", "label_history"):
        task.pop(key, None)
    if task.get("review"):
        for dimension in task["review"]["dimensions"]:
            dimension["reason"] = REDACTED
    return task


def redact_record(raw, stamp):
    record = json.loads(raw)
    record["task"] = redact_task(record["task"], stamp)
    record.pop("learning", None)
    if "correction" in record:
        details = record["correction"]
        record["correction"] = {"reason": REDACTED, "before_total": details["before_total"], "after_total": details["after_total"]}
    return canonical(record)


def purge_assignment(service, assignment_id, body):
    db = service.db
    stamp = now()
    with service.store.transaction():
        assignment = service.get("assignments", assignment_id)
        if not assignment.get("closed_at"):
            raise V2Error("ASSIGNMENT_OPEN", "请先关闭作业收取")
        if not body["confirmed_export"] or body["confirm_title"] != assignment["title"]:
            raise V2Error("RETENTION_CONFIRMATION_REQUIRED", "请确认已保存成绩存档并输入完整作业标题", 422)
        current = assignment.get("retention_mode")
        mode = body["mode"]
        if current == "delete" or current == mode:
            return assignment

        tasks = db.execute("""SELECT t.id,t.body FROM task_contexts c JOIN tasks t ON t.id=c.task_id
                            WHERE json_extract(c.body,'$.assignment_id')=?""", (assignment_id,)).fetchall()
        suites = [row[0] for row in db.execute("SELECT id FROM evaluation_suites WHERE json_extract(body,'$.assignment_id')=?", (assignment_id,))]
        if any(json.loads(raw)["status"] in ("queued", "running") for _, raw in tasks):
            raise V2Error("TASK_ACTIVE", "仍有排队或运行中的批改任务")
        for suite in suites:
            if db.execute("""SELECT 1 FROM evaluation_runs WHERE json_extract(body,'$.suite_id')=?
                          AND json_extract(body,'$.status') IN ('queued','running')""", (suite,)).fetchone():
                raise V2Error("TASK_ACTIVE", "仍有排队或运行中的教学评测")

        db.execute("PRAGMA secure_delete=ON")
        for suite in suites:
            for table in ("evaluation_runs", "evaluation_ballots", "evaluation_references"):
                db.execute(f"DELETE FROM {table} WHERE json_extract(body,'$.suite_id')=?", (suite,))
            db.execute("DELETE FROM evaluation_suites WHERE id=?", (suite,))
        db.execute("DELETE FROM assignment_submission_rosters WHERE id=?", (assignment_id,))
        db.execute("UPDATE assignment_gradebook_choices SET reason=? WHERE assignment_id=?", (REDACTED, assignment_id))
        batches = [row[0] for row in db.execute("SELECT id FROM v2_batches WHERE json_extract(body,'$.assignment_id')=?", (assignment_id,))]
        for batch in batches:
            if mode == "delete":
                db.execute("DELETE FROM v2_batch_items WHERE batch_id=?", (batch,))
                db.execute("DELETE FROM v2_batches WHERE id=?", (batch,))
                db.execute("DELETE FROM request_keys WHERE resource_id=? OR scope=?", (batch, "batch-retry:" + batch))
            else:
                db.execute("UPDATE v2_batches SET body=json_set(body,'$.name',?) WHERE id=?", (f"归档批次-{batch[:12]}", batch))

        for identifier, raw in tasks:
            db.execute("DELETE FROM learning_runs WHERE id=?", (identifier,))
            if mode == "delete":
                for table in ("records", "grade_corrections", "task_contexts"):
                    db.execute(f"DELETE FROM {table} WHERE task_id=?", (identifier,))
                db.execute("DELETE FROM learning_revisions WHERE id=?", (identifier,))
                db.execute("DELETE FROM request_keys WHERE resource_id=? OR scope IN (?,?)",
                           (identifier, "retry:" + identifier, "revision:" + identifier))
                db.execute("DELETE FROM tasks WHERE id=?", (identifier,))
                continue
            service.store._save(redact_task(json.loads(raw), stamp))
            for table in ("records", "grade_corrections"):
                for record_id, payload in db.execute(f"SELECT id,body FROM {table} WHERE task_id=?", (identifier,)).fetchall():
                    db.execute(f"UPDATE {table} SET body=? WHERE id=?", (redact_record(payload, stamp), record_id))
            db.execute("UPDATE grade_corrections SET reason=? WHERE task_id=?", (REDACTED, identifier))
        if mode == "delete":
            db.execute("DELETE FROM assignment_gradebook_choices WHERE assignment_id=?", (assignment_id,))
        assignment.update(retained_at=stamp, retention_mode=mode, revision=assignment["revision"] + 1)
        service.put("assignments", assignment)
    with service.store._lock:
        checkpoint = db.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
    return {**assignment, "checkpoint_complete": checkpoint[0] == 0}
