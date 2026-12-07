#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
export MODEL_CATALOG_SOURCE=static
export RANKER_MODE=hybrid
export RANKER_ARTIFACT="${RANKER_ARTIFACT:-$ROOT/data/ranker-artifact.json}"

if [[ ! -f "$RANKER_ARTIFACT" ]]; then
  python3 train_ranker.py "$RANKER_ARTIFACT"
fi

python3 -m pytest tests/test_backend.py -q
python3 eval_ranker.py
python3 -m uvicorn compare_models.server:app --host 127.0.0.1 --port 8080 &
PID=$!
trap 'kill $PID 2>/dev/null || true' EXIT
for i in $(seq 1 30); do
  if curl -sf http://127.0.0.1:8080/healthz >/dev/null; then break; fi
  sleep 0.5
done
curl -sf http://127.0.0.1:8080/healthz >/dev/null
python3 tests/browser_smoke.py
echo "Python backend E2E passed."