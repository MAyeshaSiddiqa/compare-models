#!/usr/bin/env python3
"""Write a bootstrap LTR artifact (same role as train_ranker.mjs)."""

import json
import sys
from pathlib import Path

from compare_models.ranker.bootstrap import synthetic_training_bundle


def main():
    out = Path(sys.argv[1] if len(sys.argv) > 1 else "data/ranker-artifact.json")
    out.parent.mkdir(parents=True, exist_ok=True)
    artifact = synthetic_training_bundle()
    out.write_text(json.dumps(artifact, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {out} ({artifact['metrics'].get('pairs', '?')} pairs)")


if __name__ == "__main__":
    main()