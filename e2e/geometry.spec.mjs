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
});
