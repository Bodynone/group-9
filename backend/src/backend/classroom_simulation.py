"""Generate independent synthetic classroom fixtures and evaluate the correctness-rate baseline."""

import argparse
from collections import Counter, defaultdict
from datetime import UTC, datetime, timedelta
import json
from pathlib import Path
from random import Random
from statistics import mean

from backend.classroom_content import CHAPTERS

PROFILES = ("基础好", "概念混淆型", "刷题型", "低投入型")
DIALOGUES = (
    "验收的时候检测 CSV 字段，是不是就等于确认老师的需求？",
    "已经逐条符合规格，这和确认产品能满足用户实际任务是不是一样？",
    "我把用户访谈写成验证报告，验证和确认可以混用吗？",
    "验证和确认是否相同？我拿字段测试当成老师能及时发成绩的证据。",
    "观察教师使用产品就是验证吗？验证与确认怎么区分？",
)


def generate(size, seed):
    rng = Random(seed)
    topics = [topic[0] for _, _, chapter in CHAPTERS for topic in chapter]
    students, events = [], []
    genesis = datetime(2026, 1, 1, tzinfo=UTC)

    def event(actor, verb, obj, topic, result, sequence):
        identifier = f"{actor}-{len(events):06d}"
        events.append({"id": identifier, "actor": actor, "verb": verb, "object": obj, "result": result,
                       "context": {"course": "synthetic-software-engineering", "topic": topic},
                       "timestamp": (genesis + timedelta(seconds=sequence * 360)).isoformat()})

    for index in range(size):
        actor = f"sim-{index + 1:03d}"
        profile = PROFILES[index % len(PROFILES)]
        low, high = ((0.68, .99), (.44, .93), (.42, .91), (.20, .77))[index % len(PROFILES)]
        truth = {topic: round(rng.uniform(low, high), 3) for topic in topics}
        for target in ("verification", "validation"):
            truth[target] = max(.10, truth[target] - (.42 if profile == "概念混淆型" else .17))
        students.append({"id": actor, "profile": profile, "true_mastery": truth,
                         "misconceptions": ["验证与确认混淆"] if profile == "概念混淆型" else []})
        targets = ["verification", "validation", *rng.sample(topics[:-10], 6)]
        for sequence in range(56):
            topic = targets[sequence % len(targets)]
            if sequence in (8, 17, 42) and profile == "概念混淆型":
                event(actor, "asked", "tutor", "verification", {
                    "question": rng.choice(DIALOGUES), "truth": "验证与确认混淆",
                }, sequence)
            elif sequence % 7 == 0:
                event(actor, "seeked" if profile == "低投入型" else "viewed",
                      f"resource-{topic}", topic, {"duration": rng.randint(3, 90)}, sequence)
            else:
                slip = .08 if profile == "刷题型" else 0.0
                score = float(rng.random() < min(.98, truth[topic] + slip))
                event(actor, "graded", f"question-{topic}-{sequence % 3}", topic, {
                    "score": score, "milliseconds": rng.randrange(800, 90000),
                }, sequence)
    return {"synthetic": True, "seed": seed, "students": students, "events": events}


def auc(outcomes, predictions):
    positives = [value for value, truth in zip(predictions, outcomes, strict=True) if truth]
    negatives = [value for value, truth in zip(predictions, outcomes, strict=True) if not truth]
    if not positives or not negatives:
        return None
    wins = sum(1 if positive > negative else .5 if positive == negative else 0
               for positive in positives for negative in negatives)
    return round(wins / (len(positives) * len(negatives)), 4)


def evaluate(dataset):
    event_scores = defaultdict(list)
    evidence = defaultdict(list)
    questions = defaultdict(list)
    actors = {student["id"]: student for student in dataset["students"]}
    for event in dataset["events"]:
        if event["verb"] == "graded":
            pair = (event["actor"], event["context"]["topic"])
            event_scores[pair].append(event["result"]["score"])
            evidence[pair].append(event["id"])
        if event["verb"] == "asked":
            questions[event["actor"]].append(event)
    predicted, actual = [], []
    rankings = defaultdict(list)
    expected_rankings = defaultdict(list)
    for (actor, topic), values in event_scores.items():
        estimate = mean(values)
        true = actors[actor]["true_mastery"][topic]
        predicted.append(estimate)
        actual.append(true)
        rankings[topic].append(estimate)
        expected_rankings[topic].append(true)
    outcomes = [value >= .7 for value in actual]
    unique_ids = {event["id"] for event in dataset["events"]}
    guessed = {actor for actor, messages in questions.items() if any(
        "验证" in event["result"]["question"] and "确认" in event["result"]["question"] and
        any(word in event["result"]["question"] for word in ("相同", "一样", "混", "等于", "就是"))
        for event in messages)}
    expected = {actor for actor, student in actors.items() if student["misconceptions"]}
    tp = len(guessed & expected)
    top = lambda scores: sorted(scores, key=lambda topic: (mean(scores[topic]), topic))[:5]
    reference, ranked = top(expected_rankings), top(rankings)
    return {"mode": "synthetic correctness-rate baseline", "n_students": len(actors),
            "profiles": dict(Counter(student["profile"] for student in actors.values())),
            "events": len(unique_ids), "dialogues": sum(map(len, questions.values())), "student_topic_pairs": len(actual),
            "mastery_mae": round(mean(abs(left - right) for left, right in zip(predicted, actual, strict=True)), 4),
            "mastery_auc_at_0_7": auc(outcomes, predicted),
            "mastery_accuracy_at_0_7": round(mean((estimate >= .7) == truth for estimate, truth in zip(predicted, outcomes, strict=True)), 4),
            "misconception_f1_synthetic_patterns": round(2 * tp / (len(guessed) + len(expected)), 4) if guessed or expected else None,
            "evidence_reference_validity": round(mean(identifier in unique_ids for values in evidence.values() for identifier in values), 4),
            "weak_topic_hit_at_5": round(len(set(reference) & set(ranked)) / len(reference), 4),
            "synthetic_reference_weak_topics": reference, "predicted_weak_topics": ranked}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--seed", type=int, default=20261130)
    parser.add_argument("--students", type=int, default=100)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if not 100 <= args.students <= 1000:
        parser.error("学生数量须为 100 至 1000")
    fixtures = generate(args.students, args.seed)
    metrics = evaluate(fixtures)
    if args.output:
        args.output.mkdir(parents=True, exist_ok=True)
        (args.output / "synthetic-events.json").write_text(json.dumps(fixtures, ensure_ascii=False, indent=2), encoding="utf-8")
        (args.output / "baseline-metrics.json").write_text(json.dumps(metrics, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(metrics, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
