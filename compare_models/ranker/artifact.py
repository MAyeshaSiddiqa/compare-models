from __future__ import annotations

import json
from pathlib import Path

from compare_models.ranker.features import FEATURE_NAMES

ARTIFACT_VERSION = 1


def create_artifact(*, coefficients, trained_at=None, metrics=None, label_blend=None) -> dict:
    if len(coefficients) != len(FEATURE_NAMES) + 1:
        raise ValueError("Invalid coefficient length")
    from datetime import datetime, timezone

    return {
        "version": ARTIFACT_VERSION,
        "featureNames": list(FEATURE_NAMES),
        "coefficients": coefficients,
        "trainedAt": trained_at
        or datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "labelBlend": label_blend or {"evidence": 0.55, "feedback": 0.45},
        "metrics": metrics or {},
    }


def validate_artifact(artifact) -> bool:
    if not artifact or artifact.get("version") != ARTIFACT_VERSION:
        return False
    coef = artifact.get("coefficients")
    names = artifact.get("featureNames")
    if not isinstance(coef, list) or len(coef) != len(names or []) + 1:
        return False
    return all(n == FEATURE_NAMES[i] for i, n in enumerate(names or []))


def load_ranker_artifact(path: str | None) -> dict | None:
    if not path:
        return None
    try:
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
        return raw if validate_artifact(raw) else None
    except Exception:
        return None


def dot(coefficients: list[float], vector: list[float]) -> float:
    s = coefficients[0]
    for i, x in enumerate(vector):
        s += coefficients[i + 1] * x
    return s