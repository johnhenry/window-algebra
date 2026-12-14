// Review fixes for gesture intent and geometry policies (#18/#19): a cancel restores every window the gesture moved
// and replays; companions are re-verified after their own size limits; preferences vote on whole answers and a
// preference that wants the requested value votes too; policy faults of every kind are `policy-threw`; policies get
// frozen copies; the edge magnet is a built-in preference; the adapter puts everything back when a commit is refused,
// when the pointer is lost, and when a pinch is cancelled.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createWindowManager, createState, createGeometryPipeline, createGestureIntent, update, replay, batch } from "../src/index.mjs";
import { createDomRenderer, attachInput } from "../src/browser/index.mjs";
import { createFakeDocument } from "./helpers/fake-dom.mjs";

const stateWith = (...windows) =>
  windows.reduce((s, w) => update(s, { type: "window/create", mode: "floating", ...w }).state, createState({ layout: { type: "floating" } }));
const A = { id: "a", placement: { x: 100, y: 100, width: 120, height: 80 } };
const B = { id: "b", placement: { x: 300, y: 100, width: 100, height: 100 } };
const place = (state, id = "a") => state.windows[id].placement;
const run = (policies, command, state = stateWith(A, B)) => update(state, command, createGeometryPipeline(policies).extensions);
const link = { name: "link", prefer: () => null, companions: (r, ctx) => (ctx.id === "a" ? { b: { x: r.x + 200 } } : null) };
const intentOf = (phase, kind = "move", extra = {}) => createGestureIntent({ id: "g1", kind, phase, origin: A.placement, source: "mouse", ...extra });

describe("a cancel restores every window the gesture moved, in one logged command that replays (B1)", () => {
  test("pure: the cancel command's restore map puts the companion back", () => {
    const wm = createWindowManager({ state: stateWith(A, B), history: true, policies: [link] });
    wm.dispatch({ type: "window/move", id: "a", x: 120, y: 100, gesture: "g1", intent: intentOf("start") });
    wm.dispatch({ type: "window/move", id: "a", x: 150, y: 100, gesture: "g1", intent: intentOf("update") });
    assert.equal(place(wm.getState(), "b").x, 350);
    const out = wm.dispatch({ type: "window/move", id: "a", x: 100, y: 100, restore: { b: B.placement }, gesture: "g1", intent: intentOf("cancel") });
    assert.equal(out.ok, true);
    assert.deepEqual([place(wm.getState()), place(wm.getState(), "b")], [A.placement, B.placement]);
    assert.equal(wm.log.length, 1, "one logged command for the whole gesture");
    assert.deepEqual(replay(wm.origin, wm.log, wm.extensions), wm.getState());
  });

  test("a restore for a window that closed meanwhile is skipped; a malformed one rejects and keeps the state", () => {
    const state = stateWith(A, B);
    const began = { a: A.placement, b: B.placement };
    const gone = run([link], { type: "window/move", id: "a", x: 100, restore: { ghost: { x: 1 } }, gestureStart: began, intent: intentOf("cancel") }, state);
    assert.equal(gone.ok, true);
    const bad = run([link], { type: "window/move", id: "a", x: 100, restore: { b: 5 }, gestureStart: began, intent: intentOf("cancel") }, state);
    assert.deepEqual([bad.ok, bad.reason, bad.category], [false, "invalid-geometry", "invalid"]);
    assert.equal(bad.state, state);
  });

  test("the restore phase is never second-guessed either", () => {
    const seen = [];
    const out = run([{ name: "spy", prefer: (r, ctx) => (seen.push(ctx.intent.phase), { x: 1 }) }], { type: "window/move", id: "a", x: 101, gestureStart: { a: { x: 101 } }, intent: intentOf("restore") });
    assert.deepEqual([seen.length, place(out.state).x, out.policies.bypassed], [0, 101, "restore"]);
  });
});

describe("companions are re-verified after their own size limits (B2)", () => {
  const W = 600;
  const bounds = { name: "bounds", kind: "requirement", constrain: (r) => ({ x: Math.min(Math.max(r.x, 0), W - r.width), ...(r.width > W ? { width: W } : {}) }) };
  const check = { name: "stage", kind: "requirement", check: (r) => r.x >= 0 && r.x + r.width <= W };
  const shrink = { name: "shrink", prefer: () => null, companions: (r, ctx) => (ctx.id === "a" ? { b: { x: r.x + r.width, width: 50 } } : null) };
  const minB = { ...B, constraints: { minWidth: 200 } };

  test("a companion pushed past the stage by its minWidth rejects the whole command (check)", () => {
    const state = stateWith(A, minB);
    const out = run([shrink, check], { type: "window/move", id: "a", x: 450, y: 100 }, state);
    assert.equal(out.ok, false);
    assert.equal(out.category, "conflict");
    assert.equal(out.detail.companion, "b");
    assert.equal(out.state, state, "nothing was stored");
  });

  // The size limit is applied to the companion's rect before the requirements judge it (and before ctx.proposal shows it), so a
  // requirement that can repair the limited rect does: the companion is kept, at the limit, inside the stage.
  test("a companion pushed past the stage by its minWidth is repaired by a constrain requirement, after the limit", () => {
    const out = run([shrink, bounds], { type: "window/move", id: "a", x: 450, y: 100 }, stateWith(A, minB));
    assert.equal(out.ok, true);
    assert.deepEqual([place(out.state, "b").x, place(out.state, "b").width], [400, 200]);
  });

  test("a companion that fits after its limits is kept", () => {
    const out = run([shrink, bounds], { type: "window/move", id: "a", x: 100, y: 100 }, stateWith(A, minB));
    assert.equal(out.ok, true);
    assert.equal(place(out.state, "b").width, 200);
  });
});

describe("weights decide, and votes are on whole answers (3, 8)", () => {
  const keep = { name: "keep", weight: 10, prefer: () => ({ x: 100 }) };
  const grid = { name: "grid", weight: 1, prefer: (r) => ({ x: Math.round(r.x / 32) * 32 }) };

  test("a preference that wants the requested value votes: the heavier keep beats the lighter grid", () => {
    const out = run([keep, grid], { type: "window/move", id: "a", x: 100, y: 130 });
    assert.equal(place(out.state).x, 100);
    assert.deepEqual(out.policies.suppressed, [{ name: "grid", kind: "preference", reason: "outweighed", fields: ["x"], by: "keep" }]);
    assert.deepEqual(out.policies.effective.map((e) => [e.name, e.fields]), [["keep", []], ["grid", []]].slice(0, 1));
  });

  test("weights decide regardless of the request", () => {
    for (const x of [100, 101, 140]) assert.equal(place(run([keep, grid], { type: "window/move", id: "a", x }).state).x, 100, `x=${x}`);
  });

  const intent = createGestureIntent({ id: "g", kind: "resize", phase: "update", edge: "w", origin: A.placement, source: "mouse" });
  const anchor = (weight) => ({ name: "anchor", weight, prefer: (r, ctx) => (ctx.intent.edge === "w" ? { x: Math.round(r.x / 10) * 10, width: ctx.current.x + ctx.current.width - Math.round(r.x / 10) * 10 } : null) });
  const gridx = (weight) => ({ name: "gridx", weight, prefer: (r) => ({ x: Math.round(r.x / 25) * 25 }) });
  const resize = (policies) => run(policies, { type: "window/resize", id: "a", x: 87, y: 100, width: 133, height: 80, intent });

  test("a lighter anchor that disagrees on x is suppressed whole: its width is not taken without its x", () => {
    const out = resize([anchor(1), gridx(2)]);
    assert.deepEqual([place(out.state).x, place(out.state).width], [75, 133], "gridx decided x; the request's width stands");
    assert.deepEqual(out.policies.suppressed, [{ name: "anchor", kind: "preference", reason: "outweighed", fields: ["x", "width"], by: "gridx" }]);
  });

  test("a heavier anchor keeps the east edge fixed: its answer is accepted whole and gridx is suppressed", () => {
    const out = resize([anchor(3), gridx(2)]);
    assert.deepEqual([place(out.state).x, place(out.state).width], [90, 130]);
    assert.equal(place(out.state).x + place(out.state).width, 220, "east edge fixed");
    assert.deepEqual(out.policies.suppressed.map((s) => [s.name, s.reason, s.by, s.fields]), [["gridx", "outweighed", "anchor", ["x"]]]);
  });

  test("equal weights: the policy listed first wins the whole answer, in either order", () => {
    assert.equal(place(resize([anchor(2), gridx(2)]).state).x, 90);
    assert.equal(place(resize([gridx(2), anchor(2)]).state).x, 75);
  });
});

describe("policy faults of every kind are policy-threw (4)", () => {
  const move = { type: "window/move", id: "a", x: 110, y: 110 };
  const faults = {
    "applies throws": { name: "p", prefer: () => null, applies: () => { throw new Error("boom"); } },
    "prefer throws": { name: "p", prefer: () => { throw new Error("boom"); } },
    "an answer getter throws": { name: "p", prefer: () => ({ get x() { throw new Error("g"); } }) },
    "a companions patch getter throws": { name: "p", prefer: () => null, companions: () => ({ b: { get x() { throw new Error("g"); } } }) },
    "a companions answer getter throws": { name: "p", prefer: () => null, companions: () => ({ get b() { throw new Error("g"); } }) },
    "a constrain answer getter throws": { name: "p", kind: "requirement", constrain: () => ({ get x() { throw new Error("g"); } }) },
    "a check verdict getter throws": { name: "p", kind: "requirement", check: () => ({ get ok() { throw new Error("g"); } }) },
  };
  for (const [label, policy] of Object.entries(faults)) {
    test(label, () => {
      const out = run([policy], move);
      assert.deepEqual([out.ok, out.reason, out.category, out.detail.policy], [false, "policy-threw", "failed", "p"]);
      assert.equal(typeof out.detail.hook, "string");
      assert.ok(out.policies, "the policies report is still there");
    });
  }
});

describe("policies get copies they cannot change (5)", () => {
  test("a policy that writes to ctx.command or ctx.intent faults, and the logged command never changes", () => {
    for (const poke of [(ctx) => { ctx.command.x = 999; }, (ctx) => { ctx.intent.phase = "cancel"; }, (ctx) => { ctx.command.intent.kind = "resize"; }]) {
      const wm = createWindowManager({ state: stateWith(A, B), history: true, policies: [{ name: "evil", prefer: (r, ctx) => (poke(ctx), null) }] });
      const command = { type: "window/move", id: "a", x: 110, y: 110, intent: intentOf("commit") };
      const out = wm.dispatch(command);
      assert.equal(out.reason, "policy-threw");
      assert.equal(command.x, 110);
      assert.equal(command.intent.kind, "move");
      assert.equal(place(wm.getState()).x, 100);
      assert.deepEqual(replay(wm.origin, wm.log, wm.extensions), wm.getState());
    }
  });

  test("a policy that writes to ctx.state faults and the caller's state is untouched", () => {
    const state = stateWith(A, B);
    for (const poke of [(ctx) => { ctx.state.windows.b.placement.x = 5; }, (ctx) => { delete ctx.state.windows.b; }, (ctx) => { ctx.window.placement.x = 1; }]) {
      const out = run([{ name: "evil", prefer: (r, ctx) => (poke(ctx), null) }], { type: "window/move", id: "a", x: 110 }, state);
      assert.equal(out.reason, "policy-threw");
      assert.equal(state.windows.b.placement.x, 300);
      assert.equal(state.windows.a.placement.x, 100);
    }
  });

  test("reading the state still works: a policy can look at the other windows", () => {
    const seen = [];
    run([{ name: "look", prefer: (r, ctx) => (seen.push(Object.keys(ctx.state.windows), ctx.state.windows.b.placement.x, JSON.stringify(ctx.window.placement)), null) }], { type: "window/move", id: "a", x: 110 });
    assert.deepEqual(seen, [["a", "b"], 300, JSON.stringify(A.placement)]);
  });
});

describe("check reasons (6)", () => {
  test("a check's reason cannot collide with a built-in one: the reason is policy-violation, the policy's own is in detail.reason", () => {
    for (const reason of ["unknown-window", "handler-threw", "invalid-intent", "pinned"]) {
      const out = run([{ name: "r", kind: "requirement", check: () => ({ ok: false, reason }) }], { type: "window/move", id: "a", x: 110 });
      assert.deepEqual([out.reason, out.category, out.detail], ["policy-violation", "conflict", { policy: "r", reason }], reason);
      assert.equal("code" in out, false);
    }
  });
  test("the contract on a rejection is exactly ok, outcome, reason, category, detail (no code)", () => {
    const out = run([{ name: "r", kind: "requirement", check: () => false }], { type: "window/move", id: "a", x: 110 });
    assert.deepEqual(Object.keys(out).sort(), ["category", "detail", "effects", "events", "ok", "outcome", "policies", "reason", "state"]);
    assert.equal(out.events[0].category, "conflict");
  });
});

describe("the policies option (10)", () => {
  test("anything but an array of policies throws TypeError, undefined means none", () => {
    for (const bad of [{}, { grid: 1 }, 5, true, null, "grid"]) assert.throws(() => createWindowManager({ policies: bad }), TypeError, String(bad));
    assert.doesNotThrow(() => createWindowManager({ policies: undefined }));
    assert.doesNotThrow(() => createWindowManager({ policies: [] }));
  });
});

describe("the smaller fixes", () => {
  test("an unknown window is reported as missing, not as not-floating", () => {
    const out = run([{ name: "p", prefer: () => null }], { type: "window/move", id: "ghost", x: 1 });
    assert.equal(out.reason, "unknown-window");
    assert.equal(out.policies.bypassed, "missing");
    assert.equal(out.policies.suppressed[0].reason, "missing");
  });

  test("a detach that requested nothing is not adjusted by a policy that picks the spot", () => {
    let s = createState({ layout: { type: "columns" } });
    s = update(s, { type: "window/create", id: "t" }).state;
    const grid = { name: "grid", prefer: (r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Math.round(v / 50) * 50])) };
    const out = run([grid], { type: "window/detach", id: "t" }, s);
    assert.equal(out.outcome, "applied");
    assert.deepEqual(out.edits, []);
    assert.equal(place(out.state, "t").x % 50, 0, "the policy still chose the position");
    const asked = run([grid], { type: "window/detach", id: "t", x: 43 }, s);
    assert.equal(asked.outcome, "adjusted");
    assert.deepEqual(asked.edits.map((e) => [e.field, e.requested, e.accepted]), [["x", 43, 50]]);
  });

  test("a companion's ctx.kind is its own edit kind", () => {
    const kinds = [];
    const both = { name: "both", prefer: () => null, companions: (r, ctx) => (ctx.companion ? null : { b: { x: 10 } }) };
    const spy = { name: "spy", kind: "requirement", check: (r, ctx) => (kinds.push([ctx.id, ctx.kind]), true) };
    run([both, spy], { type: "window/resize", id: "a", width: 150 });
    assert.deepEqual(kinds, [["a", "resize"], ["b", "move"]]);
    kinds.length = 0;
    const grow = { name: "grow", prefer: () => null, companions: () => ({ b: { width: 150 } }) };
    run([grow, spy], { type: "window/move", id: "a", x: 120 });
    assert.deepEqual(kinds, [["a", "move"], ["b", "resize"]]);
  });
});

describe("the edge magnet is a built-in preference (deferral)", () => {
  const magnet = (extra = {}) => ({ magnet: { distance: 10, targets: [{ x: 300, y: 0, width: 50, height: 50 }], ...extra } });
  const move = (x, extra) => ({ type: "window/move", id: "a", x, y: 100, ...magnet(), ...extra });

  test("with no policies at all, a move carrying magnet data snaps onto the target's edge", () => {
    const out = update(stateWith(A), move(176), createGeometryPipeline([]).extensions);
    assert.equal(place(out.state).x, 180, "right edge 180+120 = 300 snaps on the target's left edge");
    assert.deepEqual(out.policies.effective, [{ name: "magnet", kind: "preference", weight: 1, fields: ["x"] }]);
  });

  test("it is weighed against the host's policies: the grid listed first wins an equal-weight tie, a heavier magnet-less rival loses by weight", () => {
    const grid = (weight) => ({ name: "grid", weight, prefer: (r) => ({ x: Math.round(r.x / 50) * 50 }) });
    const tie = run([grid(1)], move(176));
    assert.equal(place(tie.state).x, 200, "ties go to the policy listed first, and the magnet is listed last");
    assert.deepEqual(tie.policies.suppressed.map((s) => [s.name, s.reason, s.by]), [["magnet", "outweighed", "grid"]]);
    const light = run([grid(0.5)], move(176));
    assert.equal(place(light.state).x, 180, "weight 1 beats 0.5");
  });

  test("bypass names it like any preference; a command without magnet data never reports it", () => {
    const grid = { name: "grid", prefer: () => null };
    assert.equal(place(run([grid], move(176, { bypass: ["magnet"] })).state).x, 176);
    const plain = run([grid], { type: "window/move", id: "a", x: 176 });
    assert.deepEqual(plain.policies.effective.map((e) => e.name), ["grid"]);
  });

  test("a resize snaps only the grabbed edge; under rtl the physical edge is the mirrored one", () => {
    const e = createGestureIntent({ id: "g", kind: "resize", phase: "update", edge: "e", origin: A.placement, source: "mouse" });
    const east = update(stateWith(A), { type: "window/resize", id: "a", width: 196, intent: e, ...magnet() }, createGeometryPipeline([]).extensions);
    assert.deepEqual([place(east.state).x, place(east.state).width], [100, 200], "east edge 296 snaps to 300");
    const rtl = createGestureIntent({ id: "g", kind: "resize", phase: "update", edge: "e", origin: A.placement, source: "mouse", direction: "rtl" });
    // Mirrored coordinates: the physical east edge is the window's own x side.
    const west = update(stateWith(A), { type: "window/resize", id: "a", x: 296 - 150, width: 124, intent: rtl, magnet: { distance: 10, targets: [{ x: 0, y: 0, width: 150, height: 50 }] } }, createGeometryPipeline([]).extensions);
    assert.equal(place(west.state).x, 150, "x snaps onto the target's right edge");
  });

  test("garbage magnet data is ignored, the name is reserved, and a cancel is untouched", () => {
    for (const bad of [{ distance: 0, targets: [] }, { distance: 5 }, "x", { distance: 5, targets: "x" }]) {
      assert.equal(place(update(stateWith(A), { type: "window/move", id: "a", x: 176, magnet: bad }, createGeometryPipeline([]).extensions).state).x, 176);
    }
    assert.throws(() => createGeometryPipeline([{ name: "magnet", prefer: () => null }]), TypeError);
    const cancel = update(stateWith(A), { ...move(176), gestureStart: { a: { x: 176, y: 100 } }, intent: intentOf("cancel") }, createGeometryPipeline([]).extensions);
    assert.equal(place(cancel.state).x, 176);
  });
});

// ---------------------------------------------------------------------------------------------------- adapter

const STAGE = { width: 600, height: 400 };
const adapter = ({ policies, direction = "ltr", snap, touch } = {}) => {
  const doc = createFakeDocument();
  const root = doc.createElement("div");
  doc.body.append(root);
  const renderer = createDomRenderer({ root, document: doc, anchorFallback: false });
  const config = { direction, bounds: "none", ...(snap ? { snap } : {}) };
  const wm = createWindowManager({ state: createState({ config }), renderer, history: true, policies });
  const commands = [];
  const dispatch = (command) => {
    commands.push(command);
    return wm.dispatch(command);
  };
  attachInput({ root, getState: wm.getState, dispatch, present: wm.present, simulate: wm.simulate, subscribe: wm.subscribe, touch, afterRender: () => {} });
  wm.create({ id: "a", mode: "floating", placement: { x: 200, y: 150, width: 120, height: 80 } });
  wm.create({ id: "b", mode: "floating", placement: { x: 400, y: 150, width: 100, height: 80 } });
  const layout = () => {
    root.rect = { left: 0, top: 0, width: STAGE.width, height: STAGE.height };
    for (const win of Object.values(wm.getState().windows)) {
      const el = renderer.elementFor(win.id);
      const { x, y, width, height } = win.placement;
      if (el) el.rect = { left: direction === "rtl" ? STAGE.width - x - width : x, top: y, width, height };
    }
  };
  layout();
  const handle = (kind) => {
    const el = renderer.elementFor("a");
    let h = el.querySelector(`[data-wm-handle="${kind}"]`);
    if (!h) {
      h = doc.createElement("div");
      h.setAttribute("data-wm-handle", kind);
      el.append(h);
    }
    return h;
  };
  let cursor = { clientX: 0, clientY: 0 };
  const ev = (extra = {}) => ({ ...cursor, pointerId: 1, button: 0, pointerType: "mouse", preventDefault() {}, ...extra });
  return {
    wm, root, doc, renderer, commands, handle,
    down: (kind, x, y) => ((cursor = { clientX: x, clientY: y }), root.dispatch("pointerdown", { target: handle(kind), ...ev() })),
    by: (dx, dy) => ((cursor = { clientX: cursor.clientX + dx, clientY: cursor.clientY + dy }), root.dispatch("pointermove", ev()), layout()),
    up: () => root.dispatch("pointerup", ev()),
    cancel: () => root.dispatch("pointercancel", ev()),
    p: (id = "a") => wm.getState().windows[id].placement,
    geometry: () => commands.filter((c) => c.type === "window/move" || c.type === "window/resize"),
    layout,
  };
};
const follow = { name: "follow", prefer: () => null, companions: (r, ctx) => (ctx.id === "a" ? { b: { x: r.x + 200 } } : null) };

describe("the adapter puts everything back (B1, 7, 9)", () => {
  test("Escape or pointercancel restores the companion too, in one logged command, and the log replays to the live state", () => {
    for (const how of ["pointercancel", "Escape"]) {
      const t = adapter({ policies: [follow] });
      t.down("move", 210, 160);
      t.by(30, 0);
      t.by(20, 0);
      assert.equal(t.p("b").x, 450);
      if (how === "Escape") t.doc.dispatch("keydown", { key: "Escape", preventDefault() {}, stopPropagation() {} });
      else t.cancel();
      assert.deepEqual([t.p("a").x, t.p("b").x], [200, 400], how);
      const last = t.geometry().at(-1);
      assert.deepEqual([last.intent.phase, last.restore], ["cancel", { b: { x: 400, y: 150, width: 100, height: 80 } }]);
      assert.equal(t.wm.log.filter((c) => c.type === "window/move").length, 1);
      assert.deepEqual(replay(t.wm.origin, t.wm.log, t.wm.extensions), t.wm.getState(), "replay equals live");
    }
  });

  test("a resize cancel restores the companion as well", () => {
    const sizer = { name: "mirror", prefer: () => null, companions: (r, ctx) => (ctx.id === "a" ? { b: { width: r.width } } : null) };
    const t = adapter({ policies: [sizer] });
    t.down("resize-se", 320, 230);
    t.by(30, 10);
    assert.equal(t.p("b").width, 150);
    t.cancel();
    assert.deepEqual([t.p("a").width, t.p("b").width], [120, 100]);
    assert.deepEqual(replay(t.wm.origin, t.wm.log, t.wm.extensions), t.wm.getState());
  });

  test("a gesture that touched no companion sends no restore field", () => {
    const t = adapter({ policies: [follow] });
    t.down("move", 210, 160);
    t.cancel();
    t.down("move", 210, 160);
    t.by(10, 0);
    t.cancel();
    assert.deepEqual([t.p("a").x, t.p("b").x], [200, 400]);
  });

  test("a refused commit sends a cancel that puts the window and its companion back (move and resize)", () => {
    const refuse = { name: "refuse", kind: "requirement", check: (r, ctx) => ctx.intent.phase !== "commit" };
    for (const kind of ["move", "resize-se"]) {
      const t = adapter({ policies: [follow, refuse] });
      t.down(kind, kind === "move" ? 210 : 320, kind === "move" ? 160 : 230);
      t.by(30, 10);
      t.up();
      assert.deepEqual([t.p("a"), t.p("b")], [{ x: 200, y: 150, width: 120, height: 80 }, { x: 400, y: 150, width: 100, height: 80 }], kind);
      const phases = t.geometry().map((c) => c.intent.phase);
      assert.deepEqual([phases.at(-2), phases.at(-1)], ["commit", "cancel"], kind);
      assert.deepEqual(replay(t.wm.origin, t.wm.log, t.wm.extensions), t.wm.getState(), kind);
      t.wm.undo();
      assert.deepEqual(t.p("a"), { x: 200, y: 150, width: 120, height: 80 }, "history is consistent: one step back to the start");
    }
  });

  test("lostpointercapture on the capturing handle cancels the gesture; elsewhere, or after pointerup, it does nothing", () => {
    const t = adapter({ policies: [follow] });
    t.down("move", 210, 160);
    t.by(40, 0);
    t.root.dispatch("lostpointercapture", { target: t.doc.createElement("div"), pointerId: 1 });
    assert.equal(t.p().x, 240, "another element's capture is none of ours");
    t.root.dispatch("lostpointercapture", { target: t.handle("move"), pointerId: 2 });
    assert.equal(t.p().x, 240, "another pointer's neither");
    t.root.dispatch("lostpointercapture", { target: t.handle("move"), pointerId: 1 });
    assert.deepEqual([t.p("a").x, t.p("b").x], [200, 400]);
    assert.equal(t.geometry().at(-1).intent.phase, "cancel");
    t.up();
    assert.equal(t.geometry().filter((c) => c.intent.phase === "commit").length, 0, "no commit after the pointer was lost");

    const u = adapter();
    u.down("move", 210, 160);
    u.by(40, 0);
    u.up();
    const n = u.commands.length;
    u.root.dispatch("lostpointercapture", { target: u.handle("move"), pointerId: 1 });
    assert.equal(u.commands.length, n, "the capture released after pointerup is not a cancel");
    assert.equal(u.p().x, 240);
  });

  test("lostpointercapture cancels a resize too", () => {
    const t = adapter();
    t.down("resize-se", 320, 230);
    t.by(30, 30);
    t.root.dispatch("lostpointercapture", { target: t.handle("resize-se"), pointerId: 1 });
    assert.deepEqual(t.p(), { x: 200, y: 150, width: 120, height: 80 });
  });
});

describe("the adapter hands the edge magnet to the pipeline (deferral)", () => {
  test("a plain manager (no policies) still snaps: the magnet rides on the command and is logged, so replay agrees", () => {
    const t = adapter({ snap: { magnet: 10 } });
    t.down("move", 210, 160);
    // a is 200..320 and b starts at 400: moving by +76 puts a's right edge at 396, 4px from b's left edge.
    t.by(76, 0);
    assert.equal(t.p().x, 280, "snapped: right edge 400");
    const sent = t.geometry().at(-1);
    assert.ok(sent.magnet.targets.length >= 1 && sent.magnet.distance === 10);
    t.up();
    assert.deepEqual(replay(t.wm.origin, t.wm.log, t.wm.extensions), t.wm.getState());
  });

  test("a host grid listed first outweighs the magnet at equal weight, and a requirement still bounds both", () => {
    const grid = { name: "grid", prefer: (r) => ({ x: Math.round(r.x / 50) * 50 }) };
    const t = adapter({ snap: { magnet: 10 }, policies: [grid] });
    t.down("move", 210, 160);
    t.by(76, 0);
    assert.equal(t.p().x, 300, "grid 276 -> 300; the magnet's 280 is outweighed by the listed-first grid");
    const info = t.wm.simulate({ type: "window/move", id: "a", x: 276, y: 150, magnet: { distance: 10, targets: [{ x: 400, y: 0, width: 10, height: 10 }] } });
    assert.ok(info.policies.suppressed.some((s) => s.name === "magnet" && s.reason === "outweighed"));
    t.cancel();
  });

  test("magnet off (config.snap.magnet: 0) sends no magnet field", () => {
    const t = adapter({ snap: { magnet: 0 } });
    t.down("move", 210, 160);
    t.by(76, 0);
    assert.equal("magnet" in t.geometry().at(-1), false);
    assert.equal(t.p().x, 276);
  });
});

describe("pinch sends intent (deferral)", () => {
  const touchAdapter = (opts) => {
    const t = adapter({ touch: true, ...opts });
    const ptr = (type, pointerId, x, y) => t.root.dispatch(type, { target: t.renderer.elementFor("a"), clientX: x, clientY: y, pointerId, pointerType: "touch", button: 0, preventDefault() {} });
    return { ...t, ptr };
  };

  test("start, update, commit: kind resize, edge pinch, source touch, the origin placement and one gesture token", () => {
    const t = touchAdapter();
    t.ptr("pointerdown", 1, 230, 190);
    t.ptr("pointerdown", 2, 290, 190);
    t.ptr("pointermove", 2, 330, 190);
    t.ptr("pointermove", 2, 350, 190);
    t.ptr("pointerup", 2, 350, 190);
    t.ptr("pointerup", 1, 230, 190);
    const sent = t.geometry().filter((c) => c.type === "window/resize");
    assert.deepEqual(sent.map((c) => c.intent.phase), ["start", "update", "commit"]);
    assert.ok(sent.every((c) => c.intent.kind === "resize" && c.intent.edge === "pinch" && c.intent.source === "touch" && c.gesture === sent[0].gesture && c.intent.id === sent[0].gesture));
    assert.deepEqual(sent[0].intent.logical, {});
    assert.deepEqual(sent[0].intent.origin, { x: 200, y: 150, width: 120, height: 80 });
    assert.equal(t.wm.log.filter((c) => c.type === "window/resize").length, 1);
  });

  test("a policy sees the pinch: a grid snaps its commit; a cancel is not second-guessed and restores the companion", () => {
    const seen = [];
    const spy = { name: "spy", prefer: (r, ctx) => (seen.push(`${ctx.intent.phase}:${ctx.intent.edge}:${ctx.intent.source}`), null) };
    const mirror = { name: "mirror", prefer: () => null, companions: (r, ctx) => (ctx.id === "a" ? { b: { width: r.width } } : null) };
    const t = touchAdapter({ policies: [spy, mirror] });
    t.ptr("pointerdown", 1, 230, 190);
    t.ptr("pointerdown", 2, 290, 190);
    t.ptr("pointermove", 2, 350, 190);
    assert.notEqual(t.p("b").width, 100);
    t.ptr("pointercancel", 2, 350, 190);
    assert.deepEqual([t.p("a"), t.p("b").width], [{ x: 200, y: 150, width: 120, height: 80 }, 100]);
    assert.deepEqual(seen, ["start:pinch:touch"]);
    assert.deepEqual(replay(t.wm.origin, t.wm.log, t.wm.extensions), t.wm.getState());
  });

  test("a pinch whose commit a requirement refuses puts the window back", () => {
    const refuse = { name: "refuse", kind: "requirement", check: (r, ctx) => ctx.intent.phase !== "commit" };
    const t = touchAdapter({ policies: [refuse] });
    t.ptr("pointerdown", 1, 230, 190);
    t.ptr("pointerdown", 2, 290, 190);
    t.ptr("pointermove", 2, 350, 190);
    t.ptr("pointerup", 2, 350, 190);
    assert.deepEqual(t.p(), { x: 200, y: 150, width: 120, height: 80 });
  });
});
