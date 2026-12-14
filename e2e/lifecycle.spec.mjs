import { test, expect } from "./helpers.mjs";

test.describe("lifecycle: dispose and reconnect (<wa-stage>, console)", () => {
  test("removing a stage cancels its queued frame; a fresh stage on the same manager renders the current state", async ({ demo, page }) => {
    await demo("element.html");
    const result = await page.evaluate(async () => {
      const stage = document.getElementById("stage");
      const wm = stage.wm;
      const raf = () => new Promise((resolve) => requestAnimationFrame(resolve));
      await raf();
      await raf();
      const parent = stage.parentElement;
      const before = stage.querySelectorAll("wm-view").length;
      // Queue a commit for the next frame, then tear the stage down before it runs.
      wm.create({ id: "late-1", title: "late" });
      stage.remove();
      await raf();
      await raf();
      const afterRemove = stage.querySelectorAll("wm-view").length;
      // Reconnect: the element attaches a fresh stage (fresh renderer, input, scheduler) and paints the current state.
      parent.append(stage);
      await raf();
      await raf();
      const reconnected = stage.querySelectorAll("wm-view").length;
      return { before, afterRemove, reconnected, hasLate: stage.wm.getState().windows["late-1"] !== undefined, sameWm: stage.wm === wm };
    });
    expect(result.afterRemove).toBe(0);
    expect(result.reconnected).toBe(result.hasLate ? result.before + 1 : result.before);
  });

  test("a disposed renderer is idempotent and ignores later commits; `using` ends an observation", async ({ demo, page }) => {
    await demo("element.html");
    const result = await page.evaluate(async () => {
      const stage = document.getElementById("stage");
      const wm = stage.wm;
      const raf = () => new Promise((resolve) => requestAnimationFrame(resolve));
      await raf();
      stage.renderer.dispose();
      stage.renderer.dispose();
      const emptied = stage.querySelectorAll("wm-view").length;
      wm.create({ id: "after-dispose" });
      await raf();
      await raf();
      const calls = [];
      let kept;
      {
        using sub = wm.observe(() => calls.push(1));
        kept = sub;
        wm.create({ id: "obs-1" });
      }
      wm.create({ id: "obs-2" });
      return { emptied, still: stage.querySelectorAll("wm-view").length, calls: calls.length, closed: kept.closed };
    });
    expect(result.emptied).toBe(0);
    expect(result.still).toBe(0);
    expect(result.calls).toBe(1);
    expect(result.closed).toBe(true);
  });

  test("console: observeWindow reports one window, snapshot/reset/clone behave", async ({ demo, page }) => {
    // The console is a dense three-column page built for a large screen; give its last panel room.
    await page.setViewportSize({ width: 1440, height: 1500 });
    await demo("console.html");
    await page.locator("#watch-id").selectOption("alpha");
    await page.locator("#watch").click();
    await expect(page.locator("#watch-note")).toContainText('observeWindow("alpha"): initial');
    await page.evaluate(() => window.wm.focus("beta"));
    await expect(page.locator("#watch-note")).toContainText("initial");
    await page.evaluate(() => window.wm.dispatch({ type: "window/set-title", id: "alpha", title: "Renamed" }));
    await expect(page.locator("#watch-note")).toContainText('changed (x');
    await expect(page.locator("#watch-note")).toContainText('title "Renamed"');
    await page.locator("#unwatch").click();
    await expect(page.locator("#watch-note")).toContainText("Disposed (closed true)");
    await page.evaluate(() => window.wm.dispatch({ type: "window/set-title", id: "alpha", title: "Again" }));
    await expect(page.locator("#watch-note")).toContainText("Disposed");

    await page.locator("#snapshot").click();
    expect(await page.locator("#serialized").inputValue()).toContain('"windows"');
    await page.locator("#clone").click();
    await expect(page.locator("#verdict")).toContainText("clone(): the copy has");
    await expect(page.locator("#verdict")).toHaveClass(/ok/);
    await page.locator("#reset-keep").click();
    await expect(page.locator("#verdict")).toContainText("reset(): applied");
    await page.locator("#reset-clear").click();
    await expect(page.locator("#verdict")).toContainText("canUndo false, log 0");
    await page.locator("#restore-state").click();
    await expect(page.locator("#verdict")).toContainText("restoreState(): applied");
  });
});
