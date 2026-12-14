import { test, expect, settle } from "./helpers.mjs";

/**
 * overlay.html: the annotation layer. Real pointer and focus behaviour in every engine: marks are aligned through a
 * transformed stage, rtl and resizing; they never take clicks or focus; only the handle is interactive; and they clear
 * with a gesture, with their window and with the layer.
 */
const mark = (page, id) => page.locator(`[data-wm-annotation][data-id="${id}"]`);
// Toolbar buttons are clicked without moving focus, so a test can tell whether a mark took it.
const click = (page, id) => page.evaluate((target) => document.getElementById(target).click(), id);
const near = (box, other, digits = 0) => {
  for (const key of ["x", "y", "width", "height"]) expect(box[key]).toBeCloseTo(other[key], digits);
};
const on = async (page, ...ids) => {
  for (const id of ids) await click(page, id);
  await settle(page);
};

test.describe("overlay annotations (overlay.html)", () => {
  test.beforeEach(async ({ demo, page }) => {
    await demo("overlay.html");
    await page.setViewportSize({ width: 1400, height: 1000 });
    await settle(page);
  });

  test("the layer is one pointer-transparent child of the stage root; decoration is hidden from assistive technology", async ({ page }) => {
    await on(page, "preview", "invalid", "guides");
    await expect(page.locator("#world > [data-wm-overlay-layer]")).toHaveCount(1);
    expect(await page.locator("[data-wm-overlay-layer]").evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");
    for (const id of ["preview", "invalid", "guide-left", "guide-top"]) {
      await expect(mark(page, id)).toHaveAttribute("aria-hidden", "true");
      expect(await mark(page, id).evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");
      expect(await mark(page, id).getAttribute("tabindex")).toBeNull();
    }
  });

  for (const zoom of [0.5, 1.5]) {
    test(`a mark that names a window sits exactly on it at zoom ${zoom}`, async ({ page }) => {
      await page.locator("#zoom").fill(String(zoom));
      await on(page, "group");
      await settle(page);
      const outline = await mark(page, "group").boundingBox();
      const boxes = await Promise.all(["a", "b", "c"].map((id) => page.locator(`wm-view[data-view="${id}"]`).boundingBox()));
      const left = Math.min(...boxes.map((b) => b.x));
      const top = Math.min(...boxes.map((b) => b.y));
      const right = Math.max(...boxes.map((b) => b.x + b.width));
      const bottom = Math.max(...boxes.map((b) => b.y + b.height));
      near(outline, { x: left, y: top, width: right - left, height: bottom - top }, 0);
    });
  }

  test("a click goes through a mark to the window beneath it; focus and stacking are untouched", async ({ page }) => {
    await page.locator("#btn-a").focus();
    await page.evaluate(() => window.wm.focus("a"));
    await settle(page);
    const before = await page.evaluate(() => ({ focus: window.wm.getState().focus.window, active: document.activeElement.id, stack: window.wm.getState().stack }));
    await on(page, "group", "preview");
    const group = await mark(page, "group").boundingBox();
    // Over window a: the topmost element at that point is the window's own, not the mark.
    const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("wm-view")?.dataset.view ?? document.elementFromPoint(x, y)?.outerHTML.slice(0, 60), [group.x + 60, group.y + 60]);
    expect(hit).toBe("a");
    const after = await page.evaluate(() => ({ focus: window.wm.getState().focus.window, active: document.activeElement.id, stack: window.wm.getState().stack }));
    expect(after).toEqual(before);
    await page.locator("#btn-c").click();
    expect(await page.evaluate(() => window.wm.getState().focus.window)).toBe("c");
  });

  test("under rtl a logical mark mirrors to the inline-start (right) edge and a physical one does not", async ({ page }) => {
    await on(page, "logical");
    const ltr = await mark(page, "logical").boundingBox();
    const world = await page.locator("#world").boundingBox();
    expect(ltr.x - world.x).toBeCloseTo(12, 0);
    await on(page, "rtl");
    await settle(page);
    const rtl = await mark(page, "logical").boundingBox();
    const world2 = await page.locator("#world").boundingBox();
    expect(world2.x + world2.width - (rtl.x + rtl.width)).toBeCloseTo(12, 0);
  });

  test("marks follow a window that moves, and a stage that resizes", async ({ page }) => {
    await on(page, "guides", "group");
    await page.evaluate(() => window.wm.move("a", { x: 100, y: 60 }));
    await settle(page);
    await settle(page);
    const guide = await mark(page, "guide-left").boundingBox();
    const a = await page.locator('wm-view[data-view="a"]').boundingBox();
    expect(guide.x).toBeCloseTo(a.x, 0);
    const heightBefore = (await mark(page, "guide-left").boundingBox()).height;
    await on(page, "narrow");
    await expect.poll(async () => (await page.locator("#world").boundingBox()).width).toBeLessThan(700);
    await settle(page);
    const heightAfter = (await mark(page, "guide-left").boundingBox()).height;
    expect(heightAfter).toBeCloseTo(heightBefore, 0);
    const list = await page.locator("#list").textContent();
    expect(list).toMatch(/guide-left guide/);
  });

  test("a viewport-space mark lands on the page element it names", async ({ page }) => {
    await on(page, "viewport-mark");
    const outline = await mark(page, "viewport-mark").boundingBox();
    const button = await page.locator("#viewport-mark").boundingBox();
    near(outline, { x: button.x - 4, y: button.y - 4, width: button.width + 8, height: button.height + 8 }, 0);
  });

  test("a viewport-space mark stays on its page element when the stage is zoomed, and when the viewport pans", async ({ page }) => {
    await on(page, "viewport-mark");
    const button = async () => page.locator("#viewport-mark").boundingBox();
    const aligned = async () => {
      const outline = await mark(page, "viewport-mark").boundingBox();
      const target = await button();
      near(outline, { x: target.x - 4, y: target.y - 4, width: target.width + 8, height: target.height + 8 }, 0);
    };
    await page.locator("#zoom").fill("0.5");
    await settle(page);
    await aligned();
    // Pan: the stage is wider than the viewport once narrowed, so scrolling it moves the world under the page.
    await page.evaluate(() => {
      const viewport = document.getElementById("viewport");
      viewport.style.width = "500px";
      viewport.scrollLeft = 60;
      viewport.scrollTop = 20;
    });
    await settle(page);
    await aligned();
  });

  test("the renderer hook draws a custom kind", async ({ page }) => {
    await on(page, "badge");
    await expect(mark(page, "badge").locator(".badge")).toHaveText("beta");
  });

  test("the handle is the only interactive mark: focusable and labelled, Enter and drag move the guide", async ({ page }) => {
    await on(page, "handle");
    const handle = mark(page, "handle");
    await expect(handle).toHaveAttribute("role", "button");
    await expect(handle).toHaveAttribute("aria-label", "Move the vertical guide");
    expect(await handle.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("auto");
    expect(await mark(page, "handle-line").getAttribute("tabindex")).toBeNull();
    await handle.focus();
    await expect(handle).toBeFocused();
    const x0 = (await mark(page, "handle-line").boundingBox()).x;
    await page.keyboard.press("Enter");
    await settle(page);
    const x1 = (await mark(page, "handle-line").boundingBox()).x;
    expect(x1 - x0).toBeCloseTo(40, 0);
    const box = await handle.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 - 100, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
    await settle(page);
    const x2 = (await mark(page, "handle-line").boundingBox()).x;
    expect(x1 - x2).toBeCloseTo(100, 0);
  });

  test("a gesture's marks clear on cancel and on commit; the others stay", async ({ page }) => {
    await on(page, "preview", "begin");
    await expect(mark(page, "gesture-preview")).toHaveCount(1);
    await on(page, "cancel");
    await expect(mark(page, "gesture-preview")).toHaveCount(0);
    await expect(mark(page, "gesture-invalid")).toHaveCount(0);
    await expect(mark(page, "preview")).toHaveCount(1);
    await on(page, "begin", "commit");
    await expect(page.locator('[data-wm-annotation][data-id^="gesture"]')).toHaveCount(0);
    await expect(mark(page, "preview")).toHaveCount(1);
  });

  test("closing a window removes the marks that name it, and nothing else", async ({ page }) => {
    await on(page, "guides", "group", "distance", "preview", "badge");
    await click(page, "close-b");
    await settle(page);
    await expect(mark(page, "guide-top")).toHaveCount(0);
    await expect(mark(page, "distance")).toHaveCount(0);
    await expect(mark(page, "group")).toHaveCount(0);
    await expect(mark(page, "badge")).toHaveCount(0);
    await expect(mark(page, "guide-left")).toHaveCount(1);
    await expect(mark(page, "preview")).toHaveCount(1);
  });

  test("clear() and dispose() leave no layer behind and the windows keep working", async ({ page }) => {
    await on(page, "preview", "invalid");
    await click(page, "clear");
    await expect(page.locator("[data-wm-annotation]")).toHaveCount(0);
    await on(page, "preview", "dispose");
    await expect(page.locator("[data-wm-overlay-layer]")).toHaveCount(0);
    await page.locator("#btn-c").click();
    expect(await page.evaluate(() => window.wm.getState().focus.window)).toBe("c");
    expect(await page.evaluate(() => window.overlay.closed)).toBe(true);
  });
});
