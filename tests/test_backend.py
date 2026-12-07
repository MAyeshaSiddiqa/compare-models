import base64
import json
import sqlite3
import uuid
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from compare_models.engine import (
    eligibility,
    fixture_catalog,
    grade,
    presets,
    recommend,
    replay_evidence,
)
from compare_models.suite import CASES as cases
from compare_models.eval_ranker import ACCEPTANCE, evaluate_ranker
from compare_models.ranker.artifact import validate_artifact
from compare_models.ranker.bootstrap import synthetic_training_bundle
from compare_models.ranker.schema import RECORD_KIND_COMPARE_RUN
from compare_models.server import AppState, create_app


@pytest.fixture
def tmp_data(tmp_path):
    return str(tmp_path)


@pytest.fixture
def make_client(tmp_data):
    opened = []

    def _factory(**kwargs):
        opts = {
            "dir_path": tmp_data,
            "show_catalog_in_fixture": False,
            "registry": list(fixture_catalog),
            "catalog_meta": {
                "source": "test",
                "modelCount": len(fixture_catalog),
                "refreshedAt": "2026-01-01T00:00:00.000Z",
                "fallback": False,
            },
        }
        opts.update(kwargs)
        client = TestClient(create_app(AppState(**opts)))
        client.__enter__()
        opened.append(client)
        return client

    yield _factory
    for client in opened:
        client.__exit__(None, None, None)


def auth_header(password: str) -> dict:
    token = base64.b64encode(f"reviewer:{password}".encode()).decode()
    return {"Authorization": f"Basic {token}"}


def post(client, path, body, password=None):
    headers = {"Content-Type": "application/json"}
    if password:
        headers.update(auth_header(password))
    return client.post(f"/api/{path}", json=body, headers=headers)


def test_eligibility_boundaries():
    m = fixture_catalog[0]
    assert eligibility(m, 15000)[0] == "pass"
    assert eligibility(m, 15001)[0] == "fail"
    assert eligibility({**m, "context": 15000}, 15000)[0] == "fail"
    assert eligibility({**m, "text": None}, 1)[0] == "unknown"


def test_workflow_grader():
    c = {"op": "all", "fields": ["urgent", "production_outage"], "action": "page"}
    assert grade(json.dumps(c), c) is True
    assert grade(json.dumps({**c, "op": "any"}), c) is False


def test_measured_recommendation():
    models = [{**m, "status": "pass"} for m in fixture_catalog]
    rows = [
        {"model": models[3]["id"], "suite": "workflow-v1", "case": c["id"], "pass": True, "ms": 100}
        for c in cases
    ]
    workflow = recommend(models, "workflow", rows, [1, 0, 0])
    assert workflow[0]["score"] == pytest.approx(0.8)
    assert workflow[0]["explanation"]["evidence_coverage"]["measured"] is True
    incident = recommend(models, "incident", rows, [1, 0, 0])
    assert all(r["score"] is None for r in incident)
    assert all(not r["explanation"]["evidence_coverage"]["measured"] for r in incident)


def test_inspect_explanation_payload(make_client):
    client = make_client()
    data = post(client, "inspect", {"prompt": presets[0]["prompt"], "weights": [100, 0, 0]}).json()
    first = data["ranking"][0]
    assert first["explanation"]
    assert first["explanation"]["constraint_pass"]["ok"] is True


def test_full_compare_stream(make_client):
    client = make_client(workers=1)
    prompt = presets[0]["prompt"]
    models = post(client, "inspect", {"prompt": prompt}).json()["models"]
    ids = [m["id"] for m in models]
    with client.stream("POST", "/api/compare", json={"prompt": prompt, "models": ids}) as r:
        assert r.status_code == 200
        text = "".join(r.iter_text())
    events = [json.loads(line) for line in text.strip().split("\n") if line]
    for mid in ids:
        ev = [e for e in events if e.get("id") == mid]
        assert ev[0]["type"] == "dispatch"
        assert len([e for e in ev if e["type"] == "delta"]) > 1
        assert ev[-1]["type"] == "result"
    assert len([e for e in events if e["type"] == "result"]) == len(ids)
    assert events[-1]["type"] == "done"
    dup = post(client, "compare", {"prompt": prompt, "models": [ids[0], ids[0]]})
    assert dup.status_code == 400


def test_request_dedup(make_client):
    client = make_client()
    body = {"id": str(uuid.uuid4()), "model": "Example", "useCase": ""}
    assert post(client, "request", body).status_code == 200
    assert post(client, "request", body).status_code == 200
    assert post(client, "request", {**body, "model": "Other"}).status_code == 409


def test_config_metadata(make_client):
    client = make_client(
        registry=fixture_catalog[:3],
        catalog_meta={"source": "test", "modelCount": 3, "refreshedAt": "2026-01-01T00:00:00.000Z", "fallback": False},
    )
    cfg = client.get("/api/config").json()
    assert cfg["catalog"]["source"] == "test"
    assert cfg["limits"]["maxConcurrentRuns"] == 3


def test_start_event_metadata(make_client):
    client = make_client(workers=1)
    prompt = presets[0]["prompt"]
    models = post(client, "inspect", {"prompt": prompt}).json()["models"]
    ids = [m["id"] for m in models[:2]]
    with client.stream("POST", "/api/compare", json={"prompt": prompt, "models": ids}) as r:
        text = "".join(r.iter_text())
    start = next(e for e in (json.loads(l) for l in text.split("\n") if l) if e["type"] == "start")
    assert len(start["trace"]) == 36
    assert start["capacity"]["maxConcurrentRuns"] == 3


def test_live_auth_required(tmp_data):
    with pytest.raises(ValueError, match="REVIEW_PASSWORD"):
        AppState(key="x", password="")


def test_presets_three_way(make_client):
    client = make_client()
    for preset in presets:
        inspect = post(client, "inspect", {"prompt": preset["prompt"]}).json()
        top = inspect["ranking"][:3]
        assert len(top) == 3
        assert (top[0]["score"] is None) == (preset["task"] != "workflow")
        with client.stream(
            "POST",
            "/api/compare",
            json={"prompt": preset["prompt"], "models": [r["id"] for r in top]},
        ) as run:
            text = "".join(run.iter_text())
        ev = [json.loads(l) for l in text.strip().split("\n")]
        assert len([e for e in ev if e["type"] == "result"]) == 3
        if preset["task"] == "guide":
            assert ev[[i for i, e in enumerate(ev) if e["type"] == "result"][0]]["result"].get("rubric")


def test_ltr_hybrid(tmp_data):
    artifact = synthetic_training_bundle()
    assert validate_artifact(artifact)
    models = [{**m, "status": "pass", "tokens": 800, "input": 0.25, "output": 0.8} for m in fixture_catalog]
    evidence = [
        {
            "model": m["id"],
            "suite": "workflow-v1",
            "case": c["id"],
            "pass": True,
            "ms": 100 + i,
        }
        for m in models
        for i, c in enumerate(cases)
    ]
    hybrid = recommend(
        models, "workflow", evidence, [100, 0, 0], {"rankerMode": "hybrid", "ranker": artifact, "promptLen": 400}
    )
    assert hybrid[0]["explanation"]["ranking_method"] == "hybrid"


def test_eval_ranker_acceptance():
    artifact = synthetic_training_bundle()
    models = [{**m, "status": "pass", "tokens": 800, "input": 0.25, "output": 0.8} for m in fixture_catalog]
    report = evaluate_ranker(artifact=artifact, models=models, evidence=replay_evidence(), held_out_tasks=["incident"])
    assert report["acceptance"]["pass"]
    assert ACCEPTANCE["costPriorityNoRegression"]


def test_compare_run_persisted(make_client, tmp_data):
    client = make_client()
    prompt = presets[0]["prompt"]
    payload = post(client, "inspect", {"prompt": prompt, "weights": [100, 0, 0]}).json()
    ids = [m["id"] for m in payload["models"] if m["status"] == "pass"][:2]
    ranking_ids = [r["id"] for r in payload["ranking"]]
    with client.stream(
        "POST",
        "/api/compare",
        json={
            "prompt": prompt,
            "models": ids,
            "weights": [100, 0, 0],
            "guided": True,
            "ranking_ids": ranking_ids,
        },
    ) as r:
        text = "".join(r.iter_text())
    run_id = next(json.loads(l)["run"] for l in text.split("\n") if l and json.loads(l)["type"] == "start")
    db = sqlite3.connect(Path(tmp_data) / "records.sqlite")
    row = db.execute("SELECT kind, payload FROM comparison_records WHERE id=?", (run_id,)).fetchone()
    assert row[0] == RECORD_KIND_COMPARE_RUN
    saved = json.loads(row[1])
    assert saved["schema"] == "compare-run-v1"
    assert saved["weights"] == [100, 0, 0]
    db.close()