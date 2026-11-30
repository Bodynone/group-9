"""Provision the first classroom teacher or seed an explicit demonstration DB."""

import argparse
from getpass import getpass
import os
from pathlib import Path
import re

from .classroom import Classroom
from .storage import Store


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", required=True, type=Path)
    sub = parser.add_subparsers(dest="action", required=True)
    teacher = sub.add_parser("teacher")
    teacher.add_argument("login")
    teacher.add_argument("name")
    sub.add_parser("demo")
    args = parser.parse_args()
    if args.action == "teacher" and not re.fullmatch(r"[a-z0-9][a-z0-9_.-]{2,39}", args.login):
        parser.error("账号名须为 3 至 40 位小写字母、数字或 ._-")
    teacher_password = os.getenv("CLASSROOM_SEED_TEACHER_PASSWORD") or getpass("教师密码：")
    if not 10 <= len(teacher_password) <= 128:
        parser.error("教师密码长度须为 10 至 128")
    if args.action == "demo":
        student_password = os.getenv("CLASSROOM_SEED_STUDENT_PASSWORD") or getpass("学生密码：")
        if not 10 <= len(student_password) <= 128:
            parser.error("学生密码长度须为 10 至 128")
    store = Store(args.database)
    try:
        classroom = Classroom(store)
        if args.action == "demo":
            if classroom.seed(teacher_password, student_password):
                print("已初始化课堂，登录账号为 demo-teacher 和 demo-student。")
            else:
                print("已有示例课程，账号密码保持原值。")
        else:
            with store.transaction():
                if classroom.one("SELECT id FROM cl_users WHERE login=?", (args.login,)):
                    parser.error("该账号已存在")
                classroom.account(args.login, args.name, teacher_password, "teacher")
            print("已初始化教师账号。")
    finally:
        store.close()


if __name__ == "__main__":
    main()
