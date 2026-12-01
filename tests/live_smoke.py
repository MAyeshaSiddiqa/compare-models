"""Private staging only. Makes billable calls to exactly two selected models."""
import json
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    browser = p.chromium.launch(args=["--no-sandbox"])
    page = browser.new_page(http_credentials={"username":"reviewer","password":os.environ["REVIEW_PASSWORD"]})
    page.goto(os.environ["APP_URL"])
    page.get_by_text("Live inference", exact=True).wait_for()
    page.locator("#models input:enabled").first.wait_for()
    options = page.locator("#models input:enabled").all()
    assert len(options) >= 2, "Need two eligible chat models"
    for option in options[:2]:
        option.check()
    page.locator("#run").click()
    page.get_by_text("2 of 2 completed", exact=False).wait_for(timeout=80000)
    with page.expect_download() as download:
        page.locator("#export").click()
    run = json.load(open(download.value.path()))
    assert any(r.get("streaming_frame") for r in run["rows"].values()), "No visible streaming before completion"
    keys = ("queue_ms","backend_ttft_ms","first_visible_ms","completion_ms","input","output")
    rows = {k:{field:v.get(field) for field in keys} for k,v in run["rows"].items()}
    assert all(all(isinstance(v[k], (float,int)) for k in keys[:4]) for v in rows.values())
    Path("private-latency.json").write_text(json.dumps({"build":os.getenv("GITHUB_SHA"),"two_answers_ms":run["two_answers_ms"],"rows":rows},indent=2))
    browser.close()
