from __future__ import annotations

import json
import os
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

from compare_models.engine import fixture_catalog, replay_evidence, task_of
from compare_models.ranker.bootstrap import build_evidence_pairs
from compare_models.ranker.schema import (
    TRAINING_PAIR_SCHEMA,
    validate_compare_run,
    validate_feedback_payload,
)
from compare_models.ranker.train import build_feedback_pairs

RECORD_KIND_COMPARE_RUN = "/api/compare-run"


def _load_evidence(path: str | None) -> list:
    if path and Path(path).is_file():
        return json.loads(Path(path).read_text(encoding="utf-8"))
    return replay_evidence()


def _load_records(data_dir: str) -> list:
    db_path = Path(data_dir) / "records.sqlite"
    if not db_path.is_file():
        return []
    db = sqlite3.connect(db_path)
    try:
        return [
            {"id": row[0], "kind": row[1], "payload": row[2]}
            for row in db.execute("SELECT id, kind, payload FROM comparison_records").fetchall()
        ]
    finally:
        db.close()


def build_training_set(
    *, data_dir: str = "./data", evidence_file: str | None = None, prompt: str | None = None
) -> dict:
    evidence = _load_evidence(evidence_file or os.environ.get("EVIDENCE_FILE"))
    rows = _load_records(data_dir)
    compare_runs = [
        json.loads(r["payload"])
        for r in rows
        if r["kind"] == RECORD_KIND_COMPARE_RUN and validate_compare_run(json.loads(r["payload"]))
    ]
    feedback_by_run = {}
    for row in rows:
        if row["kind"] != "/api/feedback":
            continue
        if not validate_feedback_payload(row["payload"]):
            continue
        payload = json.loads(row["payload"])
        feedback_by_run[payload["run"]] = payload

    groups = []
    for run in compare_runs:
        catalog = [{**m, "status": "pass", "tokens": run.get("prompt_len") or 800} for m in fixture_catalog]
        evidence_pairs = build_evidence_pairs(
            catalog, run["task"], evidence, run["weights"], run["prompt_len"]
        )
        feedback_pairs = build_feedback_pairs(
            {**run, "catalog_snapshot": catalog, "evidence": evidence, "prompt": prompt or ""},
            prompt or "",
            feedback_by_run,
        )
        groups.append({"run": run["run"], "pairs": evidence_pairs + feedback_pairs})

    if not groups:
        models = [{**m, "status": "pass", "tokens": 800, "input": 0.25, "output": 0.8} for m in fixture_catalog]
        prompt_text = prompt or "Create a workflow JSON"
        task = task_of(prompt_text)
        weights = [100, 0, 0]
        pairs = build_evidence_pairs(models, task, evidence, weights, len(prompt_text.encode("utf-8")))
        return {
            "schema": TRAINING_PAIR_SCHEMA,
            "generatedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "groups": [{"run": "bootstrap", "pairs": pairs}],
            "pairCount": len(pairs),
        }

    pairs = [p for g in groups for p in g["pairs"]]
    return {
        "schema": TRAINING_PAIR_SCHEMA,
        "generatedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "groups": groups,
        "pairCount": len(pairs),
    }


def main():
    out = Path(os.environ.get("TRAINING_SET_OUT", "training_set.json"))
    built = build_training_set(data_dir=os.environ.get("DATA_DIR", "./data"))
    out.write_text(json.dumps(built, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {built['pairCount']} pairs to {out}")


if __name__ == "__main__":
    main()