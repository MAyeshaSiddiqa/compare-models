#!/usr/bin/env python3
"""Train learning-to-rank artifact from DATA_DIR records or TRAINING_SET JSON."""

import json
import os
import sys
from pathlib import Path

from compare_models.build_training_set import build_training_set
from compare_models.ranker.bootstrap import synthetic_training_bundle, train_ranker_from_pairs


def main():
    out = Path(sys.argv[1] if len(sys.argv) > 1 else os.environ.get("RANKER_OUT", "data/ranker-artifact.json"))
    out.parent.mkdir(parents=True, exist_ok=True)
    pairs = []
    set_path = os.environ.get("TRAINING_SET")
    if set_path:
        data = json.loads(Path(set_path).read_text(encoding="utf-8"))
        pairs = [p for g in data.get("groups", []) for p in g.get("pairs", [])]
    else:
        built = build_training_set(data_dir=os.environ.get("DATA_DIR", "./data"))
        pairs = [p for g in built.get("groups", []) for p in g.get("pairs", [])]
    if pairs:
        artifact = train_ranker_from_pairs(pairs, metrics={"pairs": len(pairs), "source": "dataset"})
        label = str(len(pairs))
    else:
        artifact = synthetic_training_bundle()
        label = "bootstrap"
    out.write_text(json.dumps(artifact, indent=2) + "\n", encoding="utf-8")
    print(f"Saved ranker artifact {out} pairs {label}")


if __name__ == "__main__":
    main()