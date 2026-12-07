import json
import os
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"), args=["--no-sandbox"])
    page = browser.new_page()
    problems = []
    page.on("pageerror", lambda error: problems.append(str(error)))
    page.goto(os.getenv("APP_URL","http://127.0.0.1:8080"))
    page.get_by_text("Synthetic replay", exact=True).wait_for()
    page.locator("#models input").first.wait_for()
    for box in page.locator("#models input").all():
        box.check()
    page.locator("#run").click()
    page.get_by_text("Workflow check failed", exact=False).first.wait_for()
    page.locator("#winner option[value=tie]").wait_for(state="attached")
    assert page.locator("#cards article").count() == 5
    page.locator("#winner").select_option("tie")
    page.locator("#feedback").click()
    page.get_by_text("Feedback saved", exact=False).wait_for()
    with page.expect_download() as download:
        page.locator("#export").click()
    run = json.load(open(download.value.path()))
    assert run["two_answers_ms"] and all(r["first_visible_ms"] for r in run["rows"].values())
    for index in (0, 1, 2):
        page.locator("#preset").select_option(index=index)
        page.locator("#guide").click()
        page.locator("#selectionState").filter(has_text="Suggest models is active").wait_for()
        page.get_by_text("3 suggested", exact=False).wait_for()
        assert page.locator("#models input:checked").count() == 3
        page.locator("#run").click()
        page.get_by_text("3 of 3 completed", exact=False).wait_for()
    page.locator("#search").fill("Unavailable example")
    page.locator("#request").click()
    page.get_by_text("Request received.", exact=True).wait_for()
    page.set_viewport_size({"width":390, "height":844})
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    assert not problems, problems
    browser.close()
    print("Browser smoke passed: picker, guided presets, full catalog, feedback, export, request, mobile.")
