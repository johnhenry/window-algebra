import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createWindowManager, createState } from "../src/index.mjs";
import { createOverlay, immediateScheduler } from "../src/browser/index.mjs";
import { createFakeDocument } from "./helpers/fake-dom.mjs";

// Regression tests for the review of the overlay layer (probes O1..O11).
const setup = ({ wm: withWm = true, view = {} } = {}) => {
  const doc = createFakeDocument();
  doc.defaultView.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  const viewListeners = new Map();
  doc.defaultView.addEventListener = (type, fn) => viewListeners.set(type, fn);
  doc.defaultView.removeEventListener = (type, fn) => viewListeners.get(type) === fn && viewListeners.delete(type);
  Object.assign(doc.defaultView, view);
  const root = doc.createElement("div");
  root.offsetWidth = 800;
  root.offsetHeight = 600;
  root.rect = { left: 0, top: 0, width: 800, height: 600 };
  doc.body.append(root);
  const wm = withWm ? createWindowManager({ state: createState({ layout: { type: "floating" } }) }) : undefined;
  const open = (options = {}) => createOverlay({ root, wm, document: doc, schedule: immediateScheduler, ...options });
  return { doc, root, wm, open, viewListeners };
};
const win = (wm, id, placement = { x: 10, y: 10, width: 100, height: 100 }) => wm.create({ id, title: id, mode: "floating", placement });
const key = (key, extra = {}) => {
  const event = { key, defaultPrevented: false, stopped: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, ...extra };
  return event;
};

describe("overlay: refresh and spaces (O1)", () => {
  test("a viewport annotation is re-resolved on refresh(), and on a scroll or resize of the page", () => {
    let offset = 0;
    const spaces = { convertRect: (r) => ({ ...r, x: r.x - offset }) };
    const { open, viewListeners } = setup({ wm: false });
    const overlay = open({ spaces });
    overlay.show({ id: "v", kind: "preview", space: "viewport", rect: { x: 100, y: 0, width: 10, height: 10 } });
    offset = 50;
    overlay.refresh();
    assert.equal(overlay.annotations[0].rect.x, 50);
    offset = 70;
    viewListeners.get("scroll")();
    assert.equal(overlay.annotations[0].rect.x, 30, "the page scrolled");
    offset = 90;
    viewListeners.get("resize")();
    assert.equal(overlay.annotations[0].rect.x, 10);
    overlay.dispose();
    assert.equal(viewListeners.size, 0, "the listeners go with the overlay");
  });
});

describe("overlay: handles (O2, O4)", () => {
  test("a handle removed mid-drag cancels the drag (O2)", () => {
    const { open, wm } = setup();
    win(wm, "a");
    const overlay = open();
    const phases = [];
    const h = overlay.show({ kind: "handle", label: "g", rect: { window: "a" }, onDrag: (d) => phases.push(d.phase) });
    h.element.dispatch("pointerdown", { pointerId: 1, button: 0, clientX: 20, clientY: 20 });
    wm.dispatch({ type: "window/close", id: "a" });
    assert.deepEqual(phases, ["start", "cancel"]);
    assert.equal(h.closed, true);
  });

  test("a lost pointer capture is a cancel, and the one after our own release is not", () => {
    const { open } = setup({ wm: false });
    const overlay = open();
    const phases = [];
    const h = overlay.show({ kind: "handle", label: "g", point: { x: 5, y: 5 }, onDrag: (d) => phases.push(d.phase) });
    h.element.dispatch("pointerdown", { pointerId: 1, button: 0, clientX: 5, clientY: 5 });
    h.element.dispatch("lostpointercapture", { pointerId: 1, clientX: 5, clientY: 5 });
    h.element.dispatch("pointerdown", { pointerId: 2, button: 0, clientX: 5, clientY: 5 });
    h.element.dispatch("pointerup", { pointerId: 2, clientX: 5, clientY: 5 });
    h.element.dispatch("lostpointercapture", { pointerId: 2, clientX: 5, clientY: 5 });
    assert.deepEqual(phases, ["start", "cancel", "start", "end"]);
  });

  test("keyboard dragging: arrows move by a step (Shift: bigger), Enter commits, Escape cancels, and the window keymaps do not also fire (O4)", () => {
    const { open } = setup({ wm: false });
    const overlay = open();
    const log = [];
    const h = overlay.show({ kind: "handle", label: "g", point: { x: 100, y: 100 }, step: 5, bigStep: 20, onDrag: (d) => log.push([d.phase, d.point.x, d.point.y, d.source]) });
    const right = key("ArrowRight");
    h.element.dispatch("keydown", right);
    h.element.dispatch("keydown", key("ArrowDown", { shiftKey: true }));
    assert.deepEqual(log, [["start", 100, 100, "keyboard"], ["move", 105, 100, "keyboard"], ["move", 105, 120, "keyboard"]]);
    assert.equal(right.defaultPrevented && right.stopped, true);
    const enter = key("Enter");
    h.element.dispatch("keydown", enter);
    assert.deepEqual(log.at(-1), ["end", 105, 120, "keyboard"]);
    assert.equal(enter.stopped, true);
    h.element.dispatch("keydown", key("ArrowLeft"));
    const esc = key("Escape");
    h.element.dispatch("keydown", esc);
    assert.equal(log.at(-1)[0], "cancel");
    assert.equal(esc.stopped, true);
  });

  test("handles are inert while a modal blocks windows, and live again after", () => {
    const { open, wm } = setup();
    win(wm, "a");
    const overlay = open();
    const calls = [];
    const h = overlay.show({ kind: "handle", label: "g", point: { x: 5, y: 5 }, onDrag: (d) => calls.push(d.phase), onActivate: () => calls.push("activate") });
    wm.create({ id: "m", title: "m", mode: "floating", modal: true, parent: "a" });
    assert.equal(h.element.hasAttribute("inert"), true);
    assert.equal(h.element.getAttribute("aria-disabled"), "true");
    assert.equal(h.element.getAttribute("tabindex"), "-1");
    h.element.dispatch("pointerdown", { pointerId: 1, button: 0, clientX: 5, clientY: 5 });
    h.element.dispatch("keydown", key("Enter"));
    h.element.dispatch("click", {});
    assert.deepEqual(calls, []);
    wm.dispatch({ type: "window/close", id: "m" });
    assert.equal(h.element.hasAttribute("inert"), false);
    h.element.dispatch("click", {});
    assert.deepEqual(calls, ["activate"]);
  });

  test("a point handle keeps its screen size when the stage is zoomed; sizeSpace: stage opts out", () => {
    const { open } = setup({ wm: false });
    const overlay = open({ coordinates: { toStage: (x, y) => ({ x, y }), scale: () => 0.5 } });
    const a = overlay.show({ kind: "handle", label: "g", point: { x: 100, y: 100 }, size: 10 });
    assert.equal(a.element.style.getPropertyValue("width"), "20px");
    const b = overlay.show({ kind: "handle", label: "g", point: { x: 100, y: 100 }, size: 10, sizeSpace: "stage" });
    assert.equal(b.element.style.getPropertyValue("width"), "10px");
  });
});

describe("overlay: gesture intent adapter (O3)", () => {
  const intent = (phase, id = "g1", kind = "move") => ({ id, kind, phase, source: "mouse" });
  const move = (phase, x, id = "g1") => ({ type: "window/move", id: "a", x, y: 10, intent: intent(phase, id), gesture: id });

  test("a preview lives for the gesture and clears on commit", () => {
    const { open, wm } = setup();
    win(wm, "a");
    const overlay = open();
    overlay.gesturePreview(({ command }) => ({ id: "p", kind: "preview", rect: { x: command.x, y: 0, width: 5, height: 5 } }));
    wm.dispatch(move("start", 20));
    wm.dispatch(move("update", 40));
    assert.equal(overlay.annotations.find((a) => a.id === "p").rect.x, 40);
    wm.dispatch(move("commit", 40));
    assert.equal(overlay.has("p"), false);
  });

  test("cancel and restore clear it too, for any kind", () => {
    const { open, wm } = setup();
    win(wm, "a");
    const overlay = open();
    overlay.gesturePreview(() => ({ id: "p", kind: "preview", rect: { x: 0, y: 0, width: 5, height: 5 } }));
    wm.dispatch({ type: "window/resize", id: "a", width: 120, intent: intent("start", "r1", "resize") });
    assert.equal(overlay.has("p"), true);
    wm.dispatch({ type: "window/resize", id: "a", width: 100, intent: intent("cancel", "r1", "resize") });
    assert.equal(overlay.has("p"), false);
    wm.dispatch(move("start", 30, "g2"));
    wm.dispatch({ type: "window/move", id: "a", x: 10, y: 10, intent: intent("restore", "g2") });
    assert.equal(overlay.has("p"), false);
  });

  test("two gestures keep their own sessions; kinds filters; dispose clears and unsubscribes", () => {
    const { open, wm } = setup();
    win(wm, "a");
    win(wm, "b");
    const overlay = open();
    const adapter = overlay.gesturePreview(({ id }) => ({ id: `p-${id}`, kind: "preview", rect: { x: 0, y: 0, width: 5, height: 5 } }), { kinds: ["move"] });
    wm.dispatch({ type: "window/move", id: "a", x: 1, y: 1, intent: intent("start", "g1") });
    wm.dispatch({ type: "window/move", id: "b", x: 1, y: 1, intent: intent("start", "g2") });
    wm.dispatch({ type: "window/resize", id: "a", width: 130, intent: intent("start", "g3", "resize") });
    assert.deepEqual(overlay.annotations.map((a) => a.id).sort(), ["p-a", "p-b"]);
    wm.dispatch({ type: "window/move", id: "a", x: 1, y: 1, intent: intent("commit", "g1") });
    assert.deepEqual(overlay.annotations.map((a) => a.id), ["p-b"]);
    adapter.dispose();
    assert.equal(overlay.annotations.length, 0);
    wm.dispatch({ type: "window/move", id: "b", x: 3, y: 3, intent: intent("update", "g2") });
    assert.equal(overlay.annotations.length, 0);
  });

  test("dragPreview keeps one session per drag (per attachInput overlay element), not one shared closure", () => {
    const { open } = setup({ wm: false });
    const overlay = open();
    const hook = overlay.dragPreview(() => ({ kind: "preview", rect: { x: 0, y: 0, width: 1, height: 1 } }));
    const one = {};
    const two = {};
    hook({ phase: "update", overlay: one });
    hook({ phase: "update", overlay: two });
    assert.equal(overlay.annotations.length, 2);
    hook({ phase: "end", overlay: one, intent: null });
    assert.equal(overlay.annotations.length, 1, "ending one drag leaves the other's preview");
    hook({ phase: "end", overlay: two, intent: { type: "drop" } });
    assert.equal(overlay.annotations.length, 0);
  });
});

describe("overlay: nits", () => {
  test("dispose puts the root's own position style back", () => {
    const { open, root, doc } = setup({ wm: false });
    doc.defaultView.getComputedStyle = () => ({ position: "static" });
    const overlay = open();
    assert.equal(root.style.getPropertyValue("position"), "relative");
    overlay.dispose();
    assert.equal(root.style.getPropertyValue("position"), "");
    root.style.setProperty("position", "static");
    open().dispose();
    assert.equal(root.style.getPropertyValue("position"), "static");
  });

  test("an annotation whose function rect reads a window that closed goes with it (O11)", () => {
    const { open, wm } = setup();
    win(wm, "a");
    const overlay = open();
    overlay.show({ id: "f", kind: "outline", rect: ({ rect }) => rect("a") });
    assert.equal(overlay.has("f"), true);
    wm.dispatch({ type: "window/close", id: "a" });
    assert.equal(overlay.has("f"), false);
  });

  test("wm.own forgets a resource that was disposed early", () => {
    const { open, wm } = setup();
    const overlays = [];
    for (let i = 0; i < 3; i++) overlays.push(open());
    let released = 0;
    const counted = { dispose: () => released++ };
    wm.own(counted);
    for (const overlay of overlays) overlay.dispose();
    wm.dispose();
    assert.equal(released, 1);
  });
});
