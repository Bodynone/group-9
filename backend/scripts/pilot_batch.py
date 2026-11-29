"""Run two public synthetic fixtures sets with the configured provider and an in-memory database."""

import argparse
import asyncio
from collections import Counter
from datetime import datetime
from decimal import Decimal
import json
from pathlib import Path
from time import perf_counter
from uuid import uuid4
from zoneinfo import ZoneInfo

from backend.app import create_app
from backend.config import Settings

ROOT = Path(__file__).resolve().parents[2]
BENCHMARK = ROOT / "samples/v2-benchmark"


async def run(limit, interval, output):
    settings = Settings.from_env()
    settings.database_path = ":memory:"
    settings.min_request_interval = max(settings.min_request_interval, interval)
    if not settings.api_key or not settings.model or not settings.base_url:
        raise SystemExit("当前环境未提供真实模型配置")
    output.parent.mkdir(parents=True, exist_ok=True)
    app = create_app(settings=settings)
    service, runner, store = app.state.v2_service, app.state.v2_runner, app.state.store
    result = {"mode": "real_model_public_synthetic", "started_at": datetime.now(ZoneInfo("Asia/Shanghai")).isoformat(),
              "model": settings.model, "min_request_interval_seconds": settings.min_request_interval,
              "human_verified": False, "retrieval_enabled": False, "audit_enabled": False, "batches": []}
    try:
        for subject in ("software", "database"):
            definition = json.loads((BENCHMARK / "rubrics" / f"{subject}.json").read_text(encoding="utf-8"))
            course = service.course(definition["title"])
            rubric = service.new_rubric(definition["title"])
            draft = rubric["draft"]
            version = service.update_version(draft["id"], draft["revision"], definition)
            version = service.publish_version(version["id"], version["revision"])
            assignment = service.assignment({"course_id": course["id"], "title": definition["title"], "rubric_version_id": version["id"],
                                             "instructions": "按本作业冻结的量表逐项批改这份合成文本。", "reference_text": ""})
            service.publish_assignment(assignment["id"], assignment["revision"])
            files = [{"filename": file.name, "submission_label": file.name, "text": file.read_bytes().decode("utf-8")}
                     for file in sorted(BENCHMARK.glob(f"{subject}-*.txt"))[:limit]]
            batch = service.submit({"assignment_id": assignment["id"], "name": subject, "files": files}, str(uuid4()), batch=True)
            start = perf_counter()
            for item in batch["items"]:
                runner.schedule(item["task_id"])
            await asyncio.gather(*(runner.active[item["task_id"]] for item in batch["items"]))
            rows = []
            for item in batch["items"]:
                task = service.task(item["task_id"])
                usages = [event["details"] for event in task["trace"] if event["kind"] == "model_usage"]
                transports = [event["details"] for event in task["trace"] if event["kind"] == "model_transport"]
                stamps = {event["kind"]: datetime.fromisoformat(event["created_at"]) for event in task["trace"]}
                costs = [Decimal(str(entry["cost_cny"])) for entry in usages if entry.get("cost_cny") is not None]
                rows.append({"sample": item["filename"], "status": task["status"], "error_code": (task.get("error") or {}).get("code"),
                             "elapsed_seconds": round((stamps[task["status"]] - stamps["running"]).total_seconds(), 2),
                             "model_calls": task["model_calls"], "reported_429_responses": sum(row["rate_limits"] for row in transports),
                             "prompt_tokens": sum(row["prompt_tokens"] for row in usages), "completion_tokens": sum(row["completion_tokens"] for row in usages),
                             "cost_cny": str(sum(costs, Decimal(0))) if costs and len(costs) == len(usages) else None})
            result["batches"].append({"subject": subject, "planned": len(files), "statuses": dict(Counter(row["status"] for row in rows)),
                                      "wall_seconds": round(perf_counter() - start, 2), "rows": rows})
            output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            print(subject, result["batches"][-1]["statuses"], flush=True)
    finally:
        await runner.close()
        store.close()
    return 0 if all(batch["statuses"].get("pending_review") == batch["planned"] for batch in result["batches"]) else 1


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--limit", type=int, choices=range(1, 11), default=10)
    parser.add_argument("--interval", type=float, default=2)
    parser.add_argument("--output", type=Path, required=True)
    options = parser.parse_args()
    raise SystemExit(asyncio.run(run(options.limit, options.interval, options.output)))
