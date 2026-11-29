"""Back up file databases before first additive v2 migration."""

from pathlib import Path
import sqlite3
from uuid import uuid4


def backup_before_v2(store):
    if store.path == ":memory:":
        return None
    with store._lock:
        if store._connection.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_contexts'").fetchone():
            return None
        path = Path(store.path)
        destination = path.parent / "migration-backups" / (path.stem + "-pre-v2-" + str(uuid4()) + ".sqlite3")
        destination.parent.mkdir(parents=True, exist_ok=True)
        with sqlite3.connect(destination) as target:
            store._connection.backup(target)
            if target.execute("PRAGMA quick_check").fetchone()[0] != "ok":
                raise RuntimeError("迁移备份校验失败")
        return str(destination)


def migrate_vnext(store):
    with store._lock:
        exists = store._connection.execute("SELECT 1 FROM sqlite_master WHERE name='schema_migrations'").fetchone()
        if exists and store._connection.execute("SELECT 1 FROM schema_migrations WHERE version='vnext-1'").fetchone():
            return
        backup_path = None
        if store.path != ":memory:" and store._connection.execute("SELECT EXISTS(SELECT 1 FROM tasks)").fetchone()[0]:
            from .db_maintenance import backup_database
            path = Path(store.path)
            dest = path.parent / "migration-backups" / f"{path.stem}-pre-vnext-{uuid4()}.sqlite3"
            dest.parent.mkdir(parents=True, exist_ok=True)
            backup_database(store._connection, dest)
            backup_path = str(dest)
        with store.transaction():
            store._connection.execute("CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL, backup_path TEXT)")
            store._connection.execute("""CREATE TABLE IF NOT EXISTS grade_corrections (
                id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), previous_record_id TEXT NOT NULL UNIQUE,
                created_at TEXT NOT NULL, total TEXT NOT NULL, reason TEXT NOT NULL, body TEXT NOT NULL)""")
            store._connection.execute("CREATE INDEX IF NOT EXISTS grade_correction_task ON grade_corrections(task_id)")
            store._connection.execute("INSERT OR IGNORE INTO schema_migrations VALUES ('vnext-1', datetime('now'), ?)", (backup_path,))
