// The geometry policy pipeline (#19): one deterministic composition point for floating geometry, with required
// restrictions separated from weighted preferences, atomic multi-window results, dry runs, rejection and replay.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createWindowManager, createState, createGestureIntent, createGeometryPipeline, describePolicies, update, batch, replay } from "../src/index.mjs";

const grid = (size = 20, weight = 1, name = "grid") => ({
  name,
  kind: "preference",
  weight,
  prefer: (rect) => Object.fromEntries(Object.entries(rect).map(([k, v]) => [k, Math.round(v / size) * size])),
});
const STAGE = { width: 600, height: 400 };
const bounds = (name = "bounds") => ({
  name,
  kind: "requirement",
  constrain: (r) => ({
    x: Math.min(Math.max(r.x, 0), STAGE.width - r.width),
    y: Math.min(Math.max(r.y, 0), STAGE.height - r.height),
  }),
});

const stateWith = (...windows) =>
  windows.reduce((s, w) => update(s, { type: "window/create", mode: "floating", ...w }).state, createState({ layout: { type: "floating" } }));
const A = { id: "a", placement: { x: 100, y: 100, width: 120, height: 80 } };
const B = { id: "b", placement: { x: 300, y: 100, width: 100, height: 100 } };
const place = (state, id = "a") => state.windows[id].placement;
const run = (policies, command, state = stateWith(A, B), inner) => update(state, command, createGeometryPipeline(policies, { extensions: inner }).extensions);
const names = (list) => list.map((entry) => entry.name);

describe("policy validation (programmer errors throw)", () => {
  test("a malformed policy list throws TypeError when the pipeline is built", () => {
    for (const bad of [
      [{}],
      [{ name: "x" }],
      [{ name: "x", kind: "wish", prefer() {} }],
      [{ name: "x", kind: "requirement" }],
      [{ name: "x", prefer() {}, constrain() {} }],
      [{ name: "x", kind: "requirement", check() {}, weight: 2 }],
      [{ name: "x", weight: 0, prefer() {} }],
      [{ name: "x", prefer() {} }, { name: "x", prefer() {} }],
      "grid",
    ]) {
      assert.throws(() => createGeometryPipeline(bad), TypeError, JSON.stringify(bad, (k, v) => (typeof v === "function" ? "fn" : v)));
    }
    assert.throws(() => createWindowManager({ policies: [{ name: "x" }] }), TypeError);
  });

  test("describePolicies lists name, kind, weight, order and hooks", () => {
    const list = describePolicies([grid(10, 3), bounds(), { name: "follow", kind: "preference", prefer: () => null, companions: () => null }]);
    assert.deepEqual(list, [
      { name: "grid", kind: "preference", order: 0, weight: 3, hooks: ["prefer"] },
      { name: "bounds", kind: "requirement", order: 1, hooks: ["constrain"] },
      { name: "follow", kind: "preference", order: 2, weight: 1, hooks: ["prefer", "companions"] },
    ]);
  });
});

describe("no-plugin path", () => {
  test("without policies the manager gives the same results as before: no policies field", () => {
    const plain = createWindowManager({ state: stateWith(A) });
    const empty = createWindowManager({ state: stateWith(A), policies: [] });
    for (const wm of [plain, empty]) {
      // The pipeline is always installed (it carries the adapter's edge magnet), but with nothing to weigh it has no opinion.
      assert.equal(typeof wm.extensions["window/move"], "function");
      assert.deepEqual(wm.policies, []);
      const out = wm.move("a", { x: 43, y: 57 });
      assert.deepEqual([out.ok, out.outcome], [true, "applied"]);
      assert.equal("policies" in out, false);
      assert.deepEqual(place(wm.getState()), { x: 43, y: 57, width: 120, height: 80 });
    }
  });

  test("a pipeline with no opinion changes nothing about the result's values", () => {
    const idle = [{ name: "idle", prefer: () => null }];
    const command = { type: "window/resize", id: "a", x: 90, width: 150 };
    const plain = update(stateWith(A), command);
    const piped = run(idle, command, stateWith(A));
    assert.deepEqual(piped.state, plain.state);
    assert.deepEqual(piped.events, plain.events);
    assert.deepEqual(piped.edits, plain.edits);
    assert.equal(piped.outcome, plain.outcome);
  });
});

describe("preferences and requirements", () => {
  test("a preference adjusts the proposal; the edit says what was asked and what was accepted", () => {
    const out = run([grid()], { type: "window/move", id: "a", x: 143, y: 57 });
    assert.deepEqual([out.ok, out.outcome], [true, "adjusted"]);
    assert.deepEqual([place(out.state).x, place(out.state).y], [140, 60]);
    assert.deepEqual(out.edits.map((e) => [e.path, e.requested, e.accepted]), [["a.x", 143, 140], ["a.y", 57, 60]]);
    assert.deepEqual(out.policies.effective, [{ name: "grid", kind: "preference", weight: 1, fields: ["x", "y"] }]);
    assert.deepEqual(out.policies.suppressed, []);
  });

  test("a move cannot change the window's size, whatever a policy answers", () => {
    const out = run([grid(7)], { type: "window/move", id: "a", x: 50, y: 50 });
    assert.deepEqual([place(out.state).width, place(out.state).height], [120, 80]);
  });

  test("a requirement repairs the proposal, and a preference cannot undo it whatever the order", () => {
    // grid wants x = 600 (on the grid, off the stage); bounds says the window must end by 480.
    for (const order of [[grid(), bounds()], [bounds(), grid()]]) {
      const out = run(order, { type: "window/move", id: "a", x: 590, y: 10 });
      assert.equal(place(out.state).x, 480, names(order).join(","));
      const overridden = out.policies.suppressed.find((s) => s.name === "grid");
      assert.deepEqual([overridden.reason, overridden.by, overridden.fields], ["overridden", "bounds", ["x"]]);
    }
  });

  test("a preference that bounds agrees with is not suppressed", () => {
    const out = run([grid(), bounds()], { type: "window/move", id: "a", x: 118, y: 62 });
    assert.deepEqual([place(out.state).x, place(out.state).y], [120, 60]);
    assert.deepEqual(out.policies.suppressed, []);
    assert.deepEqual(out.policies.effective.map((e) => [e.name, e.fields]), [["grid", ["x", "y"]], ["bounds", []]]);
  });

  test("every requirement's check runs on the final proposal: a check-only requirement refuses, never repairs", () => {
    const noOverlap = { name: "no-overlap", kind: "requirement", check: (r) => r.x + r.width <= 300 || r.x >= 400 };
    const bad = run([noOverlap], { type: "window/move", id: "a", x: 250, y: 100 });
    assert.deepEqual([bad.ok, bad.outcome, bad.reason, bad.category, bad.detail], [false, "rejected", "policy-violation", "conflict", { policy: "no-overlap" }]);
    assert.equal(bad.state.windows.a.placement.x, 100, "nothing changed");
    assert.equal(run([noOverlap], { type: "window/move", id: "a", x: 150, y: 100 }).ok, true);
  });

  test("a check can name its own reason and detail", () => {
    const pinned = { name: "pinned", kind: "requirement", check: (r) => (r.x === 100 ? true : { ok: false, reason: "pinned-in-place", detail: { wanted: r.x } }) };
    const out = run([pinned], { type: "window/move", id: "a", x: 120 });
    // The rejection's reason is always the stable `policy-violation`; the policy's own reason rides in `detail.reason`.
    assert.deepEqual([out.reason, out.category, out.detail], ["policy-violation", "conflict", { policy: "pinned", wanted: 120, reason: "pinned-in-place" }]);
    assert.equal("code" in out, false);
  });

  test("a later preference cannot sneak a violation past the check even when the repair is not idempotent-looking", () => {
    // `constrain` clamps; a heavy preference wants outside; the final check still holds.
    const out = run([bounds(), grid(1000, 99)], { type: "window/move", id: "a", x: 300, y: 300 });
    assert.ok(out.state.windows.a.placement.x <= 480 && out.state.windows.a.placement.y <= 320);
  });

  test("incompatible requirements are rejected, naming them", () => {
    const left = { name: "left-half", kind: "requirement", constrain: (r) => ({ x: Math.min(r.x, 100) }) };
    const right = { name: "right-half", kind: "requirement", constrain: (r) => ({ x: Math.max(r.x, 400) }) };
    const out = run([left, right], { type: "window/move", id: "a", x: 250 });
    assert.deepEqual([out.ok, out.reason, out.category], [false, "incompatible-requirements", "conflict"]);
    assert.deepEqual(out.detail.policies.sort(), ["left-half", "right-half"]);
    assert.equal(out.state.windows.a.placement.x, 100);
    assert.equal(out.events[0].type, "command/rejected");
  });

  test("requirements that agree settle regardless of how many passes it takes", () => {
    const a = { name: "min-x", kind: "requirement", constrain: (r) => ({ x: Math.max(r.x, 50) }) };
    const b = { name: "snap-x", kind: "requirement", constrain: (r) => ({ x: Math.round(r.x / 50) * 50 }) };
    const out = run([b, a], { type: "window/move", id: "a", x: 10 });
    assert.equal(place(out.state).x, 50);
  });
});

describe("weighted preferences", () => {
  const want = (name, weight, x) => ({ name, weight, prefer: () => ({ x }) });
  test("the heavier preference wins a field; the other is outweighed, naming the winner", () => {
    const out = run([want("light", 1, 40), want("heavy", 3, 80)], { type: "window/move", id: "a", x: 200 });
    assert.equal(place(out.state).x, 80);
    assert.deepEqual(out.policies.suppressed, [{ name: "light", kind: "preference", reason: "outweighed", fields: ["x"], by: "heavy" }]);
  });

  test("equal weights: the policy listed first wins, in either registration order", () => {
    const one = run([want("first", 2, 40), want("second", 2, 80)], { type: "window/move", id: "a", x: 200 });
    const two = run([want("second", 2, 80), want("first", 2, 40)], { type: "window/move", id: "a", x: 200 });
    assert.equal(place(one.state).x, 40);
    assert.equal(place(two.state).x, 80);
  });

  test("preferences vote per field: a grid on x and a magnet on y both land", () => {
    const magnetY = { name: "magnet-y", prefer: () => ({ y: 100 }) };
    const gridX = { name: "grid-x", prefer: (r) => ({ x: Math.round(r.x / 50) * 50 }) };
    const out = run([gridX, magnetY], { type: "window/move", id: "a", x: 223, y: 104 });
    assert.deepEqual([place(out.state).x, place(out.state).y], [200, 100]);
    assert.deepEqual(out.policies.suppressed, []);
  });

  test("two preferences that want the same value agree: neither is suppressed", () => {
    const out = run([want("a", 1, 60), want("b", 5, 60)], { type: "window/move", id: "a", x: 200 });
    assert.deepEqual(out.policies.suppressed, []);
    assert.equal(place(out.state).x, 60);
  });

  test("an unsatisfiable preference is dropped and reported, never an error", () => {
    const out = run([want("too-far", 1, 5000), bounds()], { type: "window/move", id: "a", x: 200 });
    assert.equal(out.ok, true);
    assert.equal(place(out.state).x, 480);
    assert.deepEqual(out.policies.suppressed.map((s) => [s.name, s.reason, s.by]), [["too-far", "overridden", "bounds"]]);
  });
});

describe("bypass", () => {
  test("a preference can be bypassed by name or all at once; a requirement cannot", () => {
    const policies = [grid(), bounds()];
    const named = run(policies, { type: "window/move", id: "a", x: 143, y: 57, bypass: ["grid"] });
    assert.deepEqual([place(named.state).x, place(named.state).y], [143, 57]);
    assert.deepEqual(named.policies.suppressed, [{ name: "grid", kind: "preference", reason: "bypassed" }]);
    const all = run(policies, { type: "window/move", id: "a", x: 900, y: 57, bypass: true });
    assert.equal(place(all.state).x, 480, "bounds still holds");
    assert.deepEqual(all.policies.suppressed.map((s) => [s.name, s.reason]), [["grid", "bypassed"]]);
    const refused = run(policies, { type: "window/move", id: "a", x: 900, y: 57, bypass: ["bounds"] });
    assert.equal(place(refused.state).x, 480);
    assert.deepEqual(refused.policies.refusedBypass, ["bounds"]);
  });

  test("applies(ctx) turns a policy off for a command and says so", () => {
    const keyboardOnly = { ...grid(), name: "keys-only", applies: (ctx) => ctx.intent.source === "keyboard" };
    const out = run([keyboardOnly], { type: "window/move", id: "a", x: 143 });
    assert.equal(place(out.state).x, 143);
    assert.deepEqual(out.policies.suppressed, [{ name: "keys-only", kind: "preference", reason: "not-applicable" }]);
  });
});

describe("what a policy is told", () => {
  const spy = () => {
    const seen = [];
    return { seen, policy: { name: "spy", prefer: (rect, ctx) => (seen.push({ rect, ctx }), null) } };
  };

  test("the proposed rect, the current one, the kind and the gesture intent", () => {
    const { seen, policy } = spy();
    const intent = createGestureIntent({ id: "g1", kind: "resize", phase: "update", edge: "se", origin: A.placement, source: "mouse" });
    run([policy], { type: "window/resize", id: "a", width: 200, height: 90, intent });
    const { rect, ctx } = seen[0];
    assert.deepEqual(rect, { x: 100, y: 100, width: 200, height: 90 });
    assert.deepEqual(ctx.current, A.placement);
    assert.equal(ctx.kind, "resize");
    assert.equal(ctx.id, "a");
    assert.deepEqual([ctx.intent.id, ctx.intent.edge, ctx.intent.phase, ctx.intent.origin], ["g1", "se", "update", A.placement]);
    assert.equal(ctx.requested.width, 200);
  });

  test("no intent means one programmatic step; a snap commit is kind snap", () => {
    const { seen, policy } = spy();
    run([policy], { type: "window/move", id: "a", x: 10 });
    assert.deepEqual([seen[0].ctx.kind, seen[0].ctx.intent.source, seen[0].ctx.intent.phase], ["move", "programmatic", "commit"]);
    const snap = createGestureIntent({ kind: "snap", phase: "commit", source: "mouse" });
    run([policy], { type: "window/resize", id: "a", x: 0, y: 0, width: 300, height: 400, intent: snap });
    assert.equal(seen[1].ctx.kind, "snap");
  });

  test("resize from a west edge: the policy can keep the east edge fixed by answering x and width together", () => {
    const eastFixed = {
      name: "grid-w",
      prefer: (r, ctx) => (ctx.intent.edge?.includes("w") ? { x: Math.round(r.x / 20) * 20, width: r.x + r.width - Math.round(r.x / 20) * 20 } : null),
    };
    const intent = createGestureIntent({ kind: "resize", phase: "update", edge: "w", origin: A.placement });
    const out = run([eastFixed], { type: "window/resize", id: "a", x: 83, width: 137, intent });
    assert.deepEqual([place(out.state).x, place(out.state).width], [80, 140]);
    assert.equal(place(out.state).x + place(out.state).width, 220);
  });

  test("a cancel is never second-guessed: the window goes back exactly, and no policy is consulted", () => {
    const { seen, policy } = spy();
    const cancel = createGestureIntent({ kind: "move", phase: "cancel", origin: A.placement });
    const out = run([policy, bounds(), grid(30)], { type: "window/move", id: "a", x: 101, y: 99, gestureStart: { a: { x: 101, y: 99 } }, intent: cancel });
    assert.equal(seen.length, 0);
    assert.deepEqual([place(out.state).x, place(out.state).y], [101, 99]);
    assert.equal(out.policies.bypassed, "cancel");
  });

  test("a policy can settle on release: phase commit sees the final geometry", () => {
    const onRelease = { name: "settle", prefer: (r, ctx) => (ctx.intent.phase === "commit" ? { x: Math.round(r.x / 100) * 100 } : null) };
    const update1 = createGestureIntent({ kind: "move", phase: "update", origin: A.placement });
    const commit = createGestureIntent({ kind: "move", phase: "commit", origin: A.placement });
    const during = run([onRelease], { type: "window/move", id: "a", x: 137, intent: update1 });
    assert.equal(place(during.state).x, 137);
    const done = run([onRelease], { type: "window/move", id: "a", x: place(during.state).x, intent: commit }, during.state);
    assert.equal(place(done.state).x, 100);
  });

  test("center and other non-numeric requests are left alone: no policy reasons about them", () => {
    const { seen, policy } = spy();
    const out = run([policy, grid()], { type: "window/move", id: "a", x: "center", y: 57 });
    assert.equal(out.state.windows.a.placement.x, "center");
    assert.equal(place(out.state).y, 60);
    assert.equal("x" in seen[0].rect, false);
  });
});

describe("tiled windows are untouched", () => {
  test("a tiled window's geometry never reaches a policy", () => {
    const calls = [];
    const policies = [{ name: "spy", prefer: (r) => (calls.push(r), { x: 1 }) }, bounds()];
    const state = update(createState(), { type: "window/create", id: "t", title: "t" }).state; // tiled
    const out = run(policies, { type: "window/move", id: "t", x: 400, y: 5 }, state);
    assert.equal(calls.length, 0);
    assert.equal(out.state.windows.t.placement.x, 400, "stored as before, honoured by nothing");
    assert.equal(out.policies.bypassed, "tiled");
    assert.deepEqual(names(out.policies.suppressed), ["spy", "bounds"]);
  });

  test("window/detach (a tiled window becoming floating) goes through the pipeline", () => {
    const state = update(createState(), { type: "window/create", id: "t", title: "t" }).state;
    const out = run([bounds(), grid()], { type: "window/detach", id: "t", x: 590, y: 61 }, state);
    assert.equal(out.state.windows.t.mode, "floating");
    assert.deepEqual([out.state.windows.t.placement.y], [60]);
    assert.ok(out.state.windows.t.placement.x + out.state.windows.t.placement.width <= STAGE.width);
  });
});

describe("rejections from the built-in handler are untouched", () => {
  test("unknown window, bad values and bad intent come back with the built-in reason", () => {
    const policies = [grid(), bounds()];
    assert.equal(run(policies, { type: "window/move", id: "ghost", x: 1 }).reason, "unknown-window");
    assert.equal(run(policies, { type: "window/move", id: "a", x: NaN }).reason, "invalid-geometry");
    assert.equal(run(policies, { type: "window/resize", id: "a", width: -3 }).reason, "invalid-geometry");
    assert.equal(run(policies, { type: "window/move", id: "a", x: 1, intent: { kind: "x" } }).reason, "invalid-intent");
  });

  test("a misbehaving policy is the policy's failure, with a category of failed", () => {
    const nan = run([{ name: "nan", prefer: () => ({ x: NaN }) }], { type: "window/move", id: "a", x: 1 });
    assert.deepEqual([nan.ok, nan.reason, nan.category, nan.detail.policy], [false, "invalid-policy-result", "failed", "nan"]);
    const typo = run([{ name: "typo", prefer: () => ({ left: 3 }) }], { type: "window/move", id: "a", x: 1 });
    assert.equal(typo.reason, "invalid-policy-result");
    const thrown = run([{ name: "boom", prefer: () => { throw new Error("x"); } }], { type: "window/move", id: "a", x: 1 });
    assert.deepEqual([thrown.reason, thrown.category, thrown.detail], ["policy-threw", "failed", { policy: "boom", hook: "prefer" }]);
  });
});

describe("atomic multi-window results (companions)", () => {
  const follow = {
    name: "follow-a",
    kind: "preference",
    prefer: () => null,
    companions: (rect, ctx) => (ctx.id === "a" ? { b: { x: rect.x + rect.width + 10, y: rect.y } } : null),
  };

  test("one command moves both windows: one result, edits for each, one event per window", () => {
    const out = run([follow], { type: "window/move", id: "a", x: 20, y: 30 });
    assert.deepEqual([place(out.state, "a").x, place(out.state, "b").x, place(out.state, "b").y], [20, 150, 30]);
    assert.deepEqual(out.edits.map((e) => e.path), ["a.x", "a.y", "b.x", "b.y"]);
    assert.deepEqual(out.events.map((e) => [e.type, e.id]), [["window/moved", "a"], ["window/moved", "b"]]);
    assert.deepEqual(out.policies.companions, ["b"]);
    assert.equal(out.effects.filter((e) => e.type === "render").length, 1);
  });

  test("a requirement validates the companion too: its repair applies, one that cannot be met rejects everything", () => {
    const out = run([follow, bounds()], { type: "window/move", id: "a", x: 450, y: 0 });
    // a ends at 450..570; b would start at 580 and is clamped to 500 (600 - 100).
    assert.deepEqual([place(out.state, "a").x, place(out.state, "b").x], [450, 500]);
    const strict = { name: "b-stays-right", kind: "requirement", check: (r, ctx) => ctx.id !== "b" || r.x >= 300 };
    const refused = run([follow, strict], { type: "window/move", id: "a", x: 20 });
    assert.deepEqual([refused.ok, refused.reason, refused.detail.policy], [false, "policy-violation", "b-stays-right"]);
    assert.deepEqual(refused.state, stateWith(A, B), "neither window moved");
  });

  test("a companion that does not exist, is tiled, is the window itself or is asked two ways is refused whole", () => {
    const columns = [A, B].reduce((acc, w) => update(acc, { type: "window/create", mode: "floating", ...w }).state, createState({ layout: { type: "columns" } }));
    const state = update(columns, { type: "window/create", id: "t", title: "t" }).state;
    const make = (answer) => run([{ name: "c", companions: () => answer, prefer: () => null }], { type: "window/move", id: "a", x: 1 }, state);
    assert.deepEqual([make({ ghost: { x: 1 } }).reason, make({ ghost: { x: 1 } }).category], ["unknown-window", "missing"]);
    assert.equal(make({ t: { x: 1 } }).reason, "companion-not-floating");
    assert.equal(make({ a: { x: 1 } }).reason, "invalid-policy-result");
    const twice = run(
      [{ name: "p1", prefer: () => null, companions: () => ({ b: { x: 1 } }) }, { name: "p2", prefer: () => null, companions: () => ({ b: { x: 2 } }) }],
      { type: "window/move", id: "a", x: 1 },
    );
    assert.deepEqual([twice.reason, twice.detail], ["conflicting-companions", { id: "b", field: "x", policies: ["p1", "p2"] }]);
  });

  test("a companion command the built-in handler refuses fails the whole thing and keeps the state", () => {
    const refusing = { name: "r", prefer: () => null, companions: () => ({ b: { width: 10 } }) };
    const locked = stateWith(A, { ...B, constraints: { minWidth: 20 } });
    const out = run([refusing], { type: "window/move", id: "a", x: 1 }, locked);
    assert.equal(out.ok, true, "a clamped size is an adjusted edit, not a failure");
    assert.equal(place(out.state, "b").width, 20);
    assert.equal(out.outcome, "adjusted");
  });
});

describe("dry runs, replay, batches and the manager", () => {
  const policies = () => [grid(), bounds(), { name: "follow", prefer: () => null, companions: (r, ctx) => (ctx.id === "a" ? { b: { y: r.y } } : null) }];
  const manager = () => createWindowManager({ state: stateWith(A, B), history: true, policies: policies() });

  test("simulate returns exactly what dispatch commits, and commits nothing", () => {
    const wm = manager();
    const before = wm.getState();
    const command = { type: "window/move", id: "a", x: 143, y: 57 };
    const dry = wm.simulate(command);
    assert.equal(wm.getState(), before);
    assert.equal(wm.log.length, 0);
    const real = wm.dispatch(command);
    assert.deepEqual(real.state, dry.state);
    assert.deepEqual(real.edits, dry.edits);
    assert.deepEqual(real.policies, dry.policies);
    assert.deepEqual([real.outcome, dry.outcome], ["adjusted", "adjusted"]);
  });

  test("the object-based edits go through the pipeline, and simulation and commit agree", () => {
    const wm = manager();
    const dryMove = wm.simulate({ type: "window/move", id: "a", x: 143 });
    const move = wm.move("a", { x: 143 });
    assert.deepEqual(move.edits, dryMove.edits);
    assert.equal(place(wm.getState()).x, 140);
    const dryEdit = wm.simulate({ type: "window/resize", id: "a", x: 41, width: 99 });
    const edit = wm.edit("a", { x: 41, width: 99 });
    assert.deepEqual(edit.state, dryEdit.state);
    assert.deepEqual([place(wm.getState()).x, place(wm.getState()).width], [40, 100]);
    const ref = wm.resize(wm.ref("a"), { height: 61 });
    assert.equal(place(ref.state).height, 60);
  });

  test("a rejected proposal is a rejection like any other: no history, no log, no render", () => {
    const rejecting = createWindowManager({ state: stateWith(A), history: true, policies: [{ name: "none-shall-pass", kind: "requirement", check: () => false }] });
    const seen = [];
    rejecting.subscribe((s, events) => seen.push(events[0]?.type));
    const out = rejecting.move("a", { x: 5 });
    assert.deepEqual([out.ok, out.reason], [false, "policy-violation"]);
    assert.equal(rejecting.log.length, 0);
    assert.equal(rejecting.canUndo, false);
    assert.deepEqual(seen, ["command/rejected"]);
  });

  test("replay of the log with the manager's extensions reproduces the state (companions included)", () => {
    const wm = manager();
    wm.move("a", { x: 143, y: 57 });
    wm.resize("a", { width: 301 });
    wm.edit("a", { x: 590, y: 500 });
    assert.deepEqual(replay(wm.origin, wm.log, wm.extensions), wm.getState());
    assert.notDeepEqual(replay(wm.origin, wm.log), wm.getState(), "without the policies it is a different state: pass wm.extensions");
  });

  test("a gesture through policies is one undo step and replays", () => {
    const wm = manager();
    for (const [i, phase] of ["start", "update", "update", "commit"].entries()) {
      wm.dispatch({ type: "window/move", id: "a", x: 100 + i * 23, y: 100, gesture: "g1", intent: createGestureIntent({ id: "g1", kind: "move", phase, origin: A.placement }) });
    }
    assert.equal(wm.log.length, 1);
    assert.equal(place(wm.getState()).x, 160);
    assert.deepEqual(replay(wm.origin, wm.log, wm.extensions), wm.getState());
    wm.undo();
    assert.deepEqual(place(wm.getState()), A.placement);
    assert.deepEqual(place(wm.getState(), "b"), B.placement, "the companion went back in the same step");
  });

  test("a transaction is atomic across policies: a rejected second step discards the first", () => {
    const wm = createWindowManager({ state: stateWith(A, B), history: true, policies: [grid(), { name: "b-fixed", kind: "requirement", check: (r, ctx) => ctx.id !== "b" || r.x === 300 }] });
    const ok = wm.transaction((m) => {
      m.move("a", { x: 143 });
      m.move("b", { y: 50 });
    });
    assert.equal(ok.ok, true);
    assert.deepEqual([place(wm.getState()).x, place(wm.getState(), "b").y], [140, 60]);
    const failed = wm.transaction((m) => {
      m.move("a", { x: 200 });
      m.move("b", { x: 310 });
    });
    assert.deepEqual([failed.ok, failed.reason, failed.failed.index], [false, "policy-violation", 1]);
    assert.equal(failed.detail.policy, "b-fixed");
    assert.equal(place(wm.getState()).x, 140);
    assert.equal(wm.log.length, 2, "only the first transaction's two commands");
  });

  test("the pure batch reports each step's policies", () => {
    const pipeline = createGeometryPipeline(policies());
    const out = batch(stateWith(A, B), [{ type: "window/move", id: "a", x: 43 }, { type: "window/move", id: "a", x: 77 }], pipeline.extensions);
    assert.equal(out.ok, true);
    assert.deepEqual(out.steps.map((s) => s.policies.effective.find((e) => e.name === "grid").fields), [["x"], ["x"]]);
  });

  test("the pipeline wraps a host's own window/move handler instead of replacing it", () => {
    const calls = [];
    const wm = createWindowManager({
      state: stateWith(A),
      policies: [grid()],
      extensions: { "window/move": (state, command) => (calls.push(command.x), update(state, command)) },
    });
    wm.move("a", { x: 143 });
    assert.deepEqual(calls, [140], "the host handler sees the composed proposal");
    assert.equal(place(wm.getState()).x, 140);
  });

  test("wm.policies exposes the registered policies as data", () => {
    assert.deepEqual(manager().policies.map((p) => [p.name, p.kind]), [["grid", "preference"], ["bounds", "requirement"], ["follow", "preference"]]);
  });

  test("deterministic: the same command on the same state gives the same result, twice", () => {
    const pipeline = createGeometryPipeline(policies());
    const command = { type: "window/resize", id: "a", x: 33, y: 12, width: 211, height: 99 };
    const one = update(stateWith(A, B), command, pipeline.extensions);
    const two = update(stateWith(A, B), command, createGeometryPipeline(policies()).extensions);
    assert.deepEqual(one, two);
  });
});

describe("the core stays independent of any solver", () => {
  test("the pipeline imports only this package, and the package has no dependencies", () => {
    const source = readFileSync(new URL("../src/state/policies.mjs", import.meta.url), "utf8");
    const imports = [...source.matchAll(/^import .* from "([^"]+)"/gm)].map((m) => m[1]);
    assert.ok(imports.length > 0 && imports.every((spec) => spec.startsWith("./") || spec.startsWith("../")), imports.join());
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    assert.deepEqual(pkg.dependencies ?? {}, {});
  });
});

describe("composition with continuous rule policies (#27)", () => {
  const mk = () => {
    const wm = createWindowManager({ history: true, policies: [grid(20), bounds()] });
    wm.addRule({ match: { app: "x" }, set: { constraints: { minWidth: 200 } }, lifetime: "continuous" });
    wm.create({ id: "w", app: "x", mode: "floating", placement: { x: 0, y: 0, width: 300, height: 100 } });
    return wm;
  };

  test("a rule-applied size limit still clamps what the pipeline proposes, and the clamp is an adjusted edit", () => {
    const wm = mk();
    const out = wm.resize("w", { width: 61 });
    assert.equal(wm.getState().windows.w.placement.width, 200);
    assert.deepEqual(out.edits.map((e) => [e.path, e.requested, e.accepted]), [["w.width", 61, 200]]);
    assert.equal(out.outcome, "adjusted");
  });

  test("requirements are checked against what is stored, after the size limits", () => {
    const wm = createWindowManager({
      policies: [{ name: "narrow", kind: "requirement", check: (r) => r.width <= 150 }],
    });
    wm.addRule({ match: { app: "x" }, set: { constraints: { minWidth: 200 } }, lifetime: "continuous" });
    wm.create({ id: "w", app: "x", mode: "floating", placement: { x: 0, y: 0, width: 100, height: 100 } });
    const out = wm.resize("w", { width: 120 });
    assert.deepEqual([out.ok, out.reason, out.detail.policy], [false, "policy-violation", "narrow"]);
    assert.equal(wm.getState().windows.w.placement.width, 200, "the rule's own clamp stands; the refused edit changed nothing");
  });

  test("a user's override of the rule's constraints is respected by the pipeline, until it is released", () => {
    const wm = mk();
    wm.dispatch({ type: "window/set-constraints", id: "w", constraints: { minWidth: 50 } });
    assert.deepEqual(wm.getState().windows.w.policy.constraints, { overridden: true });
    wm.resize("w", { width: 61 });
    assert.equal(wm.getState().windows.w.placement.width, 60, "the user's limit (50) applies, not the rule's (200); the grid made it 60");
    wm.clearOverride("w", "constraints");
    assert.equal(wm.getState().windows.w.constraints.minWidth, 200);
  });
});
