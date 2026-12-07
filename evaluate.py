#!/usr/bin/env python3
"""Run billable workflow evidence cases against live models (requires DO_INFERENCE_KEY)."""

from __future__ import annotations

import asyncio
import json
import os
import sys
import time
from pathlib import Path

import httpx

from compare_models.engine import ENDPOINT, SETTINGS, generate, grade, profiles
from compare_models.suite import CASES, case_prompt


async def run_evidence(model_ids: list[str]) -> int:
    key = os.environ.get("DO_INFERENCE_KEY")
    if not key or len(model_ids) < 2:
        raise SystemExit("Set DO_INFERENCE_KEY and pass two or more catalog IDs.")

    registry_path = os.environ.get("MODEL_PROFILES")
    registry = (
        json.loads(Path(registry_path).read_text(encoding="utf-8"))
        if registry_path
        else [dict(p) for p in profiles]
    )
    async with httpx.AsyncClient(timeout=30.0) as client:
        r = await client.get(f"{ENDPOINT}/models", headers={"Authorization": f"Bearer {key}"})
        if r.status_code != 200:
            raise SystemExit("Catalog lookup failed")
        data = r.json().get("data") or []
        for mid in model_ids:
            if not any(m.get("id") == mid for m in data):
                raise SystemExit(f"Unverified model {mid}")
            if not any(m.get("id") == mid and m.get("text") for m in registry):
                raise SystemExit(f"Unverified model {mid}")

        rows = []
        for mid in model_ids:
            model = next(m for m in registry if m["id"] == mid)
            for case in CASES:
                start = time.perf_counter()
                row = {
                    "suite": "workflow-v1",
                    "case": case["id"],
                    "model": mid,
                    "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                    "max_tokens": SETTINGS["max_tokens"],
                }
                try:
                    result = await generate(
                        model=model,
                        prompt=case_prompt(case),
                        key=key,
                        fetcher=client,
                        on_text=lambda _t: None,
                    )
                    row.update(
                        {
                            "pass": grade(result["answer"], case),
                            "finish": result["finish"],
                            "returned": result["returned"],
                            "input": result["input"],
                            "output": result["output"],
                        }
                    )
                except Exception as e:
                    row.update({"pass": False, "error": str(e)})
                row["ms"] = (time.perf_counter() - start) * 1000
                rows.append(row)

    out = Path(os.environ.get("EVIDENCE_FILE", "evidence.json"))
    tmp = out.with_suffix(out.suffix + f".{os.getpid()}")
    tmp.write_text(json.dumps(rows, indent=2) + "\n", encoding="utf-8")
    tmp.replace(out)
    print(f"Saved {len(rows)} observations to {out}")
    return 0


def main():
    ids = list(dict.fromkeys(sys.argv[1:]))
    raise SystemExit(asyncio.run(run_evidence(ids)))


if __name__ == "__main__":
    main()