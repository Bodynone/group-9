"""Assignment-wide grade reconciliation. Confirmed records are never rewritten."""

from collections import defaultdict
import csv
from decimal import Decimal
import io
import json
import re
from unicodedata import normalize
from uuid import UUID, uuid4
from zipfile import ZIP_DEFLATED, ZipFile

from .schemas_v2 import V2Error, canonical, digest, money
from .storage import Store, now
from .tools_v2 import DynamicToolbox

FEEDBACK_PACKAGE_LIMIT = 32 * 1024 * 1024
TRACKING_STATES = {"missing": "缺交", "pending": "已交待确认", "conflict": "已交待选版本", "ready": "成绩已确定",
                   "duplicate": "重复提交", "unlisted": "名单外提交"}


class AssignmentGradebook:
    def __init__(self, service):
        self.service, self.store, self.db = service, service.store, service.db
        with self.store.transaction():
            self.db.execute("""CREATE TABLE IF NOT EXISTS assignment_gradebook_choices (
                id TEXT PRIMARY KEY, assignment_id TEXT NOT NULL, root_id TEXT NOT NULL,
                task_id TEXT NOT NULL, candidates_hash TEXT NOT NULL, reason TEXT NOT NULL, chosen_at TEXT NOT NULL
            )""")
            self.db.execute("CREATE INDEX IF NOT EXISTS gradebook_choice_assignment ON assignment_gradebook_choices (assignment_id, root_id)")
            self.db.execute("CREATE TABLE IF NOT EXISTS assignment_submission_rosters (id TEXT PRIMARY KEY, body TEXT NOT NULL)")

    @staticmethod
    def lineage_error():
        return V2Error("GRADEBOOK_HISTORY_INCONSISTENT", "提交关系或确认记录不完整，无法安全汇总此作业成绩")

    def _rows(self, assignment_id):
        # Request only metadata; a class export or listing never scans student text in Python.
        source = self.db.execute("""
            SELECT t.id, COALESCE(json_extract(t.body, '$.parent_id'), json_extract(v.body, '$.previous_task_id')),
                   json_extract(t.body, '$.submission_label'), json_extract(t.body, '$.status'),
                   json_extract(t.body, '$.created_at'), COALESCE(json_extract(v.body, '$.version_no'), 1),
                   b.id, json_extract(b.body, '$.name'), r.id, COALESCE(g.id, r.id),
                   COALESCE(g.created_at, json_extract(r.body, '$.confirmed_at')),
                   COALESCE(g.total, json_extract(r.body, '$.task.review.total')),
                   json_extract(t.body, '$.voided_at'), json_extract(t.body, '$.void_reason'),
                   json_extract(t.body, '$.submission_metadata_version')
            FROM task_contexts c JOIN tasks t ON t.id = c.task_id
            LEFT JOIN learning_revisions v ON v.id = t.id
            LEFT JOIN v2_batch_items i ON i.current_task_id = t.id
            LEFT JOIN v2_batches b ON b.id = i.batch_id
            LEFT JOIN records r ON r.task_id = t.id
            LEFT JOIN grade_corrections g ON g.rowid = (SELECT rowid FROM grade_corrections WHERE task_id=t.id ORDER BY rowid DESC LIMIT 1)
            WHERE json_extract(c.body, '$.assignment_id') = ? ORDER BY t.rowid DESC
        """, (assignment_id,))
        jobs, children, roots = {}, defaultdict(list), []
        for task, parent, label, status, added, version, batch, batch_name, original_record, record, confirmed, score, voided, void_reason, metadata in source:
            if status == "confirmed" and (not record or not confirmed or score is None):
                raise self.lineage_error()
            jobs[task] = {"parent": parent, "label": label, "status": status, "created_at": added, "revision": version,
                          "batch_id": batch, "batch_name": batch_name, "record_id": record, "confirmed_at": confirmed, "total": score,
                          "original_record_id": original_record, "voided_at": voided, "void_reason": void_reason, "metadata_version": metadata}
            if parent:
                children[parent].append(task)
            else:
                roots.append(task)

        choices = {}
        for row in self.db.execute("""SELECT root_id, id, task_id, candidates_hash, reason, chosen_at
                FROM assignment_gradebook_choices WHERE assignment_id=? ORDER BY rowid""", (assignment_id,)):
            root, identifier, task, fingerprint, reason, chosen = row
            choices[root] = {"id": identifier, "task_id": task, "candidates_hash": fingerprint, "reason": reason, "chosen_at": chosen}

        rows, visited = [], 0
        for root in roots:
            order, stack = [], [root]
            while stack:
                task = stack.pop()
                order.append(task)
                stack.extend(children[task])
            visited += len(order)
            candidates, heads, has_confirmed_descendant = [], [], set()
            batch = next((jobs[task] for task in order if jobs[task]["batch_id"]), None)
            for task in reversed(order):
                job = jobs[task]
                brief = {"task_id": task, "revision": job["revision"], "status": job["status"], "created_at": job["created_at"]}
                if not children[task]:
                    heads.append(brief)
                if job["status"] == "confirmed" and task not in has_confirmed_descendant:
                    candidates.append({**brief, **{k: job[k] for k in ("record_id", "confirmed_at", "total")}})
                if job["parent"] and (job["status"] == "confirmed" or task in has_confirmed_descendant):
                    has_confirmed_descendant.add(job["parent"])
            candidates.sort(key=lambda item: (item["revision"], item["task_id"]))
            heads.sort(key=lambda item: (item["revision"], item["task_id"]))
            fingerprint = digest([jobs[candidate["task_id"]]["original_record_id"] for candidate in candidates])
            previous = choices.get(root)
            choice = previous if len(candidates) > 1 and previous and previous["candidates_hash"] == fingerprint else None
            selected = candidates[0] if len(candidates) == 1 else next(
                (candidate for candidate in candidates if choice and candidate["task_id"] == choice["task_id"]), None)
            original = jobs[root]
            row = {"root_id": root, "submission_label": original["label"] or root[:8], "attempt_count": len(order),
                         "source": "batch" if batch else "single", "batch_name": batch["batch_name"] if batch else None,
                         "state": "ready" if selected else "conflict" if candidates else "pending", "selected": selected,
                         "candidates": candidates, "heads": heads, "choice": choice,
                         "selection_version": digest([fingerprint, previous["id"] if previous else None, original["metadata_version"],
                                                      [candidate["record_id"] for candidate in candidates]])}
            if original["voided_at"]:
                row.update(state="voided", selected=None, voided_at=original["voided_at"], void_reason=original["void_reason"])
            rows.append(row)
        if visited != len(jobs):
            raise self.lineage_error()
        return rows

    def _snapshot(self, assignment_id):
        assignment = self.service.get("assignments", assignment_id)
        rows = self._rows(assignment_id)
        counts = {state: sum(row["state"] == state for row in rows) for state in ("ready", "pending", "conflict")}
        return assignment, rows, counts, digest([assignment_id, rows])

    @staticmethod
    def _statistics(rows):
        scores = [Decimal(row["selected"]["total"]) for row in rows if row["selected"]]
        boundaries = [(0, 60), (60, 70), (70, 80), (80, 90), (90, 101)]
        labels = ["低于 60", "60 至未满 70", "70 至未满 80", "80 至未满 90", "90 至 100"]
        return {"count": len(scores), "average": money(sum(scores) / len(scores)) if scores else None,
                "minimum": money(min(scores)) if scores else None, "maximum": money(max(scores)) if scores else None,
                "bands": [{"label": label, "count": sum(lo <= score < hi for score in scores)}
                          for label, (lo, hi) in zip(labels, boundaries)]}

    def list(self, assignment_id, status, limit, offset, query=""):
        with self.store._snapshot():
            _, rows, counts, version = self._snapshot(assignment_id)
            term = query.strip().casefold()
            filtered = [row for row in rows if (status == row["state"] or (status == "all" and row["state"] != "voided")) and (
                not term or any(term in (row[key] or "").casefold() for key in ("submission_label", "root_id", "batch_name")))]
            return {"items": filtered[offset:offset + limit], "filtered_total": len(filtered), "total": sum(counts.values()),
                    "counts": counts, "voided_total": len(rows) - sum(counts.values()), "version": version, "statistics": self._statistics(rows)}

    @staticmethod
    def _roster_key(code):
        return normalize("NFC", code.strip().casefold())

    def _roster(self, assignment_id):
        row = self.db.execute("SELECT body FROM assignment_submission_rosters WHERE id=?", (assignment_id,)).fetchone()
        return json.loads(row[0]) if row else {"id": assignment_id, "revision": 0, "codes": []}

    def save_roster(self, assignment_id, expected_revision, text):
        codes, lines = [], {}
        for number, line in enumerate(text.removeprefix("\ufeff").splitlines(), start=1):
            code = normalize("NFC", line.strip())
            if not code:
                continue
            if not re.fullmatch(r"[^\W_][\w-]{0,63}", code):
                raise V2Error("INVALID_ROSTER_CODE", f"第 {number} 行的匿名号格式无效，请每行填写一个编号", 422)
            key = self._roster_key(code)
            if key in lines:
                raise V2Error("DUPLICATE_ROSTER_CODE", f"第 {number} 行与第 {lines[key]} 行的匿名号重复", 422)
            if len(codes) >= 1000:
                raise V2Error("ROSTER_LIMIT", "本作业的应交名单最多包含 1000 个匿名号", 422)
            codes.append(code)
            lines[key] = number
        with self.store.transaction():
            if self.service.get("assignments", assignment_id).get("retained_at"):
                raise V2Error("ASSIGNMENT_RETAINED", "该作业已执行结课清理")
            current = self._roster(assignment_id)
            if current["revision"] != expected_revision:
                raise V2Error("REVISION_CONFLICT", "应交名单已被更新，请刷新后再核对")
            if current["codes"] == codes:
                return current
            return self.service.put("assignment_submission_rosters", {
                "id": assignment_id, "revision": expected_revision + 1, "codes": codes})

    def _tracking(self, assignment_id):
        _, submissions, _, gradebook_version = self._snapshot(assignment_id)
        roster = self._roster(assignment_id)
        version = digest([gradebook_version, roster["revision"]])
        rows, outside = [], []
        if roster["codes"]:
            matched = {self._roster_key(code): [] for code in roster["codes"]}
            for row in submissions:
                if row["state"] == "voided":
                    continue
                label = row["submission_label"]
                key = re.sub(r"\.(txt|md)$", "", self._roster_key(label))
                entry = {"root_id": row["root_id"], "submission_label": label, "batch_name": row["batch_name"], "state": row["state"]}
                if key in matched:
                    matched[key].append(entry)
                else:
                    outside.append({"code": label, "state": "unlisted", "submissions": [entry]})
            for code in roster["codes"]:
                entries = matched[self._roster_key(code)]
                state = entries[0]["state"] if entries else "missing"
                if len(entries) > 1:
                    state = "duplicate"
                rows.append({"code": code, "state": state, "submissions": entries})
        return roster, rows + outside, version

    def tracking(self, assignment_id, status, limit, offset):
        with self.store._snapshot():
            roster, rows, version = self._tracking(assignment_id)
            counts = dict.fromkeys(TRACKING_STATES, 0)
            for row in rows:
                counts[row["state"]] += 1
            filtered = rows if status == "all" else [row for row in rows if row["state"] == status]
            return {"roster": roster, "counts": counts, "version": version,
                    "items": filtered[offset:offset + limit], "filtered_total": len(filtered)}

    def export_tracking(self, assignment_id, expected_version):
        with self.store._snapshot():
            roster, rows, version = self._tracking(assignment_id)
            if version != expected_version:
                raise V2Error("TRACKING_CHANGED", "提交核对已更新，请刷新后再下载")
            if not roster["codes"]:
                raise V2Error("ROSTER_REQUIRED", "请先保存应交名单")
            out = io.StringIO(newline="")
            out.write("\ufeff")
            writer = csv.writer(out)
            writer.writerow(["匿名号或提交标识", "核对状态", "原提交份数", "原提交编号"])
            for row in rows:
                writer.writerow([Store._csv_text(row["code"]), TRACKING_STATES[row["state"]], len(row["submissions"]),
                                 " | ".join(entry["root_id"] for entry in row["submissions"])])
            return out.getvalue()

    def select(self, assignment_id, root_id, body):
        with self.store.transaction():
            if self.service.get("assignments", assignment_id).get("retained_at"):
                raise V2Error("ASSIGNMENT_RETAINED", "该作业已执行结课清理")
            row = next((r for r in self._rows(assignment_id) if r["root_id"] == root_id), None)
            if row is None:
                raise V2Error("NOT_FOUND", "此作业没有这条原提交", 404)
            if row["state"] == "voided":
                raise V2Error("SUBMISSION_VOIDED", "原提交已作废，请恢复后再操作")
            if row["selection_version"] != body["version"]:
                raise V2Error("GRADEBOOK_CHANGED", "候选成绩或人工选择已变化，请刷新总账")
            if len(row["candidates"]) < 2 or not any(c["task_id"] == body["task_id"] for c in row["candidates"]):
                raise V2Error("INVALID_GRADEBOOK_SELECTION", "只能从当前分叉中的已确认候选成绩选择", 422)
            reason = body["reason"].strip()
            self.service.nonblank(reason)
            token = str(uuid4())
            original_ids = [self.store._get(candidate["task_id"])["record_id"] for candidate in row["candidates"]]
            self.db.execute("INSERT INTO assignment_gradebook_choices VALUES (?,?,?,?,?,?,?)", (
                token, assignment_id, root_id, body["task_id"], digest(original_ids), reason, now()))
            return {"choice_id": token}

    def relabel(self, identifier, body):
        with self.store.transaction():
            task = self.service.task(identifier)
            assignment_id = task.get("assignment_id")
            if not assignment_id:
                raise V2Error("STATE_CONFLICT", "只能更正课程作业的提交标识")
            if body.get("expected_gradebook_version"):
                self._checked_snapshot(assignment_id, body["expected_gradebook_version"])
            root = self.service.original_submission(task)
            if root.get("retained_at"):
                raise V2Error("ASSIGNMENT_RETAINED", "该作业已执行结课清理")
            label = body["submission_label"].strip()
            if not label or any(ord(char) < 32 or ord(char) == 127 for char in label):
                raise V2Error("INVALID_LABEL", "提交标识须为一行可见文本", 422)
            previous = root.get("submission_label")
            if label != previous:
                root.update(submission_label=label, submission_metadata_version=str(uuid4()))
                self.store._append_trace(root, "label_updated", details={"before": previous, "after": label, "reason": body["reason"].strip()})
                self.store._save(root)
            return {"root_id": root["id"], "submission_label": label}

    def disposition(self, assignment_id, root_id, body, voided):
        with self.store.transaction():
            assignment, rows, _ = self._checked_snapshot(assignment_id, body["version"])
            if assignment.get("retained_at"):
                raise V2Error("ASSIGNMENT_RETAINED", "该作业已执行结课清理")
            row = next((item for item in rows if item["root_id"] == root_id), None)
            if row is None:
                raise V2Error("NOT_FOUND", "此作业没有这条原提交", 404)
            reason = body["reason"].strip()
            if not reason:
                raise V2Error("REASON_REQUIRED", "请填写处理理由", 422)
            root = self.store._get(root_id)
            if bool(root.get("voided_at")) == voided:
                return {"root_id": root_id, "voided": voided}
            if voided and any(head["status"] in ("queued", "running") for head in row["heads"]):
                raise V2Error("TASK_ACTIVE", "该提交仍在批改，请等任务结束后再作废")
            root.update(voided_at=now() if voided else None, void_reason=reason if voided else None,
                        submission_metadata_version=str(uuid4()))
            self.store._append_trace(root, "submission_voided" if voided else "submission_restored", details={"reason": reason})
            self.store._save(root)
            return {"root_id": root_id, "voided": voided}

    def record(self, identifier):
        with self.store._snapshot():
            row = self.db.execute("SELECT body FROM records WHERE id=? UNION ALL SELECT body FROM grade_corrections WHERE id=?",
                                  (identifier, identifier)).fetchone()
            if not row:
                raise V2Error("NOT_FOUND", "确认记录不存在", 404)
            return row[0]

    def correction_context(self, identifier):
        with self.store._snapshot():
            task = self.service.task(identifier)
            if task["status"] != "confirmed" or not task.get("assignment_id"):
                raise V2Error("STATE_CONFLICT", "请选择作业中已确认的成绩")
            record = self.service.effective_record(identifier)
            can_correct = not task.get("retained_at") and any(row["selected"] and row["selected"]["task_id"] == identifier
                                                             for row in self._rows(task["assignment_id"]))
            history = [{"record_id": key, "supersedes_record_id": prior, "created_at": date, "total": total, "reason": reason}
                       for key, prior, date, total, reason in self.db.execute("""SELECT id, previous_record_id, created_at, total, reason
                           FROM grade_corrections WHERE task_id=? ORDER BY rowid DESC""", (identifier,))]
            return {"record_id": record["record_id"], "original_record_id": task["record_id"], "review": record["task"]["review"],
                    "can_correct": can_correct, "history": history}

    def correct(self, identifier, body):
        with self.store.transaction():
            current = self.correction_context(identifier)
            if body["expected_record_id"] != current["record_id"]:
                raise V2Error("RECORD_CONFLICT", "成绩已被更正，请刷新后再核对")
            if not current["can_correct"]:
                raise V2Error("STATE_CONFLICT", "只能更正总账当前采用且未作废的成绩")
            task = self.service.task(identifier)
            self.service.versions(task, {**body, "expected_review_revision": task["review_revision"]})
            reason = body["correction_reason"].strip()
            if not reason or any(not entry["reviewed"] or not entry["reason"].strip() for entry in body["dimensions"]):
                raise V2Error("INCOMPLETE_CORRECTION", "请确认每项档位和理由，并填写更正原因", 422)
            calculated = DynamicToolbox(task).calculate_scores(body["dimensions"])
            if not calculated["ok"]:
                raise V2Error("RUBRIC_INVALID", calculated["errors"][0], 422)
            entries = {item["dimension_id"]: item for item in body["dimensions"]}
            prior = {item["dimension_id"]: item for item in current["review"]["dimensions"]}
            dimensions = [{**entries[item["dimension_id"]], "score": item["score"]} for item in calculated["dimensions"]]
            differences = [{"dimension_id": item["dimension_id"], "before": prior[item["dimension_id"]], "after": item}
                           for item in dimensions if item != prior[item["dimension_id"]]]
            if not differences:
                raise V2Error("UNCHANGED_CORRECTION", "更正后的档位和评语没有变化", 422)
            record_id, created_at = str(uuid4()), now()
            previous = self.service.effective_record(identifier)
            review = {"total": calculated["total"], "dimensions": dimensions}
            corrected_task = {**previous["task"], "record_id": record_id, "review": review, "updated_at": created_at}
            record = {**previous, "record_id": record_id, "confirmed_at": created_at, "task": corrected_task,
                      "supersedes_record_id": current["record_id"], "correction": {"reason": reason, "before_total": current["review"]["total"],
                                                                                   "after_total": review["total"], "dimension_diffs": differences}}
            if "learning" in record:
                record["learning"] = {**record["learning"], "feedback": self.service.learning.feedback(corrected_task)}
            self.db.execute("INSERT INTO grade_corrections VALUES (?,?,?,?,?,?,?)",
                            (record_id, identifier, current["record_id"], created_at, review["total"], reason, canonical(record)))
            return self.correction_context(identifier)

    def _checked_snapshot(self, assignment_id, expected_version):
        assignment, rows, counts, version = self._snapshot(assignment_id)
        if expected_version != version:
            raise V2Error("GRADEBOOK_CHANGED", "作业成绩总账已更新，请刷新后再试")
        return assignment, rows, counts

    def _confirmed_review(self, assignment, selected, definition):
        confirmed = json.loads(self.record(selected["record_id"]))
        task = confirmed["task"]
        if task["rubric_version_id"] != assignment["rubric_version_id"] or task["assignment_id"] != assignment["id"]:
            raise self.lineage_error()
        grade = task["review"]
        entries = {d["dimension_id"]: d for d in grade["dimensions"]}
        if set(entries) != {d["id"] for d in definition["dimensions"]}:
            raise self.lineage_error()
        return grade, entries

    def export(self, assignment_id, expected_version):
        with self.store._snapshot():
            assignment, rows, counts = self._checked_snapshot(assignment_id, expected_version)
            if not counts["ready"]:
                raise V2Error("NO_CONFIRMED_RECORDS", "暂无可导出的已确定成绩")
            definition = self.service.get("rubric_versions", assignment["rubric_version_id"])["definition"]
            out = io.StringIO(newline="")
            out.write("\ufeff")
            writer, safe = csv.writer(out), Store._csv_text
            writer.writerow(["匿名提交号", "原提交编号", "来源批次", "采用稿次", "采用任务编号", "量表版本",
                             *[safe(d["name"]) for d in definition["dimensions"]], "总分", "确认记录编号", "确认时间"])
            for row in rows:
                if not (selected := row["selected"]):
                    continue
                grade, entries = self._confirmed_review(assignment, selected, definition)
                writer.writerow([safe(row["submission_label"]), row["root_id"], safe(row["batch_name"] or ""), selected["revision"],
                                 selected["task_id"], assignment["rubric_version_id"], *[entries[d["id"]]["score"] for d in definition["dimensions"]],
                                 grade["total"], selected["record_id"], selected["confirmed_at"]])
            return out.getvalue(), counts["ready"], counts["pending"] + counts["conflict"]

    def _feedback(self, assignment, row, definition):
        selected = row["selected"]
        grade, entries = self._confirmed_review(assignment, selected, definition)
        try:
            safe_label = re.sub(r"[^\w-]+", "-", row["submission_label"]).strip("-_")[:40] or "submission"
            filename = f"feedback-{safe_label}-{UUID(row['root_id'])}.txt"
        except ValueError:
            raise self.lineage_error() from None
        lines = ["作业反馈（已确认）", f"作业：{assignment['title']}", f"匿名号：{row['submission_label']}",
                 f"采用稿次：第 {selected['revision']} 稿", f"总分：{grade['total']} / {definition['total_score']}", ""]
        for dimension in definition["dimensions"]:
            entry = entries[dimension["id"]]
            lines.extend([f"{dimension['name']}：{entry['score']} / {dimension['max_score']}", entry["reason"], ""])
        return {"filename": filename, "text": "\n".join(lines)}

    def feedback(self, assignment_id, root_id, expected_version):
        with self.store._snapshot():
            assignment, rows, _ = self._checked_snapshot(assignment_id, expected_version)
            if assignment.get("retained_at"):
                raise V2Error("ASSIGNMENT_RETAINED", "结课清理已移除评语，请使用清理前的反馈存档")
            row = next((row for row in rows if row["root_id"] == root_id), None)
            if row is None:
                raise V2Error("NOT_FOUND", "此作业没有这条原提交", 404)
            if row["selected"] is None:
                raise V2Error("NO_CONFIRMED_RECORDS", "此提交尚未确定采用的成绩")
            definition = self.service.get("rubric_versions", assignment["rubric_version_id"])["definition"]
            return self._feedback(assignment, row, definition)

    def feedback_package(self, assignment_id, expected_version):
        with self.store._snapshot():
            assignment, rows, counts = self._checked_snapshot(assignment_id, expected_version)
            if assignment.get("retained_at"):
                raise V2Error("ASSIGNMENT_RETAINED", "结课清理已移除评语，请使用清理前的反馈存档")
            if not counts["ready"]:
                raise V2Error("NO_CONFIRMED_RECORDS", "暂无可打包的反馈")
            definition = self.service.get("rubric_versions", assignment["rubric_version_id"])["definition"]
            buffer, index = io.BytesIO(), io.StringIO(newline="")
            index.write("\ufeff")
            writer = csv.writer(index)
            writer.writerow(["匿名号", "原提交编号", "采用稿次", "反馈文件名", "总分", "是否含更正"])
            size = 0
            with ZipFile(buffer, "w", compression=ZIP_DEFLATED, compresslevel=5) as bundle:
                for row in rows:
                    if row["selected"] is None:
                        continue
                    feedback = self._feedback(assignment, row, definition)
                    content = feedback["text"].encode("utf-8-sig")
                    size += len(content)
                    if size > FEEDBACK_PACKAGE_LIMIT:
                        raise V2Error("FEEDBACK_PACKAGE_LIMIT", "反馈包超过 32 MiB，请逐份下载", 413)
                    bundle.writestr(feedback["filename"], content)
                    record = self.db.execute("SELECT 1 FROM grade_corrections WHERE id=?", (row["selected"]["record_id"],)).fetchone()
                    writer.writerow([Store._csv_text(row["submission_label"]), row["root_id"], row["selected"]["revision"], feedback["filename"], row["selected"]["total"], "是" if record else "否"])
                manifest = index.getvalue().encode("utf-8")
                if size + len(manifest) > FEEDBACK_PACKAGE_LIMIT:
                    raise V2Error("FEEDBACK_PACKAGE_LIMIT", "反馈包超过 32 MiB，请逐份下载", 413)
                bundle.writestr("index.csv", manifest)
            return buffer.getvalue(), counts["ready"], counts["pending"] + counts["conflict"]
