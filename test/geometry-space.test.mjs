import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  createState,
  createWindowManager,
  replay,
  placementOf,
  resolvePlacement,
  windowGeometry,
  physicalEdge,
  logicalEdge,
  physicalEdges,
  logicalEdges,
  toLogicalRect,
  toPhysicalRect,
  createCoordinateSpaces,
  GEOMETRY_UNAVAILABLE_REASONS,
  COORDINATE_SPACES,
  STAGE_SPACE,
} from "../src/index.mjs";

const STAGE = { width: 1000, height: 600 };
const make = (extra = [], config = {}) =>
  replay(createState({ config }), [
    { type: "window/create", id: "t", title: "tiled" },
    { type: "window/create", id: "f", mode: "floating", placement: { x: 40, y: 50, width: 300, height: 200 } },
    ...extra,
  ]);

describe("placement versus resolved rectangle (#21)", () => {
  test("placementOf is the request, typed as written, and undefined for an unknown id", () => {
    const state = make([{ type: "window/move", id: "f", x: "center" }]);
    assert.deepEqual(placementOf(state, "f"), { x: "center", y: 50, width: 300, height: 200 });
    assert.equal(placementOf(state, "nope"), undefined);
  });

  test("numeric placements resolve with no stage under ltr", () => {
    assert.deepEqual(resolvePlacement({ x: 40, y: 50, width: 300, height: 200 }), {
      ok: true,
      rect: { x: 40, y: 50, width: 300, height: 200 },
      source: "placement",
      space: STAGE_SPACE,
    });
  });

  test("centering resolves against the stage (no stage: no-stage); percentages are of the window's own size", () => {
    const p = { x: "center", y: 25, width: 300, height: 200 };
    assert.deepEqual(resolvePlacement(p, undefined), { ok: false, reason: "no-stage", category: "missing" });
    assert.deepEqual(resolvePlacement(p, STAGE).rect, { x: 350, y: 25, width: 300, height: 200 });
    // CSS `translate: 50% 10%` moves by half the element's own width and a tenth of its own height.
    const pct = { x: "50%", y: "10%", width: 200, height: 100 };
    assert.deepEqual(resolvePlacement(pct).rect, { x: 100, y: 10, width: 200, height: 100 });
    assert.deepEqual(resolvePlacement(pct, STAGE).rect, { x: 100, y: 10, width: 200, height: 100 });
    assert.deepEqual(resolvePlacement({ x: "12px", y: "-4px", width: 1, height: 1 }).rect, { x: 12, y: -4, width: 1, height: 1 });
  });

  test("a CSS length only the browser can resolve is reported as css-placement, never guessed", () => {
    for (const x of ["calc(100% - 20px)", "10vw", "2em", "auto", "50 %"]) {
      assert.deepEqual(resolvePlacement({ x, y: 0, width: 10, height: 10 }, STAGE), { ok: false, reason: "css-placement", category: "missing" }, x);
    }
    assert.deepEqual(resolvePlacement({ x: 0, y: 0, width: Number.NaN, height: 10 }, STAGE), { ok: false, reason: "css-placement", category: "missing" });
  });

  test("x is measured from the inline-start edge: rtl mirrors it against the stage width", () => {
    const placement = { x: 40, y: 50, width: 300, height: 200 };
    assert.deepEqual(resolvePlacement(placement, STAGE, { direction: "rtl" }).rect, { x: 1000 - 40 - 300, y: 50, width: 300, height: 200 });
    assert.deepEqual(resolvePlacement(placement, undefined, { direction: "rtl" }), { ok: false, reason: "no-stage", category: "missing" });
    assert.deepEqual(resolvePlacement({ ...placement, x: "center" }, STAGE, { direction: "rtl" }).rect.x, 350);
  });

  test("windowGeometry prefers a measurement, then the placement; tiled windows need a measurement", () => {
    const state = make();
    const measured = { t: { x: 0, y: 0, width: 500, height: 600 }, f: { x: 41, y: 52, width: 299, height: 199 } };
    assert.deepEqual(windowGeometry(state, "f", { measured, stage: STAGE }), { ok: true, rect: measured.f, source: "measured", space: STAGE_SPACE });
    assert.deepEqual(windowGeometry(state, "f", { stage: STAGE }).rect, { x: 40, y: 50, width: 300, height: 200 });
    assert.equal(windowGeometry(state, "f").source, "placement");
    assert.deepEqual(windowGeometry(state, "t", { stage: STAGE }), { ok: false, reason: "tiled", category: "missing" });
    assert.deepEqual(windowGeometry(state, "t", { measured }), { ok: true, rect: measured.t, source: "measured", space: STAGE_SPACE });
  });

  test("unavailable geometry is explicit: unknown, not shown, css-positioned, no-stage", () => {
    const state = make([
      { type: "window/create", id: "min", mode: "floating" },
      { type: "window/minimize", id: "min" },
      { type: "window/create", id: "dlg", role: "dialog" },
      { type: "window/create", id: "max", mode: "floating" },
      { type: "window/maximize", id: "max" },
      { type: "workspace/create", id: "two" },
      { type: "window/create", id: "elsewhere", mode: "floating", workspace: "two", focus: false },
      { type: "window/create", id: "cssy", mode: "floating", placement: { x: "calc(1px + 2px)" } },
    ]);
    assert.deepEqual(windowGeometry(state, "nope"), { ok: false, reason: "unknown-window", category: "missing" });
    assert.deepEqual(windowGeometry(state, "min", { stage: STAGE }), { ok: false, reason: "not-shown", category: "missing" });
    assert.deepEqual(windowGeometry(state, "elsewhere", { stage: STAGE }), { ok: false, reason: "not-shown", category: "missing" });
    assert.deepEqual(windowGeometry(state, "dlg", { stage: STAGE }), { ok: false, reason: "css-positioned", category: "missing" });
    assert.deepEqual(windowGeometry(state, "max"), { ok: false, reason: "no-stage", category: "missing" });
    assert.deepEqual(windowGeometry(state, "max", { stage: STAGE }), { ok: true, rect: { x: 0, y: 0, width: 1000, height: 600 }, source: "stage", space: STAGE_SPACE });
    assert.deepEqual(windowGeometry(state, "cssy", { stage: STAGE }), { ok: false, reason: "css-placement", category: "missing" });
    for (const reason of ["unknown-window", "not-shown", "css-positioned", "no-stage", "css-placement", "tiled"]) assert.ok(GEOMETRY_UNAVAILABLE_REASONS.includes(reason));
  });

  test("a window hidden in the scratchpad is not shown", () => {
    const state = make([{ type: "window/to-scratchpad", id: "f" }]);
    assert.deepEqual(windowGeometry(state, "f", { stage: STAGE }), { ok: false, reason: "not-shown", category: "missing" });
  });

  test("the rtl direction in the state is honoured by windowGeometry", () => {
    const state = make([], { direction: "rtl" });
    assert.equal(windowGeometry(state, "f", { stage: STAGE }).rect.x, 1000 - 40 - 300);
  });

  test("it is pure: state is untouched and no DOM is needed", () => {
    const state = make();
    const before = structuredClone(state);
    assert.equal(typeof globalThis.document, "undefined");
    windowGeometry(state, "f", { stage: STAGE });
    windowGeometry(state, "t");
    assert.deepEqual(state, before);
  });

  test("wm.placement and wm.rect read the manager's measurement and accept ids or refs", () => {
    const measure = () => ({ f: { x: 1, y: 2, width: 3, height: 4 } });
    const wm = createWindowManager({ state: make(), renderer: { commit() {}, measure } });
    assert.deepEqual(wm.placement("f"), { x: 40, y: 50, width: 300, height: 200 });
    assert.deepEqual(wm.placement(wm.ref("f")), wm.placement("f"));
    assert.deepEqual(wm.rect("f"), { ok: true, rect: { x: 1, y: 2, width: 3, height: 4 }, source: "measured", space: STAGE_SPACE });
    assert.deepEqual(wm.rect("t", { stage: STAGE }), { ok: false, reason: "tiled", category: "missing" });
    const headless = createWindowManager({ state: make() });
    assert.deepEqual(headless.rect("f").source, "placement");
    // Several outputs: each renderer measures its own stage; `output` picks which measurement to read.
    const two = createWindowManager({
      state: make(),
      renderers: { primary: { commit() {}, measure: () => ({ f: { x: 5, y: 5, width: 5, height: 5 } }) }, side: { commit() {}, measure: () => ({ f: { x: 9, y: 9, width: 9, height: 9 } }) } },
    });
    assert.deepEqual(two.rect("f", { output: "side" }).rect, { x: 9, y: 9, width: 9, height: 9 });
    assert.equal(two.rect("f", { output: "primary" }).rect.x, 5);
    assert.equal(two.rect("f", { output: "nowhere" }).source, "placement");
    assert.equal(headless.placement("nope"), undefined);
    assert.deepEqual(headless.rect("nope"), { ok: false, reason: "unknown-window", category: "missing" });
  });
});

describe("physical and logical edges (#21)", () => {
  test("logical edges name the physical side differently under rtl", () => {
    assert.equal(physicalEdge("inline-start", "ltr"), "left");
    assert.equal(physicalEdge("inline-start", "rtl"), "right");
    assert.equal(physicalEdge("inline-end", "rtl"), "left");
    assert.equal(physicalEdge("block-start", "rtl"), "top");
    assert.equal(logicalEdge("left", "rtl"), "inline-end");
    assert.equal(logicalEdge("right", "ltr"), "inline-end");
    assert.equal(logicalEdge("bottom", "rtl"), "block-end");
    for (const edge of ["inline-start", "inline-end", "block-start", "block-end"]) {
      for (const dir of ["ltr", "rtl"]) assert.equal(logicalEdge(physicalEdge(edge, dir), dir), edge);
    }
  });

  test("physicalEdges are coordinates; logicalEdges are insets from the stage's same-named edges", () => {
    const rect = { x: 100, y: 20, width: 300, height: 200 };
    assert.deepEqual(physicalEdges(rect), { left: 100, right: 400, top: 20, bottom: 220 });
    assert.deepEqual(logicalEdges(rect, STAGE, "ltr"), { inlineStart: 100, inlineEnd: 600, blockStart: 20, blockEnd: 380 });
    assert.deepEqual(logicalEdges(rect, STAGE, "rtl"), { inlineStart: 600, inlineEnd: 100, blockStart: 20, blockEnd: 380 });
  });

  test("a rtl placement's x equals the measured rect's logical inline-start inset (round trip with the DOM's rect)", () => {
    const placement = { x: 40, y: 50, width: 300, height: 200 };
    const physical = resolvePlacement(placement, STAGE, { direction: "rtl" }).rect;
    assert.equal(logicalEdges(physical, STAGE, "rtl").inlineStart, placement.x);
    assert.deepEqual(toLogicalRect(physical, STAGE, "rtl"), placement);
    assert.deepEqual(toPhysicalRect(toLogicalRect(physical, STAGE, "rtl"), STAGE, "rtl"), physical);
    assert.deepEqual(toLogicalRect(physical, STAGE, "ltr"), physical);
  });
});

describe("coordinate spaces: stage, output, viewport, desktop (#21)", () => {
  test("an untransformed stage at the viewport origin is the identity", () => {
    const spaces = createCoordinateSpaces();
    assert.deepEqual(spaces.convert({ x: 5, y: 6 }, "viewport", "stage"), { x: 5, y: 6 });
    assert.deepEqual(spaces.convert({ x: 5, y: 6 }, "stage", "desktop"), { x: 5, y: 6 });
  });

  test("a translated, zoomed stage: viewport = offset + scale * stage; sizes scale only across the viewport", () => {
    const spaces = createCoordinateSpaces({ outputs: { primary: { viewport: { x: 100, y: 50, scale: 2 } } } });
    assert.deepEqual(spaces.convert({ x: 10, y: 20 }, "stage", "viewport"), { x: 120, y: 90 });
    assert.deepEqual(spaces.convert({ x: 120, y: 90 }, "viewport", "stage"), { x: 10, y: 20 });
    assert.deepEqual(spaces.convertRect({ x: 10, y: 20, width: 30, height: 40 }, "stage", "viewport"), { x: 120, y: 90, width: 60, height: 80 });
    assert.deepEqual(spaces.convertRect({ x: 120, y: 90, width: 60, height: 80 }, "viewport", "output"), { x: 10, y: 20, width: 30, height: 40 });
    assert.deepEqual(spaces.convertRect({ x: 1, y: 2, width: 3, height: 4 }, "stage", "desktop"), { x: 1, y: 2, width: 3, height: 4 });
  });

  test("a coordinates hook (the renderer's toStage) describes the same transform", () => {
    const hook = { toStage: (cx, cy) => ({ x: (cx - 100) / 2, y: (cy - 50) / 2 }), scale: () => 2 };
    const viaHook = createCoordinateSpaces({ outputs: { primary: { viewport: hook } } });
    const direct = createCoordinateSpaces({ outputs: { primary: { viewport: { x: 100, y: 50, scale: 2 } } } });
    for (const p of [{ x: 0, y: 0 }, { x: 7, y: 9 }]) assert.deepEqual(viaHook.convert(p, "stage", "viewport"), direct.convert(p, "stage", "viewport"));
    const noScale = createCoordinateSpaces({ outputs: { primary: { viewport: { toStage: hook.toStage } } } });
    assert.deepEqual(noScale.convert({ x: 7, y: 9 }, "stage", "viewport"), direct.convert({ x: 7, y: 9 }, "stage", "viewport"));
  });

  test("several outputs: each has its own desktop origin and viewport; the output must be named when ambiguous", () => {
    const spaces = createCoordinateSpaces({
      outputs: { left: { desktop: { x: 0, y: 0 } }, right: { desktop: { x: 1920, y: 0 }, viewport: { x: 10, y: 0, scale: 0.5 } } },
    });
    assert.deepEqual(spaces.convert({ x: 100, y: 10 }, "stage", "desktop", { output: "right" }), { x: 2020, y: 10 });
    assert.deepEqual(spaces.convert({ x: 2020, y: 10 }, "desktop", "output", { output: "right" }), { x: 100, y: 10 });
    assert.deepEqual(spaces.convert({ x: 100, y: 10 }, "stage", "viewport", { output: "right" }), { x: 60, y: 5 });
    assert.throws(() => spaces.convert({ x: 0, y: 0 }, "stage", "desktop"), TypeError);
    assert.throws(() => spaces.convert({ x: 0, y: 0 }, "stage", "desktop", { output: "nope" }), TypeError);
    const withDefault = createCoordinateSpaces({ outputs: { a: { desktop: { x: 5, y: 5 } }, b: {} }, output: "a" });
    assert.deepEqual(withDefault.convert({ x: 0, y: 0 }, "stage", "desktop"), { x: 5, y: 5 });
  });

  test("bad inputs throw TypeError", () => {
    assert.throws(() => createCoordinateSpaces().convert({ x: 0, y: 0 }, "screen", "stage"), TypeError);
    assert.throws(() => createCoordinateSpaces({ outputs: { a: { viewport: { scale: 0 } } } }).convert({ x: 0, y: 0 }, "stage", "viewport"), TypeError);
    assert.deepEqual([...COORDINATE_SPACES], ["stage", "output", "viewport", "desktop"]);
  });

  test("a rtl stage in a transformed viewport: placement -> physical stage rect -> viewport rect", () => {
    const placement = { x: 40, y: 50, width: 300, height: 200 };
    const spaces = createCoordinateSpaces({ outputs: { primary: { viewport: { x: 0, y: 0, scale: 0.5 } } } });
    const physical = resolvePlacement(placement, STAGE, { direction: "rtl" }).rect;
    assert.deepEqual(spaces.convertRect(physical, "stage", "viewport"), { x: 330, y: 25, width: 150, height: 100 });
  });
});

describe("review fixes for resolved geometry (#21)", () => {
  const measured = { f: { x: 1, y: 2, width: 3, height: 4 } };

  test("wm.rect: a measurement is stale while a commit is pending (deferred scheduler), so the placement answers and says so", () => {
    const queue = [];
    const wm = createWindowManager({ state: make(), schedule: (task) => queue.push(task), renderer: { commit() {}, measure: () => measured } });
    assert.equal(wm.rect("f").source, "measured", "nothing pending: the measurement is current");
    wm.move("f", { x: 200 });
    assert.equal(queue.length, 1);
    const stale = wm.rect("f");
    assert.equal(stale.source, "placement");
    assert.equal(stale.rect.x, 200, "the new placement, not the old measured rect");
    assert.equal(stale.stale, true);
    queue.splice(0).forEach((task) => task());
    assert.deepEqual(wm.rect("f"), { ok: true, rect: measured.f, source: "measured", space: STAGE_SPACE });
  });

  test("wm.rect: not-shown beats a measurement, stale or not", () => {
    const wm = createWindowManager({ state: make([{ type: "window/minimize", id: "f" }]), renderer: { commit() {}, measure: () => measured } });
    assert.deepEqual(wm.rect("f"), { ok: false, reason: "not-shown", category: "missing" });
    const windowed = windowGeometry(make([{ type: "window/minimize", id: "f" }]), "f", { measured, stage: STAGE });
    assert.deepEqual(windowed, { ok: false, reason: "not-shown", category: "missing" });
  });

  test("windowGeometry({ stale: true }) ignores the measurement and flags the answer; tiled stays unavailable", () => {
    const state = make();
    const out = windowGeometry(state, "f", { measured, stage: STAGE, stale: true });
    assert.equal(out.source, "placement");
    assert.equal(out.stale, true);
    assert.deepEqual(windowGeometry(state, "t", { measured: { t: { x: 0, y: 0, width: 1, height: 1 } }, stale: true }), { ok: false, reason: "tiled", category: "missing", stale: true });
    assert.equal("stale" in windowGeometry(state, "f", { measured, stage: STAGE }), false);
  });

  test("popover, menu and tooltip placement follows derive: anchored (anchor.to or a visible parent) is CSS's, otherwise it floats", () => {
    const place = { x: 10, y: 20, width: 100, height: 50 };
    const state = make([
      { type: "window/create", id: "bare", role: "popover", placement: place },
      { type: "window/create", id: "child", role: "menu", parent: "f", placement: place },
      { type: "window/create", id: "to", role: "tooltip", anchor: { to: "f" }, placement: place },
    ]);
    assert.equal(windowGeometry(state, "bare", { stage: STAGE }).source, "placement");
    assert.deepEqual(windowGeometry(state, "child", { stage: STAGE }), { ok: false, reason: "css-positioned", category: "missing" });
    assert.deepEqual(windowGeometry(state, "to", { stage: STAGE }), { ok: false, reason: "css-positioned", category: "missing" });
    // Once the parent is minimized the child is not shown at all (not a floating fallback).
    const hidden = replay(state, [{ type: "window/minimize", id: "f" }]);
    assert.deepEqual(windowGeometry(hidden, "child", { stage: STAGE }), { ok: false, reason: "not-shown", category: "missing" });
  });

  test("logicalEdges and mirrorInline under rtl need the stage: a clear TypeError, not a property-of-undefined crash", () => {
    const rect = { x: 1, y: 2, width: 3, height: 4 };
    assert.throws(() => logicalEdges(rect, undefined, "rtl"), { name: "TypeError", message: /stage/ });
    assert.throws(() => toLogicalRect(rect, undefined, "rtl"), { name: "TypeError", message: /stage/ });
    assert.deepEqual(toLogicalRect(rect, undefined, "ltr"), rect, "ltr never needs one");
    assert.equal(logicalEdges(rect, STAGE, "ltr").inlineStart, 1);
  });
});

describe("the shared geometry contract (#21)", () => {
  test("results are { ok, rect, source, space } or { ok, reason }: no `available` flag", () => {
    const state = make();
    const good = windowGeometry(state, "f", { stage: STAGE });
    assert.equal(good.ok, true);
    assert.equal("available" in good, false);
    assert.deepEqual(good.space, { name: "stage", units: "px", origin: "top-left", yAxis: "down" });
    const bad = windowGeometry(state, "t");
    assert.deepEqual(bad, { ok: false, reason: "tiled", category: "missing" });
    assert.equal(windowGeometry(state, "f", { measured: { f: { x: 1, y: 2, width: 3, height: 4 } } }).space, STAGE_SPACE);
  });

  test("STAGE_SPACE is a frozen CoordinateSpace: Y-down, top-left origin, CSS pixels", () => {
    assert.ok(Object.isFrozen(STAGE_SPACE));
    assert.deepEqual(Object.keys(STAGE_SPACE).sort(), ["name", "origin", "units", "yAxis"]);
  });

  test("the shared plane of several outputs is called desktop; `world` is no longer a space", () => {
    assert.deepEqual([...COORDINATE_SPACES], ["stage", "output", "viewport", "desktop"]);
    const spaces = createCoordinateSpaces({ outputs: { a: { desktop: { x: 10, y: 0 } } } });
    assert.deepEqual(spaces.convert({ x: 1, y: 1 }, "stage", "desktop"), { x: 11, y: 1 });
    assert.throws(() => spaces.convert({ x: 1, y: 1 }, "stage", "world"), TypeError);
  });
});
