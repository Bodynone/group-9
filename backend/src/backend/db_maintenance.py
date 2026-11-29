"""Verified SQLite backup and offline restoration for the single-worker deployment."""

from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import sqlite3
from tempfile import NamedTemporaryFile


KEY_TABLES = ("assignments", "tasks", "records", "grade_corrections", "v2_batches", "v2_batch_items", "task_contexts")


def read_only(path):
    return sqlite3.connect(Path(path).resolve(strict=True).as_uri() + "?mode=ro", uri=True)


def verify(connection):
    if connection.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
        raise RuntimeError("SQLite 完整性检查失败")
    tables = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    result = {}
    for table in KEY_TABLES:
        if table not in tables:
            continue
        checksum = hashlib.sha256()
        count = 0
        for row in connection.execute(f"SELECT * FROM {table} ORDER BY rowid"):
            checksum.update(json.dumps(row, ensure_ascii=False, separators=(",", ":")).encode("utf-8") + b"\n")
            count += 1
        result[table] = {"rows": count, "sha256": checksum.hexdigest()}
    return result


def backup_database(source, destination, *, replace=False):
    destination = Path(destination).resolve()
    with NamedTemporaryFile(dir=destination.parent, prefix=".sqlite-backup-", delete=False) as temp:
        temporary = Path(temp.name)
    started_snapshot = not source.in_transaction
    try:
        if started_snapshot:
            source.execute("BEGIN")
        expected = verify(source)
        with closing(sqlite3.connect(temporary)) as target:
            source.backup(target)
            if verify(target) != expected:
                raise RuntimeError("备份关键表的行数或指纹与源快照不同")
            target.execute("PRAGMA journal_mode=DELETE")
        if replace:
            os.replace(temporary, destination)
        else:
            os.link(temporary, destination)
        return expected
    finally:
        if started_snapshot and source.in_transaction:
            source.rollback()
        temporary.unlink(missing_ok=True)


def restore_database(backup, destination, *, offline):
    if not offline:
        raise ValueError("请先停止前后端服务，再用 --offline 确认恢复")
    destination = Path(destination).resolve()
    if destination == Path(backup).resolve(strict=True):
        raise ValueError("备份路径和目标数据库路径必须不同")
    if any(Path(str(destination) + suffix).exists() for suffix in ("-wal", "-shm", "-journal")):
        raise ValueError("目标库仍有日志文件。确认服务已停止，保留旧库及日志作为回滚副本后再恢复")
    with closing(read_only(backup)) as source:
        return backup_database(source, destination, replace=True)
