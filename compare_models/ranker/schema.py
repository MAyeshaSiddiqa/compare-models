from __future__ import annotations

COMPARE_RUN_SCHEMA = "compare-run-v1"
TRAINING_PAIR_SCHEMA = "ltr-pair-v1"
RECORD_KIND_COMPARE_RUN = "/api/compare-run"


def prompt_family(prompt: str) -> str:
    for key in ("workflow", "guide", "incident"):
        if __import__("re").search(key, prompt, __import__("re").I):
            return key
    return "general"


def validate_compare_run(payload: dict | None) -> bool:
    if not payload or payload.get("schema") != COMPARE_RUN_SCHEMA:
        return False
    if not isinstance(payload.get("run"), str) or not isinstance(payload.get("trace"), str):
        return False
    if not isinstance(payload.get("models"), list) or len(payload["models"]) < 2:
        return False
    if not isinstance(payload.get("weights"), list) or len(payload["weights"]) != 3:
        return False
    return isinstance(payload.get("task"), str) and isinstance(payload.get("prompt_len"), int)


def build_compare_run(**kwargs) -> dict:
    return {
        "schema": COMPARE_RUN_SCHEMA,
        "run": kwargs["run"],
        "trace": kwargs["trace"],
        "at": kwargs.get("at") or __import__("datetime").datetime.now(
            __import__("datetime").timezone.utc
        ).isoformat().replace("+00:00", "Z"),
        "mode": kwargs["mode"],
        "task": kwargs["task"],
        "prompt_len": kwargs["prompt_len"],
        "weights": [float(w) for w in kwargs["weights"]],
        "guided": bool(kwargs.get("guided")),
        "models": list(kwargs["models"]),
        "ranking_ids": list(kwargs["ranking_ids"]) if kwargs.get("ranking_ids") else None,
        "outcomes": kwargs["outcomes"],
    }


def validate_feedback_payload(raw) -> bool:
    try:
        p = __import__("json").loads(raw) if isinstance(raw, str) else raw
        return bool(
            p
            and isinstance(p.get("run"), str)
            and isinstance(p.get("choice"), str)
            and isinstance(p.get("ratings"), list)
        )
    except Exception:
        return False