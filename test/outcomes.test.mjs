import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createWindowManager, createState, update, replay, batch } from "../src/index.mjs";

const floating = (id, extra = {}) => ({ type: "window/create", id, mode: "floating", placement: { x: 10, y: 20, width: 300, height: 200 }, ...extra });
const base = () => [floating("a", { constraints: { minWidth: 100, maxWidth: 350 } }), floating("b")].reduce((s, c) => update(s, c).state, createState());

describe("update outcomes (#25)", () => {
  test("applied: ok, outcome, state, events, effects and edits", () => {
    const out = update(base(), { type: "window/move", id: "a", x: 50 });
    assert.equal(out.ok, true);
    assert.equal(out.outcome, "applied");
    assert.deepEqual(out.edits, [{ path: "a.x", id: "a", field: "x", requested: 50, accepted: 50 }]);
    assert.equal(out.events[0].type, "window/moved");
    assert.deepEqual(out.effects, [{ type: "render" }]);
  });

  test("adjusted: a clamped resize reports requested versus accepted", () => {
    const out = update(base(), { type: "window/resize", id: "a", width: 9999, height: 90 });
    assert.equal(out.outcome, "adjusted");
    assert.deepEqual(out.edits.map(({ path, requested, accepted }) => [path, requested, accepted]), [["a.width", 9999, 350], ["a.height", 90, 90]]);
  });

  test("adjusted even when the clamped result equals the current state; the state is the same reference", () => {
    const first = update(base(), { type: "window/resize", id: "a", width: 9999 }).state;
    const out = update(first, { type: "window/resize", id: "a", width: 9999 });
    assert.equal(out.outcome, "adjusted");
    assert.equal(out.state, first);
  });

  test("unchanged: a no-op returns the same state reference", () => {
    const s = base();
    for (const command of [{ type: "window/move", id: "a", x: 10 }, { type: "window/set-mode", id: "a", mode: "floating" }, { type: "window/blur" }]) {
      const out = update(update(s, { type: "window/blur" }).state, command);
      assert.equal(out.ok, true);
      assert.equal(out.outcome, "unchanged", command.type);
    }
    const same = update(s, { type: "window/move", id: "a", x: 10 });
    assert.equal(same.state, s);
  });

  test("rejected: reason is the machine code, category the coarse class; nothing changes", () => {
    const s = base();
    const cases = [
      [{ type: "window/move", id: "zz", x: 1 }, "unknown-window", "missing"],
      [{ type: "window/move", id: "a", x: NaN }, "invalid-geometry", "invalid"],
      [{ type: "nope" }, "unknown-command", "invalid"],
      [{ type: "window/create", id: "a" }, "duplicate-id", "conflict"],
      [{ type: "window/move", id: "__proto__" }, "invalid-id", "invalid"],
      [null, "invalid-command", "invalid"],
      [{ type: "window/detach", id: "a" }, "not-tiled", "conflict"],
    ];
    for (const [command, reason, category] of cases) {
      const out = update(s, command);
      assert.equal(out.ok, false, reason);
      assert.equal(out.outcome, "rejected");
      assert.equal(out.reason, reason);
      assert.equal(out.category, category);
      assert.equal("code" in out, false);
      assert.equal(out.state, s);
      assert.deepEqual(out.effects, []);
      assert.equal(out.events[0].type, "command/rejected");
      assert.equal(out.events[0].reason, reason);
    }
  });

  test("extensions: a thrown handler and a rejecting handler are rejections; a handler may report edits", () => {
    const s = base();
    const ext = {
      "x/throw": () => {
        throw new Error("no");
      },
      "x/bad": () => ({ state: null }),
      "x/refuse": (state, c) => ({ state, events: [{ type: "command/rejected", command: c.type, reason: "nope" }] }),
      "x/clamp": (state) => ({ state: { ...state, tag: 1 }, edits: [{ path: "a.width", requested: 5, accepted: 4 }] }),
    };
    assert.equal(update(s, { type: "x/throw" }, ext).reason, "handler-threw");
    assert.equal(update(s, { type: "x/throw" }, ext).category, "failed");
    assert.equal(update(s, { type: "x/bad" }, ext).reason, "handler-threw");
    const refused = update(s, { type: "x/refuse" }, ext);
    assert.deepEqual([refused.ok, refused.reason, refused.category], [false, "nope", "conflict"]);
    assert.equal(update(s, { type: "x/clamp" }, ext).outcome, "adjusted");
  });

  test("category is a closed set; an extension's own category counts only if it is in the set", () => {
    const s = base();
    const ext = {
      "x/a": (state, c) => ({ state, events: [{ type: "command/rejected", command: c.type, reason: "r", category: "missing" }] }),
      "x/b": (state, c) => ({ state, events: [{ type: "command/rejected", command: c.type, reason: "r", category: "whatever" }] }),
    };
    assert.equal(update(s, { type: "x/a" }, ext).category, "missing");
    assert.equal(update(s, { type: "x/b" }, ext).category, "conflict");
    const closed = ["invalid", "missing", "conflict", "failed"];
    for (const reason of ["unknown-layer", "missing-id", "last-workspace", "too-small", "no-urgent-window", "empty-scratchpad", "unknown-split", "unknown-parent", "blocked"]) {
      const { reject } = { reject: (r) => update(s, { type: "x/c" }, { "x/c": (st, c) => ({ state: st, events: [{ type: "command/rejected", command: c.type, reason: r }] }) }) };
      assert.ok(closed.includes(reject(reason).category), reason);
    }
  });

  test("pure result is plain data and never mutates the input", () => {
    const s = base();
    const frozen = structuredClone(s);
    update(s, { type: "window/resize", id: "a", width: 5 });
    assert.deepEqual(s, frozen);
  });

  test("replay of the log reproduces the state; simulate agrees with dispatch", () => {
    const wm = createWindowManager({ state: base(), history: true });
    const cmds = [{ type: "window/move", id: "a", x: 5 }, { type: "window/resize", id: "a", width: 9999 }, { type: "window/move", id: "a", x: 5 }];
    for (const c of cmds) {
      const sim = wm.simulate(c);
      const real = wm.dispatch(c);
      assert.deepEqual([sim.ok, sim.outcome, sim.edits], [real.ok, real.outcome, real.edits]);
    }
    assert.deepEqual(replay(wm.origin, wm.log), wm.getState());
  });
});

describe("change summary (#25)", () => {
  test("applied: diff plus requested and affected windows", () => {
    const s = base();
    const out = update(s, { type: "window/close", id: "b" }, undefined, { context: true });
    assert.equal(out.change.diff.empty, false);
    assert.deepEqual(out.change.diff.windows.removed, ["b"]);
    assert.deepEqual(out.change.context.requested, ["b"]);
    assert.deepEqual(out.change.context.affected, ["a"].filter((id) => out.change.diff.windows.changed[id]));
    assert.equal(out.change.context.steps.length, 1);
  });

  test("adjusted ids; no-op and rejected summaries are empty diffs that still name the request", () => {
    const s = base();
    const adjusted = update(s, { type: "window/resize", id: "a", width: 9999 }, undefined, { context: true });
    assert.deepEqual(adjusted.change.context.adjusted, ["a"]);
    for (const command of [{ type: "window/move", id: "a", x: 10 }, { type: "window/move", id: "zz", x: 1 }]) {
      const out = update(s, command, undefined, { context: true });
      assert.equal(out.change.diff.empty, true);
      assert.deepEqual(out.change.context.affected, []);
      assert.deepEqual(out.change.context.adjusted, []);
    }
    assert.deepEqual(update(s, { type: "window/move", id: "a", x: 10 }, undefined, { context: true }).change.context.requested, ["a"]);
    assert.deepEqual(update(s, { type: "window/move", id: "zz", x: 1 }, undefined, { context: true }).change.context.requested, []);
  });

  test("adjusted ids come from the path when an extension's edit has no id (ids may contain dots)", () => {
    const s = update(base(), { type: "window/create", id: "w.1", mode: "floating" }).state;
    const ext = { "x/e": (st) => ({ state: { ...st, t: 1 }, edits: [{ path: "w.1.width", requested: 5, accepted: 4 }] }) };
    const out = update(s, { type: "x/e" }, ext, { context: true });
    assert.deepEqual(out.change.context.adjusted, ["w.1"]);
    const real = update(s, { type: "window/resize", id: "w.1", width: 1 }, undefined, { context: true });
    assert.equal(real.edits[0].id, "w.1");
    assert.equal(real.edits[0].field, "width");
  });

  test("not computed unless asked", () => {
    assert.equal("change" in update(base(), { type: "window/blur" }), false);
  });

  test("compound edits keep provenance per command", () => {
    const out = batch(base(), [{ type: "window/move", id: "a", x: 1 }, { type: "window/move", id: "b", x: 2 }, { type: "window/move", id: "a", y: 3 }], undefined, { context: true });
    assert.deepEqual(out.change.context.provenance.a, [0, 2]);
    assert.deepEqual(out.change.context.provenance.b, [1]);
    assert.deepEqual(out.change.context.steps.map((step) => step.type), ["window/move", "window/move", "window/move"]);
    assert.deepEqual(out.change.context.requested, ["a", "b"]);
  });
});

describe("manager results (#25)", () => {
  test("dispatch returns the same contract; foreign references and unknown layouts carry reasons", () => {
    const wm = createWindowManager({ state: base() });
    const other = createWindowManager({ state: base() });
    const foreign = wm.dispatch({ type: "window/focus", id: other.ref("a") });
    assert.deepEqual([foreign.ok, foreign.reason, foreign.category], [false, "foreign-reference", "missing"]);
    const layout = wm.dispatch({ type: "layout/set", layout: { type: "nonesuch" } });
    assert.deepEqual([layout.ok, layout.reason], [false, "unknown-layout"]);
    assert.equal(wm.move("a", {}).outcome, "unchanged");
  });

  test("simulate(command, options) misuse is a clear TypeError", () => {
    const wm = createWindowManager({ state: base() });
    assert.throws(() => wm.simulate({ type: "window/blur" }, { context: true }), /state/);
  });

  test("onRejected still fires once per rejection; unchanged results make no undo step and no notification", () => {
    const rejections = [];
    const wm = createWindowManager({ state: base(), history: true, onRejected: (event) => rejections.push(event.reason) });
    let notes = 0;
    wm.subscribe(() => (notes += 1));
    wm.dispatch({ type: "window/move", id: "zz", x: 1 });
    assert.deepEqual(rejections, ["unknown-window"]);
    assert.equal(notes, 1);
    notes = 0;
    wm.move("a", { x: 10 });
    wm.resize("a", { width: 300 });
    assert.equal(notes, 0);
    assert.equal(wm.canUndo, false);
    assert.equal(wm.log.length, 0);
  });
});
