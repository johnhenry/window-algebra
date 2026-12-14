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
});
