"""Run with uv run --project backend python backend/scripts/db_backup.py --help."""

import argparse
from contextlib import closing
from datetime import datetime
import json
from pathlib import Path
import sqlite3
from uuid import uuid4

from backend.db_maintenance import backup_database, read_only, restore_database, verify


def main():
    parser = argparse.ArgumentParser(description="备份、校验或停机恢复阅见 SQLite 数据库")
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument("--backup", type=Path, metavar="DATABASE")
    modes.add_argument("--verify", type=Path, metavar="DATABASE")
    modes.add_argument("--restore", type=Path, metavar="BACKUP")
    parser.add_argument("--output", type=Path, help="备份或恢复后的文件路径")
    parser.add_argument("--offline", action="store_true", help="确认前后端已停止，仅恢复时使用")
    args = parser.parse_args()
    try:
        if args.backup:
            tag = datetime.now().strftime("%Y%m%d-%H%M%S")
            path = args.output or args.backup.with_name(f"{args.backup.stem}-{tag}-{uuid4().hex[:8]}.sqlite3")
            with closing(read_only(args.backup)) as source:
                checks = backup_database(source, path)
        elif args.verify:
            path = args.verify
            with closing(read_only(path)) as source:
                checks = verify(source)
        else:
            if not args.output:
                parser.error("--restore 需要 --output 指定目标数据库")
            path = args.output
            checks = restore_database(args.restore, path, offline=args.offline)
        print(json.dumps({"path": str(path.resolve()), "tables": checks}, ensure_ascii=False))
    except (OSError, sqlite3.Error, ValueError, RuntimeError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
