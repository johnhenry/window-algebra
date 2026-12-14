// Gesture intent for floating move and resize (#18): the original placement, the grabbed edge or corner, a stable
// gesture id and the start / update / commit / cancel phases reach the geometry command handlers as a field of the
// ordinary window/move and window/resize commands, never as commands of their own.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createWindowManager, createState, replay, update, createGestureIntent, validIntent, logicalSides, GESTURE_PHASES, RESIZE_EDGES } from "../src/index.mjs";
import { createDomRenderer, attachInput } from "../src/browser/index.mjs";
import { createFakeDocument } from "./helpers/fake-dom.mjs";

const STAGE = { width: 600, height: 400 };

/** A floating stage: a window `a` at (200, 150) 120×80; `z` zooms, `direction` mirrors, `keyboard` enables arrows. */
const setup = ({ z = 1, direction = "ltr", keyboard = false, extensions } = {}) => {
  const origin = { x: 10, y: 20 }; // the stage's client position
  const toClient = (x, y) => ({ clientX: origin.x + x * z, clientY: origin.y + y * z });
  const coordinates = { toStage: (cx, cy) => ({ x: (cx - origin.x) / z, y: (cy - origin.y) / z }), scale: () => z };
  const doc = createFakeDocument();
  const root = doc.createElement("div");
  doc.body.append(root);
  const renderer = createDomRenderer({ root, document: doc, anchorFallback: false, coordinates: z === 1 ? undefined : coordinates });
  const wm = createWindowManager({ state: createState({ config: { direction, bounds: "none" } }), renderer, history: true, extensions });
  const commands = [];
  const dispatch = (command) => {
    commands.push(command);
    return wm.dispatch(command);
  };
  const space = z === 1 ? undefined : coordinates;
  attachInput({ root, getState: wm.getState, dispatch, present: wm.present, simulate: wm.simulate, coordinates: space, keyboard });
  const client = (p) => {
    const left = direction === "rtl" ? STAGE.width - p.x - p.width : p.x;
    return { left: origin.x + left * z, top: origin.y + p.y * z, width: p.width * z, height: p.height * z };
  };
  const layout = () => {
    root.rect = { left: origin.x, top: origin.y, width: STAGE.width * z, height: STAGE.height * z };
    for (const win of Object.values(wm.getState().windows)) {
      const el = renderer.elementFor(win.id);
      if (el && win.mode === "floating" && Number.isFinite(win.placement.x)) el.rect = client(win.placement);
    }
  };
  wm.create({ id: "a", mode: "floating", placement: { x: 200, y: 150, width: 120, height: 80 } });
  layout();
  const handle = (kind = "move") => {
    const el = renderer.elementFor("a");
    let h = el.querySelector(`[data-wm-handle="${kind}"]`);
    if (!h) {
      h = doc.createElement("div");
      h.setAttribute("data-wm-handle", kind);
      el.append(h);
    }
    return h;
  };
  let cursor = toClient(0, 0);
  const ev = (extra = {}) => ({ ...cursor, pointerId: 1, button: 0, pointerType: "mouse", preventDefault() {}, ...extra });
  const down = (kind, x, y, extra) => {
    cursor = toClient(x, y);
    root.dispatch("pointerdown", { target: handle(kind), ...ev(extra) });
  };
  const by = (dx, dy, extra) => {
    cursor = { clientX: cursor.clientX + dx, clientY: cursor.clientY + dy };
    root.dispatch("pointermove", ev(extra));
    layout();
  };
  const up = (extra) => root.dispatch("pointerup", ev(extra));
  const cancel = () => root.dispatch("pointercancel", ev());
  const rootKey = (k, extra = {}) => root.dispatch("keydown", { key: k, target: root, preventDefault() {}, stopPropagation() {}, ...extra });
  const p = () => wm.getState().windows.a.placement;
  const geometry = () => commands.filter((c) => c.type === "window/move" || c.type === "window/resize");
  return { wm, root, doc, down, by, up, cancel, rootKey, p, commands, geometry, layout };
};

describe("the intent value", () => {
  test("createGestureIntent builds a valid, copied intent; logicalSides maps physical edges to the writing direction", () => {
    const origin = { x: 1, y: 2, width: 3, height: 4 };
    const intent = createGestureIntent({ id: "g1", kind: "resize", phase: "start", edge: "nw", origin, source: "touch" });
    assert.deepEqual(intent, { id: "g1", kind: "resize", phase: "start", edge: "nw", logical: { inline: "start", block: "start" }, origin, source: "touch", direction: "ltr" });
    assert.notEqual(intent.origin, origin, "the origin is a copy");
    assert.ok(validIntent(intent));
    assert.deepEqual(logicalSides("e", "rtl"), { inline: "start" });
    assert.deepEqual(logicalSides("se", "rtl"), { inline: "start", block: "end" });
    assert.equal(logicalSides(undefined), undefined);
    assert.deepEqual(GESTURE_PHASES, ["start", "update", "commit", "cancel", "restore"]);
    assert.deepEqual(RESIZE_EDGES, ["n", "s", "e", "w", "ne", "nw", "se", "sw", "pinch"]);
    assert.deepEqual(logicalSides("pinch"), {}, "a pinch grabs no single edge");
    assert.throws(() => createGestureIntent({ kind: "tilt", phase: "start" }), TypeError);
    assert.equal(validIntent({ kind: "move", phase: "later" }), false);
    assert.equal(validIntent("move"), false);
  });

  test("a malformed intent on a command is rejected as invalid-intent; a well-formed one changes nothing else", () => {
    const wm = createWindowManager({ state: createState({ layout: { type: "floating" } }) });
    wm.create({ id: "a", mode: "floating", placement: { x: 0, y: 0, width: 50, height: 50 } });
    const bad = wm.dispatch({ type: "window/move", id: "a", x: 5, intent: { kind: "move", phase: "sideways" } });
    assert.deepEqual([bad.ok, bad.reason, bad.category], [false, "invalid-intent", "invalid"]);
    const worse = wm.dispatch({ type: "window/resize", id: "a", width: 5, intent: 7 });
    assert.equal(worse.reason, "invalid-intent");
    const fine = wm.dispatch({ type: "window/move", id: "a", x: 5, intent: { kind: "move", phase: "update" } });
    assert.ok(fine.ok);
    assert.equal(wm.getState().windows.a.placement.x, 5);
  });
});

describe("a pointer move", () => {
  test("start, update, update, commit: one stable id, the original placement, kind move, source mouse", () => {
    const t = setup();
    t.down("move", 210, 160);
    t.by(10, 0);
    t.by(10, 5);
    t.by(5, 5);
    t.up();
    const intents = t.geometry().map((c) => c.intent);
    assert.deepEqual(intents.map((i) => i.phase), ["start", "update", "update", "commit"]);
    assert.equal(new Set(intents.map((i) => i.id)).size, 1, "one gesture id");
    assert.equal(intents[0].id, t.geometry()[0].gesture, "the id is the history token");
    assert.ok(intents.every((i) => i.kind === "move" && i.source === "mouse" && i.direction === "ltr" && i.edge === undefined));
    assert.deepEqual(intents[3].origin, { x: 200, y: 150, width: 120, height: 80 }, "every phase carries the placement the gesture started from");
    assert.deepEqual([t.p().x, t.p().y], [225, 160]);
  });

  test("touch and pen are reported as such", () => {
    for (const pointerType of ["touch", "pen"]) {
      const t = setup();
      t.down("move", 210, 160, { pointerType });
      t.by(10, 0, { pointerType });
      t.up({ pointerType });
      assert.ok(t.geometry().every((c) => c.intent.source === pointerType), pointerType);
    }
  });

  test("the whole gesture is one history step and one log entry; the commit phase leaves no noise of its own", () => {
    const t = setup();
    const before = t.wm.log.length;
    t.down("move", 210, 160);
    t.by(10, 10);
    t.by(10, 10);
    t.up();
    assert.equal(t.wm.log.length, before + 1);
    assert.deepEqual(replay(t.wm.origin, t.wm.log), t.wm.getState());
    assert.ok(t.commands.every((c) => ["window/focus", "window/move"].includes(c.type)), "phases are not commands");
    t.wm.undo();
    assert.deepEqual([t.p().x, t.p().y], [200, 150]);
    assert.equal(t.wm.canRedo, true);
    t.wm.redo();
    assert.deepEqual([t.p().x, t.p().y], [220, 170]);
  });

  test("a click that never moves dispatches no geometry command and leaves no history", () => {
    const t = setup();
    const log = t.wm.log.length;
    t.down("move", 210, 160);
    t.up();
    assert.equal(t.geometry().length, 0);
    assert.equal(t.wm.log.length, log);
  });

  test("a gesture that returns to where it started adds no undo step beyond the origin", () => {
    const t = setup();
    t.down("move", 210, 160);
    t.by(30, 0);
    t.by(-30, 0);
    t.up();
    assert.deepEqual([t.p().x, t.p().y], [200, 150]);
    assert.equal(t.geometry().at(-1).intent.phase, "commit");
  });
});

describe("cancellation", () => {
  test("Escape puts the window back in the same step, with phase cancel; nothing is left to undo to", () => {
    const t = setup();
    const log = t.wm.log.length;
    t.down("move", 210, 160);
    t.by(40, 30);
    t.by(10, 10);
    t.rootKey("Escape");
    t.doc.dispatch("keydown", { key: "Escape", preventDefault() {}, stopPropagation() {} });
    assert.deepEqual([t.p().x, t.p().y], [200, 150]);
    const last = t.geometry().at(-1);
    assert.equal(last.intent.phase, "cancel");
    assert.deepEqual([last.x, last.y], [200, 150]);
    t.up();
    assert.equal(t.geometry().filter((c) => c.intent.phase === "commit").length, 0, "no commit after a cancel");
    assert.equal(t.wm.log.length, log + 1, "one step: the start state");
    assert.deepEqual(replay(t.wm.origin, t.wm.log), t.wm.getState());
  });

  test("pointercancel cancels a move and a resize alike", () => {
    const t = setup();
    t.down("move", 210, 160);
    t.by(40, 30);
    t.cancel();
    assert.deepEqual(t.p(), { x: 200, y: 150, width: 120, height: 80 });
    assert.equal(t.geometry().at(-1).intent.phase, "cancel");
    t.down("resize-se", 320, 230);
    t.by(30, 30);
    assert.deepEqual([t.p().width, t.p().height], [150, 110]);
    t.cancel();
    assert.deepEqual(t.p(), { x: 200, y: 150, width: 120, height: 80 });
    const last = t.geometry().at(-1);
    assert.deepEqual([last.type, last.intent.phase, last.intent.kind], ["window/resize", "cancel", "resize"]);
  });

  test("Escape during a resize restores the original placement", () => {
    const t = setup();
    t.down("resize-nw", 200, 150);
    t.by(-20, -10);
    assert.deepEqual(t.p(), { x: 180, y: 140, width: 140, height: 90 });
    t.doc.dispatch("keydown", { key: "Escape", preventDefault() {}, stopPropagation() {} });
    assert.deepEqual(t.p(), { x: 200, y: 150, width: 120, height: 80 });
    assert.equal(t.geometry().at(-1).intent.phase, "cancel");
    assert.deepEqual(replay(t.wm.origin, t.wm.log), t.wm.getState());
  });

  test("cancelling a gesture that never moved sends nothing", () => {
    const t = setup();
    t.down("resize-e", 320, 190);
    t.cancel();
    assert.equal(t.geometry().length, 0);
  });
});

describe("every resize handle", () => {
  // handle → [edge physical sides, pointer travel, expected placement from (200,150,120,80) with a (+20,+10) drag]
  const expected = {
    n: { x: 200, y: 160, width: 120, height: 70 },
    s: { x: 200, y: 150, width: 120, height: 90 },
    e: { x: 200, y: 150, width: 140, height: 80 },
    w: { x: 220, y: 150, width: 100, height: 80 },
    ne: { x: 200, y: 160, width: 140, height: 70 },
    nw: { x: 220, y: 160, width: 100, height: 70 },
    se: { x: 200, y: 150, width: 140, height: 90 },
    sw: { x: 220, y: 150, width: 100, height: 90 },
  };
  for (const edge of RESIZE_EDGES.filter((e) => e !== "pinch")) {
    test(`resize-${edge}: edge, logical sides, phases and geometry`, () => {
      const t = setup();
      const grab = { x: edge.includes("e") ? 320 : edge.includes("w") ? 200 : 260, y: edge.includes("s") ? 230 : edge.includes("n") ? 150 : 190 };
      t.down(`resize-${edge}`, grab.x, grab.y);
      t.by(10, 5);
      t.by(10, 5);
      t.up();
      const sent = t.geometry();
      assert.deepEqual(sent.map((c) => c.intent.phase), ["start", "update", "commit"]);
      assert.ok(sent.every((c) => c.type === "window/resize" && c.intent.kind === "resize" && c.intent.edge === edge));
      assert.deepEqual(sent[0].intent.logical, logicalSides(edge));
      assert.deepEqual(sent[0].intent.origin, { x: 200, y: 150, width: 120, height: 80 });
      assert.deepEqual(t.p(), expected[edge]);
      assert.equal(t.wm.log.filter((c) => c.type === "window/resize").length, 1, "one log entry");
    });
  }
});

describe("right-to-left", () => {
  test("the physical east handle is the inline-start edge: edge stays physical, logical says start", () => {
    const t = setup({ direction: "rtl" });
    // x is measured from the right edge: the window spans physical 280..400 (600 - 200 - 120 .. 600 - 200).
    t.down("resize-e", 400, 190);
    t.by(15, 0);
    t.up();
    const first = t.geometry()[0].intent;
    assert.equal(first.edge, "e");
    assert.deepEqual(first.logical, { inline: "start" });
    assert.equal(first.direction, "rtl");
    assert.deepEqual(first.origin, { x: 200, y: 150, width: 120, height: 80 }, "the origin is the stored placement, not mirrored");
    assert.deepEqual([t.p().x, t.p().width], [185, 135], "dragging the physical east edge right moves the inline-start edge");
  });

  test("a move to the screen-right lowers x, and the intent still carries the unmirrored origin", () => {
    const t = setup({ direction: "rtl" });
    t.down("move", 300, 160);
    t.by(30, 0);
    t.up();
    assert.equal(t.p().x, 170);
    assert.deepEqual(t.geometry()[0].intent.origin, { x: 200, y: 150, width: 120, height: 80 });
    assert.equal(t.geometry()[0].intent.direction, "rtl");
  });

  test("keyboard: the moving edge is physical (west under rtl)", () => {
    const t = setup({ direction: "rtl", keyboard: true });
    t.wm.focus("a");
    t.rootKey("ArrowRight", { altKey: true, shiftKey: true, ctrlKey: true });
    const last = t.geometry().at(-1);
    assert.deepEqual([last.intent.edge, last.intent.source, last.intent.phase, last.intent.logical], ["w", "keyboard", "commit", { inline: "end" }]);
  });
});

describe("transformed stages", () => {
  for (const z of [0.5, 2]) {
    test(`zoom ${z}: the origin and the geometry are in stage units, the pointer follows 1:1`, () => {
      const t = setup({ z });
      t.down("move", 210, 160);
      t.by(40, 20); // screen pixels
      t.up();
      assert.deepEqual(t.geometry()[0].intent.origin, { x: 200, y: 150, width: 120, height: 80 });
      assert.deepEqual([t.p().x, t.p().y], [200 + 40 / z, 150 + 20 / z]);
      t.down("resize-se", t.p().x + 120, t.p().y + 80);
      t.by(30, 30);
      t.up();
      assert.deepEqual([t.p().width, t.p().height], [120 + 30 / z, 80 + 30 / z]);
      const last = t.geometry().at(-1);
      assert.equal(last.intent.kind, "resize");
      assert.deepEqual(last.intent.origin, { x: 200 + 40 / z, y: 150 + 20 / z, width: 120, height: 80 });
    });
  }
});

describe("keyboard and programmatic fallback", () => {
  test("a key press is its own one-step gesture: phase commit, its own id, source keyboard, no history token", () => {
    const t = setup({ keyboard: true });
    t.wm.focus("a");
    t.rootKey("ArrowRight", { altKey: true, shiftKey: true });
    t.rootKey("ArrowRight", { altKey: true, shiftKey: true });
    const [one, two] = t.geometry();
    assert.deepEqual([one.intent.kind, one.intent.phase, one.intent.source], ["move", "commit", "keyboard"]);
    assert.notEqual(one.intent.id, two.intent.id);
    assert.equal(one.gesture, undefined);
    assert.deepEqual(one.intent.origin, { x: 200, y: 150, width: 120, height: 80 });
    t.rootKey("ArrowDown", { altKey: true, shiftKey: true, ctrlKey: true });
    const grow = t.geometry().at(-1);
    assert.deepEqual([grow.type, grow.intent.edge, grow.intent.kind], ["window/resize", "s", "resize"]);
  });

  test("a programmatic move has no intent: handlers see none, the command is unchanged, and wm.move still works", () => {
    const seen = [];
    const wm = createWindowManager({
      state: createState({ layout: { type: "floating" } }),
      extensions: { "window/move": (state, command) => (seen.push(command), update(state, command)) },
    });
    wm.create({ id: "a", mode: "floating", placement: { x: 0, y: 0, width: 50, height: 50 } });
    wm.move("a", { x: 10 });
    wm.move("a", { x: 20 }, { intent: createGestureIntent({ kind: "move", phase: "commit", source: "programmatic" }) });
    assert.equal(seen[0].intent, undefined);
    assert.equal(seen[1].intent.source, "programmatic");
    assert.equal(wm.getState().windows.a.placement.x, 20);
  });

  test("custom geometry handlers see the intent on every phase (the issue's acceptance)", () => {
    const seen = [];
    const t = setup({ extensions: { "window/move": (state, command) => (seen.push(command.intent?.phase), update(state, command)) } });
    t.down("move", 210, 160);
    t.by(10, 0);
    t.by(10, 0);
    t.up();
    assert.deepEqual(seen, ["start", "update", "commit"]);
  });
});
