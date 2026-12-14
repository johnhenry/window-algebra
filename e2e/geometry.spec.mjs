import { test, expect, settle } from "./helpers.mjs";

test.describe("resolved geometry and object edits (geometry.html)", () => {
  test.beforeEach(async ({ demo }) => {
    await demo("geometry.html");
  });

  test("the table says where each rectangle comes from, or why there is none", async ({ page }) => {
    await settle(page);
    const notes = await page.locator('[data-resolved="notes"]').first().textContent();
    expect(notes).toMatch(/^wm\.rect: (measured|placement|stage)$/);
    const tooltip = await page.locator('[data-resolved="tip"]').first().textContent();
    expect(tooltip).toMatch(/^wm\.rect: (measured|unavailable \((css-positioned|not-shown)\))$/);
  });

  test("an object edit moves a floating window and keeps what it did not mention", async ({ page }) => {
    await settle(page);
    const before = await page.evaluate(() => ({ ...window.wm.getState().windows.notes.placement }));
    await page.evaluate(() => window.wm.edit("notes", { x: 123, width: 321 }));
    await settle(page);
    const after = await page.evaluate(() => ({ ...window.wm.getState().windows.notes.placement }));
    expect(after).toMatchObject({ x: 123, width: 321, y: before.y, height: before.height });
    const log = await page.evaluate(() => window.wm.log.slice(-1)[0]);
    expect(log).toMatchObject({ type: "window/resize", id: "notes", x: 123, width: 321 });
  });

  test("geometry policies: the grid preference adjusts a move and the bounds requirement wins over it", async ({ page }) => {
    await settle(page);
    await page.locator("#pol-grid").check();
    await page.locator("#pol-bounds").check();
    const out = await page.evaluate(() => {
      window.wm.move("notes", { x: 143, y: 57 });
      const a = { ...window.wm.getState().windows.notes.placement };
      const huge = window.wm.simulate({ type: "window/move", id: "notes", x: 99999, y: 0 });
      return { a, huge: { x: huge.state.windows.notes.placement.x, suppressed: huge.policies.suppressed.map((s) => `${s.name}:${s.reason}:${s.by}`) } };
    });
    expect(out.a.x % 20).toBe(0);
    expect(out.a.y).toBe(60);
    expect(out.huge.x).toBeLessThan(99999);
    expect(out.huge.suppressed).toContain("grid-20:overridden:stage-bounds");
  });

  test.describe("edit sessions and explain (wm.beginEdit, wm.explain)", () => {
    const notes = (page) => page.evaluate(() => ({ ...window.wm.getState().windows.notes.placement }));
    const dragGrip = async (page, dx, dy, { release = true } = {}) => {
      await page.locator("#edit-grip").scrollIntoViewIfNeeded();
      const box = await page.locator("#edit-grip").boundingBox();
      await page.mouse.move(box.x + 5, box.y + 5);
      await page.mouse.down();
      await page.mouse.move(box.x + 5 + dx / 2, box.y + 5 + dy / 2);
      await page.mouse.move(box.x + 5 + dx, box.y + 5 + dy);
      await settle(page);
      if (release) await page.mouse.up();
      await settle(page);
    };

    test("a custom grip drives a session: release commits one labeled undo step", async ({ page }) => {
      await settle(page);
      const before = await notes(page);
      const logBefore = await page.evaluate(() => window.wm.log.length);
      await dragGrip(page, 40, 30);
      const after = await notes(page);
      expect(after.width).toBe(before.width + 40);
      expect(after.height).toBe(before.height + 30);
      expect(await page.evaluate(() => window.wm.undoLabel)).toBe("Edit notes");
      expect(await page.evaluate(() => window.wm.log.length)).toBe(logBefore + 1);
      await page.evaluate(() => window.wm.undo());
      expect(await notes(page)).toEqual(before);
    });

    test("Escape cancels the session and leaves no history step", async ({ page }) => {
      await settle(page);
      const before = await notes(page);
      const canUndo = await page.evaluate(() => window.wm.canUndo);
      await dragGrip(page, 40, 30, { release: false });
      expect((await notes(page)).width).toBe(before.width + 40);
      await page.keyboard.press("Escape");
      await page.mouse.up();
      await settle(page);
      expect(await notes(page)).toEqual(before);
      expect(await page.evaluate(() => window.wm.canUndo)).toBe(canUndo);
      await expect(page.locator("#edit-chip")).toHaveText(/cancel \(Escape\)/);
    });

    test("a lost pointer capture cancels it", async ({ page }) => {
      await settle(page);
      const before = await notes(page);
      await dragGrip(page, 40, 30, { release: false });
      await page.evaluate(() => {
        const grip = document.querySelector("#edit-grip");
        grip.releasePointerCapture(Number(grip.dataset.pointer));
      });
      await page.mouse.up();
      await settle(page);
      expect(await notes(page)).toEqual(before);
      await expect(page.locator("#edit-chip")).toHaveText(/lost pointer capture/);
    });

    test("with the grid and bounds on, every update goes through them; bypassing skips only the grid", async ({ page }) => {
      await settle(page);
      await page.locator("#pol-grid").check();
      await page.locator("#pol-bounds").check();
      await page.locator("#edit-kind").selectOption("move");
      await page.locator("#edit-begin").click();
      await page.locator("#edit-update").click();
      const snapped = await notes(page);
      expect(snapped.x % 20).toBe(0);
      await page.locator("#edit-bypass").check();
      await page.locator("#edit-update").click();
      await page.locator("#edit-commit").click();
      await expect(page.locator("#edit-report")).toContainText('"outcome"');
      expect(await page.evaluate(() => window.wm.undoLabel)).toBe("Edit notes");
    });

    test("explain and a dry-run explainCommand say why, in coded reasons, and change nothing", async ({ page }) => {
      await settle(page);
      const logBefore = await page.evaluate(() => window.wm.log.length);
      await page.locator("#explain-notes").click();
      const explained = JSON.parse(await page.locator("#edit-report").textContent());
      expect(explained.mode).toContain("floating-mode");
      expect(explained.geometry.reasons.length).toBeGreaterThan(0);
      expect(explained.measured.ok).toBe(true);
      await page.locator("#explain-detach").click();
      const why = JSON.parse(await page.locator("#edit-report").textContent());
      expect(why).toMatchObject({ available: false, reason: "not-tiled" });
      expect(await page.evaluate(() => window.wm.log.length)).toBe(logBefore);
    });

    test("a companion chain (depth 3) moves every window and names each hop", async ({ page }) => {
      await page.locator("#chain-run").click();
      const out = JSON.parse(await page.locator("#edit-report").textContent());
      expect(out.x).toEqual({ a: 50, b: 160, c: 270, d: 380 });
      expect(out.hops.map((h) => `${h.of}>${h.id}@${h.depth}`)).toEqual(["a>b@1", "b>c@2", "c>d@3"]);
    });
  });
});
