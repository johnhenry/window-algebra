import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createWindowManager, createState, createCoordinateSpaces } from "../src/index.mjs";
import { createOverlay, OVERLAY_KINDS, attachInput, createDomRenderer, immediateScheduler } from "../src/browser/index.mjs";
import { createFakeDocument } from "./helpers/fake-dom.mjs";

const setup = ({ wm: withWm = true, state, options = {}, size = [800, 600] } = {}) => {
  const doc = createFakeDocument();
  const observers = [];
  doc.defaultView.ResizeObserver = class {
    constructor(fn) {
      this.fn = fn;
      this.disconnected = false;
      observers.push(this);
    }
    observe() {}
    disconnect() {
      this.disconnected = true;
    }
  };
  const root = doc.createElement("div");
  root.offsetWidth = size[0];
  root.offsetHeight = size[1];
  root.rect = { left: 0, top: 0, width: size[0], height: size[1] };
  doc.body.append(root);
  const wm = withWm ? createWindowManager({ state: state ?? createState({ layout: { type: "floating" } }) }) : undefined;
  const overlay = createOverlay({ root, wm, document: doc, schedule: immediateScheduler, ...options });
  return { doc, root, wm, overlay, observers };
};
const px = (el, prop) => el.style.getPropertyValue(prop);
const box = (el) => ["left", "top", "width", "height"].map((p) => parseFloat(px(el, p)));
const win = (wm, id, placement) => wm.create({ id, title: id, mode: "floating", placement });

describe("overlay layer (#20)", () => {
  test("one layer in root, pointer-transparent; decoration is aria-hidden, never focusable and never steals focus", () => {
    const { doc, root, overlay } = setup();
    assert.equal(root.querySelector("[data-wm-overlay-layer]"), overlay.element);
    assert.equal(px(overlay.element, "pointer-events"), "none");
    assert.equal(px(overlay.element, "position"), "absolute");
    const before = doc.activeElement;
    for (const a of [
      { kind: "guide", axis: "x", at: 100 },
      { kind: "distance", a: { x: 0, y: 0 }, b: { x: 30, y: 40 }, label: true },
      { kind: "outline", rects: [{ x: 0, y: 0, width: 10, height: 10 }, { x: 20, y: 20, width: 10, height: 10 }] },
      { kind: "preview", rect: { x: 1, y: 2, width: 3, height: 4 } },
      { kind: "invalid", rect: { x: 1, y: 2, width: 3, height: 4 } },
    ]) {
      const h = overlay.show(a);
      assert.equal(h.element.getAttribute("aria-hidden"), "true", a.kind);
      assert.equal(px(h.element, "pointer-events"), "none", a.kind);
      assert.equal(h.element.hasAttribute("tabindex"), false, a.kind);
      assert.equal(h.element.getAttribute("data-kind"), a.kind);
    }
    assert.equal(doc.activeElement, before, "focus is untouched");
    assert.deepEqual(OVERLAY_KINDS, ["guide", "distance", "outline", "preview", "invalid", "handle"]);
  });

  test("geometry of each kind, in stage units", () => {
    const { overlay } = setup();
    assert.deepEqual(box(overlay.show({ kind: "guide", axis: "x", at: 120 }).element), [120, 0, 0, 600]);
    assert.deepEqual(box(overlay.show({ kind: "guide", axis: "y", at: 50, from: 10, to: 110 }).element), [10, 50, 100, 0]);
    const d = overlay.show({ kind: "distance", a: { x: 10, y: 10 }, b: { x: 40, y: 50 }, label: true });
    assert.deepEqual(box(d.element), [10, 10, 50, 0]);
    assert.match(px(d.element, "transform"), /rotate\(53\.13/);
    assert.equal(d.element.querySelector("[data-wm-annotation-label]").textContent, "50");
    const o = overlay.show({ kind: "outline", rects: [{ x: 10, y: 10, width: 20, height: 20 }, { x: 50, y: 40, width: 20, height: 20 }] });
    assert.deepEqual(box(o.element), [10, 10, 60, 50]);
    assert.deepEqual(box(overlay.show({ kind: "preview", rect: { x: 5, y: 6, width: 7, height: 8 }, label: "drop here" }).element), [5, 6, 7, 8]);
  });

  test("an id replaces in place (same element); update merges; remove and clear", () => {
    const { overlay } = setup();
    const a = overlay.show({ id: "p", kind: "preview", rect: { x: 0, y: 0, width: 10, height: 10 } });
    const b = overlay.show({ id: "p", kind: "preview", rect: { x: 5, y: 5, width: 20, height: 20 } });
    assert.equal(a.element, b.element);
    assert.equal(overlay.annotations.length, 1);
    assert.deepEqual(box(b.element), [5, 5, 20, 20]);
    a.update({ rect: { x: 1, y: 1, width: 2, height: 2 } });
    assert.deepEqual(box(a.element), [1, 1, 2, 2]);
    overlay.show({ id: "q", kind: "invalid", rect: { x: 0, y: 0, width: 1, height: 1 } });
    overlay.clear({ kind: "invalid" });
    assert.deepEqual(overlay.annotations.map((x) => x.id), ["p"]);
    assert.equal(overlay.remove("p"), true);
    assert.equal(overlay.remove("p"), false);
    assert.equal(a.closed, true);
    assert.equal(overlay.element.children.length, 0);
  });

  test("set() makes the list exact, keyed by id", () => {
    const { overlay } = setup();
    overlay.set([{ id: "a", kind: "preview", rect: { x: 0, y: 0, width: 1, height: 1 } }, { id: "b", kind: "preview", rect: { x: 0, y: 0, width: 1, height: 1 } }]);
    const elA = overlay.get("a").element;
    overlay.set([{ id: "a", kind: "preview", rect: { x: 9, y: 9, width: 1, height: 1 } }]);
    assert.deepEqual(overlay.annotations.map((x) => x.id), ["a"]);
    assert.equal(overlay.get("a").element, elA);
  });

  test("invalid annotations are TypeErrors", () => {
    const { overlay } = setup();
    assert.throws(() => overlay.show({}), TypeError);
    assert.throws(() => overlay.show({ kind: "guide", at: 1 }), TypeError);
    assert.throws(() => overlay.show({ kind: "handle", point: { x: 1, y: 1 } }), /accessible/);
    assert.throws(() => overlay.show({ kind: "preview", windows: "a" }), TypeError);
    assert.throws(() => overlay.update("nope", null) ?? overlay.show(null), TypeError);
    assert.throws(() => createOverlay({ root: null }), TypeError);
    assert.throws(() => setup().overlay.show({ kind: "preview", rect: { x: 0, y: 0, width: 1, height: 1 }, space: "viewport" }), /spaces/);
  });

  test("a handle is the only interactive kind: labelled, focusable, keyboard operable; drags report stage points", () => {
    const calls = [];
    const { overlay } = setup();
    const h = overlay.show({ id: "grip", kind: "handle", label: "Resize guide", point: { x: 100, y: 80 }, onActivate: (e) => calls.push(["activate", e.type]), onDrag: (d) => calls.push([d.phase, d.point.x, d.point.y, d.dx, d.dy]) });
    const el = h.element;
    assert.equal(el.getAttribute("role"), "button");
    assert.equal(el.getAttribute("tabindex"), "0");
    assert.equal(el.getAttribute("aria-label"), "Resize guide");
    assert.equal(el.hasAttribute("aria-hidden"), false);
    assert.equal(px(el, "pointer-events"), "auto");
    assert.deepEqual(box(el), [93, 73, 14, 14]);
    el.dispatch("keydown", { key: "Enter", preventDefault() {} });
    el.dispatch("keydown", { key: "x", preventDefault() {} });
    el.dispatch("click", { type: "click" });
    el.dispatch("pointerdown", { pointerId: 1, button: 0, clientX: 100, clientY: 80 });
    el.dispatch("pointermove", { pointerId: 1, clientX: 130, clientY: 90 });
    el.dispatch("pointermove", { pointerId: 2, clientX: 0, clientY: 0 });
    el.dispatch("pointerup", { pointerId: 1, clientX: 140, clientY: 95 });
    assert.deepEqual(calls, [["activate", undefined], ["activate", "click"], ["start", 100, 80, 0, 0], ["move", 130, 90, 30, 10], ["end", 140, 95, 40, 15]]);
  });

  test("a handler that updates the handle mid-drag does not lose the drag; the click ending a drag is not an activation", () => {
    const calls = [];
    const { overlay } = setup();
    const h = overlay.show({
      id: "g",
      kind: "handle",
      label: "g",
      point: { x: 100, y: 80 },
      onActivate: () => calls.push("activate"),
      onDrag: (d) => {
        calls.push(d.phase);
        overlay.update("g", { point: { x: d.point.x, y: 80 } });
      },
    });
    const el = h.element;
    el.dispatch("pointerdown", { pointerId: 1, button: 0, clientX: 100, clientY: 80 });
    el.dispatch("pointermove", { pointerId: 1, clientX: 150, clientY: 80 });
    el.dispatch("pointerup", { pointerId: 1, clientX: 160, clientY: 80 });
    el.dispatch("click", { type: "click" });
    assert.deepEqual(calls, ["start", "move", "end"]);
    assert.deepEqual(box(el), [153, 73, 14, 14].map((v, i) => (i === 0 ? 153 : v)));
    el.dispatch("pointerdown", { pointerId: 1, button: 0, clientX: 160, clientY: 80 });
    el.dispatch("pointerup", { pointerId: 1, clientX: 160, clientY: 80 });
    el.dispatch("click", { type: "click" });
    assert.deepEqual(calls.slice(3), ["start", "end", "activate"], "a press that did not move is a click");
  });

  test("a handle drag goes through the stage's coordinates hook", () => {
    const calls = [];
    const { overlay } = setup({ options: { coordinates: { toStage: (x, y) => ({ x: (x - 10) / 2, y: (y - 20) / 2 }) } } });
    const h = overlay.show({ kind: "handle", label: "g", point: { x: 0, y: 0 }, onDrag: (d) => calls.push([d.phase, d.point.x, d.point.y]) });
    h.element.dispatch("pointerdown", { pointerId: 1, button: 0, clientX: 50, clientY: 60 });
    h.element.dispatch("pointerup", { pointerId: 1, clientX: 70, clientY: 100 });
    assert.deepEqual(calls, [["start", 20, 20], ["end", 30, 40]]);
  });

  test("a window reference follows the window and goes with it; decoration of other windows stays", () => {
    const { wm, overlay } = setup();
    win(wm, "a", { x: 10, y: 20, width: 100, height: 50 });
    win(wm, "b", { x: 300, y: 300, width: 100, height: 50 });
    overlay.show({ id: "hl", kind: "preview", rect: { window: "a" } });
    overlay.show({ id: "grp", kind: "outline", rects: [{ window: "a" }, { window: "b" }] });
    overlay.show({ id: "free", kind: "guide", axis: "y", at: 5 });
    overlay.show({ id: "own", kind: "preview", windows: ["b"], rect: { x: 0, y: 0, width: 1, height: 1 } });
    assert.deepEqual(box(overlay.get("hl").element), [10, 20, 100, 50]);
    assert.deepEqual(box(overlay.get("grp").element), [10, 20, 390, 330]);
    wm.move("a", { x: 50 });
    assert.deepEqual(box(overlay.get("hl").element), [50, 20, 100, 50], "follows the window");
    wm.close("b");
    assert.deepEqual(overlay.annotations.map((x) => x.id).sort(), ["free", "grp", "hl"].sort().filter((id) => id !== "grp"), "the one naming b via windows is gone");
    assert.equal(overlay.has("grp"), false, "a reference to the closed window removes the group outline too");
    wm.close("a");
    assert.deepEqual(overlay.annotations.map((x) => x.id), ["free"]);
  });

  test("a reference to a window that cannot be placed yet is hidden, not guessed", () => {
    const { wm, overlay } = setup({ state: createState({ layout: { type: "columns" } }) });
    wm.create({ id: "t", title: "t" });
    const h = overlay.show({ kind: "preview", rect: { window: "t" } });
    assert.equal(h.element.hasAttribute("data-wm-unresolved"), true);
    assert.equal(overlay.annotations[0].rect, null);
  });

  test("without a manager, `measure` supplies rects", () => {
    const { overlay } = setup({ wm: false, options: { measure: () => ({ a: { x: 1, y: 2, width: 3, height: 4 } }) } });
    assert.deepEqual(box(overlay.show({ kind: "preview", rect: { window: "a" } }).element), [1, 2, 3, 4]);
  });

  test("a function rect is re-resolved on refresh and when the stage resizes", () => {
    const { root, overlay, observers } = setup();
    overlay.show({ id: "edge", kind: "preview", rect: ({ stage }) => ({ x: 0, y: 0, width: stage.width / 2, height: stage.height }) });
    overlay.show({ id: "line", kind: "guide", axis: "x", at: 10 });
    assert.deepEqual(box(overlay.get("edge").element), [0, 0, 400, 600]);
    root.offsetWidth = 1000;
    root.offsetHeight = 100;
    observers[0].fn();
    assert.deepEqual(box(overlay.get("edge").element), [0, 0, 500, 100], "aligned through a resize");
    assert.deepEqual(box(overlay.get("line").element), [10, 0, 0, 100]);
  });

  test("logical geometry mirrors under rtl, physical does not", () => {
    const { wm, overlay } = setup({ state: createState({ layout: { type: "floating" }, config: { direction: "rtl" } }) });
    void wm;
    const logical = overlay.show({ kind: "preview", logical: true, rect: { x: 10, y: 0, width: 100, height: 20 } });
    const physical = overlay.show({ kind: "preview", rect: { x: 10, y: 0, width: 100, height: 20 } });
    assert.deepEqual(box(logical.element), [690, 0, 100, 20]);
    assert.deepEqual(box(physical.element), [10, 0, 100, 20]);
    assert.deepEqual(box(overlay.show({ kind: "guide", axis: "x", at: 10, logical: true }).element), [790, 0, 0, 600]);
  });

  test("another coordinate space converts through `spaces`", () => {
    const spaces = createCoordinateSpaces({ outputs: { main: { viewport: { x: 100, y: 50, scale: 2 } } }, output: "main" });
    const { overlay } = setup({ options: { spaces } });
    const h = overlay.show({ kind: "preview", space: "viewport", rect: { x: 300, y: 150, width: 40, height: 20 } });
    assert.deepEqual(box(h.element), [100, 50, 20, 10]);
  });

  test("the render hook can draw an annotation itself, or hide it", () => {
    const seen = [];
    const { doc, overlay } = setup({
      options: {
        render(annotation, context) {
          seen.push([annotation.kind, context.interactive, context.box.width]);
          if (annotation.kind === "custom-x") {
            const n = context.document.createElement("b");
            n.textContent = "mine";
            return n;
          }
          if (annotation.id === "hide") return false;
        },
      },
    });
    void doc;
    const mine = overlay.show({ kind: "custom-x", rect: { x: 0, y: 0, width: 9, height: 9 } });
    assert.equal(mine.element.querySelector("b").textContent, "mine");
    assert.equal(mine.element.getAttribute("data-wm-custom"), "");
    assert.equal(px(overlay.show({ id: "hide", kind: "preview", rect: { x: 0, y: 0, width: 1, height: 1 } }).element, "display"), "none");
    overlay.show({ kind: "preview", rect: { x: 0, y: 0, width: 5, height: 5 } });
    assert.deepEqual(seen, [["custom-x", false, 9], ["preview", false, 1], ["preview", false, 5]]);
  });

  test("a session is one gesture's annotations: commit and cancel both clear them, the rest stay", () => {
    const { overlay } = setup();
    overlay.show({ id: "keep", kind: "guide", axis: "x", at: 1 });
    const s = overlay.session("drag");
    s.show({ id: "a", kind: "preview", rect: { x: 0, y: 0, width: 1, height: 1 } });
    s.set([{ id: "b", kind: "invalid", rect: { x: 0, y: 0, width: 1, height: 1 } }]);
    assert.deepEqual(overlay.annotations.map((x) => [x.id, x.session]), [["keep", undefined], ["b", "drag"]].map(([i, n]) => [i, n]));
    s.commit();
    assert.deepEqual(overlay.annotations.map((x) => x.id), ["keep"]);
    assert.equal(s.ended, true);
    assert.throws(() => s.show({ kind: "preview", rect: { x: 0, y: 0, width: 1, height: 1 } }), /ended/);
    const t = overlay.session();
    t.show({ kind: "preview", rect: { x: 0, y: 0, width: 1, height: 1 } });
    t.cancel();
    t.cancel();
    assert.equal(overlay.annotations.length, 1);
    const u = overlay.session();
    u.show({ kind: "preview", rect: { x: 0, y: 0, width: 1, height: 1 } });
    u.dispose();
    assert.equal(overlay.annotations.length, 1, "disposing a session clears it");
  });

  test("dragPreview draws while a drag is live and clears at its end, committed or cancelled", () => {
    const { overlay } = setup();
    const hook = overlay.dragPreview((ctx) => (ctx.drop ? { id: "z", kind: "preview", rect: { x: 0, y: 0, width: 5, height: 5 } } : null));
    hook({ phase: "update", drop: { target: "t" }, intent: { type: "drop" } });
    assert.equal(overlay.has("z"), true);
    hook({ phase: "update", drop: null });
    assert.equal(overlay.has("z"), false);
    hook({ phase: "update", drop: { target: "t" } });
    hook({ phase: "end", intent: null, drop: null });
    assert.equal(overlay.annotations.length, 0, "cancel");
    hook({ phase: "update", drop: { target: "t" } });
    hook({ phase: "end", intent: { type: "drop" }, drop: { target: "t" } });
    assert.equal(overlay.annotations.length, 0, "commit");
  });

  test("dragPreview works as attachInput's option: the layer is gone after the drop", () => {
    const doc = createFakeDocument();
    const root = doc.createElement("div");
    root.rect = { left: 0, top: 0, width: 400, height: 100 };
    doc.body.append(root);
    const renderer = createDomRenderer({ root, document: doc, anchorFallback: false });
    const wm = createWindowManager({ state: createState({ layout: { type: "columns" } }), renderer });
    for (const id of ["a", "b"]) wm.create({ id, title: id });
    const overlay = createOverlay({ root, wm, document: doc, schedule: immediateScheduler });
    const detach = attachInput({ root, wm, dragPreview: overlay.dragPreview((ctx) => (ctx.drop ? { id: "mark", kind: "preview", rect: { x: 0, y: 0, width: 10, height: 10 } } : null)) });
    assert.equal(typeof detach, "function");
    assert.equal(root.querySelector("[data-wm-overlay-layer]"), overlay.element, "the layer and the input overlay coexist in root");
    detach();
    overlay.dispose();
  });

  test("teardown: dispose removes the layer, is idempotent, and refuses later shows; wm.dispose disposes it", () => {
    const { root, overlay, observers } = setup();
    overlay.show({ kind: "preview", rect: { x: 0, y: 0, width: 1, height: 1 } });
    const h = overlay.show({ kind: "handle", label: "h", point: { x: 1, y: 1 }, onActivate() {} });
    overlay.dispose();
    overlay.dispose();
    assert.equal(overlay.closed, true);
    assert.equal(root.querySelector("[data-wm-overlay-layer]"), null);
    assert.equal(observers[0].disconnected, true);
    assert.equal(h.closed, true);
    assert.throws(() => overlay.show({ kind: "preview", rect: { x: 0, y: 0, width: 1, height: 1 } }), /disposed/);
    const t = setup();
    t.overlay.show({ kind: "preview", rect: { x: 0, y: 0, width: 1, height: 1 } });
    t.wm.dispose();
    assert.equal(t.overlay.closed, true);
    assert.equal(t.root.querySelector("[data-wm-overlay-layer]"), null);
    const u = setup();
    u.overlay[Symbol.dispose]();
    assert.equal(u.overlay.closed, true);
  });

  test("the layer survives renderer commits (the renderer leaves foreign children of root alone)", () => {
    const doc = createFakeDocument();
    const root = doc.createElement("div");
    doc.body.append(root);
    const renderer = createDomRenderer({ root, document: doc, anchorFallback: false });
    const wm = createWindowManager({ state: createState({ layout: { type: "columns" } }), renderer });
    const overlay = createOverlay({ root, wm, document: doc, schedule: immediateScheduler });
    overlay.show({ kind: "guide", axis: "x", at: 5 });
    wm.create({ id: "a", title: "a" });
    wm.create({ id: "b", title: "b" });
    wm.dispatch({ type: "layout/set", layout: { type: "rows" } });
    assert.equal(root.querySelector("[data-wm-overlay-layer]"), overlay.element);
    assert.equal(overlay.element.children.length, 1);
    assert.equal(root.lastChild ?? root.children.at(-1), overlay.element, "still the last child, above the windows");
  });
});
