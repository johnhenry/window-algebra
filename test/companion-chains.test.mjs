// Following companions of companions (#37): opt-in (`companionDepth`), bounded, cycle-checked, atomic, re-verified on every
// window, deterministic and replay-stable; the policies report names each hop.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createWindowManager, createState, createGeometryPipeline, update, batch, replay } from "../src/index.mjs";

const STAGE = { width: 600, height: 400 };
const bounds = { name: "bounds", kind: "requirement", constrain: (r) => ({ x: Math.min(Math.max(r.x, 0), STAGE.width - r.width), y: Math.min(Math.max(r.y, 0), STAGE.height - r.height) }) };
const win = (id, x, y = 100) => ({ id, mode: "floating", placement: { x, y, width: 100, height: 60 } });
const stateWith = (...windows) => windows.reduce((s, w) => update(s, { type: "window/create", ...w }).state, createState({ layout: { type: "floating" } }));
// a -> b -> c -> d: each window drags the next one to sit 110px to its right.
const chain = (order) => ({ name: "chain", prefer: () => null, companions: (r, ctx) => (order[ctx.id] ? { [order[ctx.id]]: { x: r.x + 110, y: r.y } } : null) });
const LINE = { a: "b", b: "c", c: "d" };
const four = () => stateWith(win("a", 0), win("b", 110), win("c", 220), win("d", 330));
const xs = (state) => Object.fromEntries(Object.values(state.windows).map((w) => [w.id, w.placement.x]));
const run = (policies, command, state = four(), options) => update(state, command, createGeometryPipeline(policies, options).extensions);
const move = (x) => ({ type: "window/move", id: "a", x });

describe("companionDepth (opt-in, bounded)", () => {
  test("by default a chain stops at the first companion (unchanged behaviour)", () => {
    const out = run([chain(LINE)], move(20));
    assert.deepEqual(xs(out.state), { a: 20, b: 130, c: 220, d: 330 });
    assert.deepEqual(out.policies.companions, ["b"]);
    assert.equal(out.policies.hops, undefined);
  });

  test("companionDepth follows a chain, one atomic result, and the report names every hop", () => {
    const out = run([chain(LINE)], move(20), four(), { companionDepth: 3 });
    assert.equal(out.ok, true);
    assert.deepEqual(xs(out.state), { a: 20, b: 130, c: 240, d: 350 });
    assert.deepEqual(out.policies.companions, ["b", "c", "d"]);
    assert.deepEqual(out.policies.hops, [
      { id: "b", of: "a", depth: 1, policies: ["chain"] },
      { id: "c", of: "b", depth: 2, policies: ["chain"] },
      { id: "d", of: "c", depth: 3, policies: ["chain"] },
    ]);
    // one result: every window's edit is listed, requested and accepted
    assert.deepEqual(out.edits.filter((e) => e.field === "x").map((e) => [e.id, e.accepted]), [["a", 20], ["b", 130], ["c", 240], ["d", 350]]);
  });

  test("the depth limit bounds the chain: depth 2 reaches c but not d", () => {
    const out = run([chain(LINE)], move(20), four(), { companionDepth: 2 });
    assert.deepEqual(xs(out.state), { a: 20, b: 130, c: 240, d: 330 });
    assert.deepEqual(out.policies.hops.map((h) => h.id), ["b", "c"]);
  });

  test("an invalid companionDepth is a programmer error", () => {
    for (const bad of [0, -1, 1.5, 17, "2", null, NaN]) assert.throws(() => createGeometryPipeline([], { companionDepth: bad }), TypeError, String(bad));
    assert.throws(() => createWindowManager({ companionDepth: 0 }), TypeError);
    assert.doesNotThrow(() => createGeometryPipeline([], { companionDepth: 16 }));
  });

  test("the context tells a hop where it came from: of, depth and the path", () => {
    const seen = [];
    const spy = { name: "spy", prefer: () => null, companions: (r, ctx) => (seen.push([ctx.id, ctx.companion?.of, ctx.companion?.depth, ctx.companion?.path]), LINE[ctx.id] ? { [LINE[ctx.id]]: { x: r.x + 110 } } : null) };
    run([spy], move(20), four(), { companionDepth: 3 });
    assert.deepEqual(seen, [["a", undefined, undefined, undefined], ["b", "a", 1, ["a", "b"]], ["c", "b", 2, ["a", "b", "c"]]]);
    // d is the last hop (depth 3): its own companions are never asked for
  });

  test("deterministic breadth-first order with a fan-out", () => {
    const tree = { name: "tree", prefer: () => null, companions: (r, ctx) => ({ a: { b: { x: r.x + 1 }, c: { x: r.x + 2 } }, b: { d: { x: r.x + 10 } }, c: { e: { x: r.x + 20 } } })[ctx.id] ?? null };
    const state = stateWith(win("a", 0), win("b", 110), win("c", 220), win("d", 330), win("e", 440));
    const out = run([tree], move(30), state, { companionDepth: 2 });
    assert.deepEqual(out.policies.companions, ["b", "c", "d", "e"]);
    assert.deepEqual(out.policies.hops.map((h) => [h.id, h.of, h.depth]), [["b", "a", 1], ["c", "a", 1], ["d", "b", 2], ["e", "c", 2]]);
    assert.deepEqual(xs(out.state), { a: 30, b: 31, c: 32, d: 41, e: 52 });
  });
});

describe("requirements hold for every window in the chain", () => {
  test("a requirement repairs a far hop, and the report still says so", () => {
    const state = stateWith(win("a", 0), win("b", 110), win("c", 220), win("d", 330));
    const out = run([bounds, chain(LINE)], move(100), state, { companionDepth: 3 });
    // a: 100, b: 210, c: 320, d: 430 stays inside 600 - 100 = 500
    assert.equal(out.ok, true);
    assert.deepEqual(xs(out.state), { a: 100, b: 210, c: 320, d: 430 });
    const far = run([bounds, chain(LINE)], move(300), state, { companionDepth: 3 });
    // a: 300, b: 410, c: 500 (clamped from 520), d: clamped from 630 to 500
    assert.deepEqual(xs(far.state), { a: 300, b: 410, c: 500, d: 500 });
  });

  test("a check that fails on a far hop rejects the whole edit and keeps the state", () => {
    const noRight = { name: "no-right", kind: "requirement", check: (r) => ({ ok: r.x + r.width <= 450, reason: "off-stage" }) };
    const state = four();
    const out = run([noRight, chain(LINE)], move(0), state, { companionDepth: 3 });
    // d would be at 330, but wait: a at 0 -> d at 330 fits; move a so d does not fit
    assert.equal(out.ok, true);
    const bad = run([noRight, chain(LINE)], move(40), state, { companionDepth: 3 });
    assert.equal(bad.ok, false);
    assert.equal(bad.reason, "policy-violation");
    assert.equal(bad.category, "conflict");
    assert.equal(bad.detail.companion, "d");
    assert.equal(bad.state, state, "atomic: nothing moved, not even a");
  });

  test("a companion's own size limit that breaks a requirement rejects the edit (stored geometry re-verified)", () => {
    const state = update(four(), { type: "window/create", ...win("e", 50), constraints: { minWidth: 300 } }).state;
    const fit = { name: "fit", kind: "requirement", check: (r) => r.x + r.width <= STAGE.width };
    const link = { name: "link", prefer: () => null, companions: (r, ctx) => ({ a: { b: { x: 110 } }, b: { e: { x: 400, width: 150 } } })[ctx.id] ?? null };
    const out = run([fit, link], { type: "window/move", id: "a", x: 10 }, state, { companionDepth: 2 });
    assert.equal(out.ok, false);
    assert.equal(out.detail.companion, "e");
  });
});

describe("cycles and conflicts", () => {
  const loop = (back) => ({ name: "loop", prefer: () => null, companions: (r, ctx) => ({ a: { b: { x: r.x + 110 } }, b: { c: { x: r.x + 110 } }, c: { a: back(r) } })[ctx.id] ?? null });

  test("a cycle that comes back to the same values converges (the hop is dropped, nothing is edited twice)", () => {
    const state = stateWith(win("a", 0), win("b", 110), win("c", 220));
    const out = run([loop((r) => ({ x: r.x - 220 }))], move(40), state, { companionDepth: 8 });
    assert.equal(out.ok, true);
    assert.deepEqual(xs(out.state), { a: 40, b: 150, c: 260 });
    assert.deepEqual(out.policies.companions, ["b", "c"]);
  });

  test("a cycle that asks for different values is rejected companion-cycle, naming the path", () => {
    const state = stateWith(win("a", 0), win("b", 110), win("c", 220));
    const out = run([loop((r) => ({ x: r.x + 5 }))], move(40), state, { companionDepth: 8 });
    assert.equal(out.ok, false);
    assert.equal(out.reason, "companion-cycle");
    assert.equal(out.category, "conflict");
    assert.deepEqual(out.detail.path, ["a", "b", "c", "a"]);
    assert.equal(out.detail.id, "a");
    assert.equal(out.state, state);
  });

  test("two policies asking one far window for different values conflict, as at depth 1", () => {
    const one = { name: "one", prefer: () => null, companions: (r, ctx) => ({ a: { b: { x: 1 } }, b: { c: { x: 10 } } })[ctx.id] ?? null };
    const two = { name: "two", prefer: () => null, companions: (r, ctx) => ({ b: { c: { x: 20 } } })[ctx.id] ?? null };
    const out = run([one, two], move(5), stateWith(win("a", 0), win("b", 110), win("c", 220)), { companionDepth: 3 });
    assert.equal(out.reason, "conflicting-companions");
    assert.deepEqual(out.detail, { id: "c", field: "x", policies: ["one", "two"] });
  });

  test("a diamond that agrees is fine; one that disagrees conflicts", () => {
    const diamond = (dx) => ({ name: "d", prefer: () => null, companions: (r, ctx) => ({ a: { b: { x: 110 }, c: { x: 220 } }, b: { d: { x: 330 } }, c: { d: { x: 330 + dx } } })[ctx.id] ?? null });
    const state = stateWith(win("a", 0), win("b", 110), win("c", 220), win("d", 0));
    const ok = run([diamond(0)], move(5), state, { companionDepth: 3 });
    assert.equal(ok.ok, true);
    assert.equal(ok.state.windows.d.placement.x, 330);
    assert.deepEqual(ok.policies.companions, ["b", "c", "d"]);
    const bad = run([diamond(7)], move(5), state, { companionDepth: 3 });
    assert.equal(bad.reason, "conflicting-companions");
  });

  test("a hop that names a missing or tiled window, or itself, is refused as at depth 1", () => {
    const missing = { name: "m", prefer: () => null, companions: (r, ctx) => (ctx.id === "a" ? { b: { x: 1 } } : { ghost: { x: 1 } }) };
    assert.equal(run([missing], move(5), four(), { companionDepth: 2 }).reason, "unknown-window");
    const self = { name: "s", prefer: () => null, companions: (r, ctx) => (ctx.id === "a" ? { b: { x: 1 } } : { b: { x: 2 } }) };
    assert.equal(run([self], move(5), four(), { companionDepth: 2 }).reason, "invalid-policy-result");
    // `t` lives on a tiled workspace: positioned by its layout, so no policy can move it
    let tiledState = update(four(), { type: "workspace/create", id: "w", layout: { type: "columns" } }).state;
    tiledState = update(tiledState, { type: "window/create", id: "t", mode: "tiled", workspace: "w" }).state;
    const toTiled = { name: "t", prefer: () => null, companions: (r, ctx) => (ctx.id === "a" ? { b: { x: 1 } } : { t: { x: 2 } }) };
    const out = run([toTiled], move(5), tiledState, { companionDepth: 2 });
    assert.equal(out.reason, "companion-not-floating");
  });
});

describe("through the manager: atomic, one undo step, cancel and replay", () => {
  const manager = (extra = {}) => createWindowManager({ state: four(), policies: [chain(LINE)], companionDepth: 3, history: true, ...extra });

  test("one history step puts the whole chain back", () => {
    const wm = manager();
    wm.move("a", { x: 20 });
    assert.deepEqual(xs(wm.state), { a: 20, b: 130, c: 240, d: 350 });
    assert.equal(wm.log.length, 1);
    wm.undo();
    assert.deepEqual(xs(wm.state), { a: 0, b: 110, c: 220, d: 330 });
  });

  test("a rejection keeps every window and the log", () => {
    const wm = manager({ policies: [{ name: "no-right", kind: "requirement", check: (r) => r.x + r.width <= 450 }, chain(LINE)] });
    const before = wm.state;
    assert.equal(wm.move("a", { x: 60 }).ok, false);
    assert.equal(wm.state, before);
    assert.equal(wm.log.length, 0);
  });

  test("replay with the same pipeline lands on the same state; clone keeps the depth", () => {
    const wm = manager();
    wm.move("a", { x: 20 });
    wm.move("a", { x: 50 });
    assert.deepEqual(replay(wm.origin, wm.log, wm.extensions), wm.state);
    const copy = wm.clone();
    copy.move("a", { x: 7 });
    assert.deepEqual(xs(copy.state), { a: 7, b: 117, c: 227, d: 337 });
  });

  test("simulate and batch see the same chain as a dispatch", () => {
    const wm = manager();
    const dry = wm.simulate({ type: "window/move", id: "a", x: 20 });
    assert.deepEqual(dry.policies.companions, ["b", "c", "d"]);
    assert.deepEqual(xs(dry.state), { a: 20, b: 130, c: 240, d: 350 });
    assert.deepEqual(xs(wm.state), { a: 0, b: 110, c: 220, d: 330 });
    const run = batch(four(), [move(20)], createGeometryPipeline([chain(LINE)], { companionDepth: 3 }).extensions);
    assert.deepEqual(run.steps[0].policies.companions, ["b", "c", "d"]);
  });

  test("a gesture cancel restores every hop in one command", async () => {
    const { trackGesture, noteResult, restoreOf } = await import("../src/browser/gesture-restore.mjs");
    const wm = manager();
    const track = trackGesture(wm.state, "a");
    const out = wm.dispatch({ type: "window/move", id: "a", x: 20, gesture: "g1", intent: { kind: "move", phase: "start" } });
    noteResult(track, out);
    const restore = restoreOf(track, wm.state);
    assert.deepEqual(Object.keys(restore), ["b", "c", "d"]);
    wm.dispatch({ type: "window/move", id: "a", x: 0, restore, gesture: "g1", intent: { kind: "move", phase: "cancel" } });
    assert.deepEqual(xs(wm.state), { a: 0, b: 110, c: 220, d: 330 });
  });
});
