import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createWindowManager, createState, update, replay, batch } from "../src/index.mjs";

const floating = (id, extra = {}) => ({ type: "window/create", id, mode: "floating", placement: { x: 10, y: 20, width: 300, height: 200 }, ...extra });
const seed = () => [floating("a"), floating("b")].reduce((s, c) => update(s, c).state, createState());
const rig = (options = {}) => {
  const calls = { notes: 0, renders: 0, effects: [] };
  const wm = createWindowManager({
    state: seed(),
    history: true,
    renderer: { commit: () => (calls.renders += 1) },
    onEffect: (effect) => calls.effects.push(effect.type),
    ...options,
  });
  calls.renders = 0;
  calls.effects.length = 0;
  wm.subscribe(() => (calls.notes += 1));
  return { wm, calls };
};
const x = (wm, id) => wm.getState().windows[id].placement.x;

describe("pure batch (#17)", () => {
  test("commands are validated against staged state; one result", () => {
    const out = batch(seed(), [{ type: "window/create", id: "c", mode: "floating" }, { type: "window/move", id: "c", x: 7 }]);
    assert.equal(out.ok, true);
    assert.equal(out.outcome, "applied");
    assert.equal(out.state.windows.c.placement.x, 7);
    assert.equal(out.steps.length, 2);
    assert.equal(out.effects.filter((e) => e.type === "render").length, 1);
  });

  test("custom effects survive across steps; render is merged and the last focus wins", () => {
    const ext = { "x/toast": (state, c) => ({ state: { ...state, n: (state.n ?? 0) + 1 }, effects: [{ type: "toast", text: c.text }, { type: "render" }] }) };
    const out = batch(seed(), [{ type: "x/toast", text: "one" }, { type: "x/toast", text: "two" }], ext);
    assert.deepEqual(out.effects.filter((e) => e.type === "toast").map((e) => e.text), ["one", "two"]);
    assert.equal(out.effects.filter((e) => e.type === "render").length, 1);
    const f = batch(seed(), [{ type: "window/focus", id: "a" }, { type: "window/focus", id: "b" }]);
    assert.deepEqual(f.effects.filter((e) => e.type === "focus"), [{ type: "focus", id: "b" }]);
  });

  test("a failed batch's context is rolled back: empty diff, no provenance", () => {
    const out = batch(seed(), [{ type: "window/move", id: "a", x: 1 }, { type: "window/move", id: "zz", x: 2 }], undefined, { context: true });
    assert.equal(out.change.diff.empty, true);
    assert.equal(out.change.context.rolledBack, true);
    assert.deepEqual(out.change.context.provenance, {});
    assert.deepEqual(out.change.context.affected, []);
  });

  test("failure keeps the original state, names the command, discards effects", () => {
    const s = seed();
    const out = batch(s, [{ type: "window/move", id: "a", x: 1 }, { type: "window/move", id: "zz", x: 2 }, { type: "window/move", id: "b", x: 3 }]);
    assert.equal(out.ok, false);
    assert.equal(out.outcome, "rejected");
    assert.equal(out.state, s);
    assert.deepEqual(out.effects, []);
    assert.equal(out.reason, "unknown-window");
    assert.deepEqual([out.failed.index, out.failed.command.id, out.failed.reason], [1, "zz", "unknown-window"]);
    assert.equal(out.steps.length, 2, "stops at the first failure");
    assert.equal(out.events.length, 1);
  });

  test("outcomes: adjusted wins, all no-ops are unchanged; empty batch is unchanged; non-array throws", () => {
    const s = seed();
    assert.equal(batch(s, []).outcome, "unchanged");
    assert.equal(batch(s, [{ type: "window/move", id: "a", x: 10 }]).outcome, "unchanged");
    const c = update(s, { type: "window/set-constraints", id: "a", constraints: { maxWidth: 100 } }).state;
    assert.equal(batch(c, [{ type: "window/move", id: "b", x: 1 }, { type: "window/resize", id: "a", width: 500 }]).outcome, "adjusted");
    assert.throws(() => batch(s, "x"), TypeError);
  });

  test("a batch equals replaying its commands", () => {
    const cmds = [{ type: "window/move", id: "a", x: 1 }, { type: "window/resize", id: "b", width: 40 }];
    assert.deepEqual(batch(seed(), cmds).state, replay(seed(), cmds));
  });

  test("extensions apply and a throwing extension fails the batch", () => {
    const ext = { "x/boom": () => { throw new Error("x"); } };
    const out = batch(seed(), [{ type: "window/move", id: "a", x: 1 }, { type: "x/boom" }], ext);
    assert.deepEqual([out.ok, out.reason, out.failed.index], [false, "handler-threw", 1]);
  });
});

describe("manager transaction (#17)", () => {
  test("success: one notification, one render, one undo step, one log group", () => {
    const { wm, calls } = rig();
    const out = wm.transaction((m) => {
      m.move("a", { x: 100 });
      m.edit("b", { x: 200, width: 50 });
    }, { name: "Tidy" });
    assert.equal(out.ok, true);
    assert.equal(calls.notes, 1);
    assert.equal(calls.renders, 1);
    assert.deepEqual([x(wm, "a"), x(wm, "b")], [100, 200]);
    assert.equal(wm.undoLabel, "Tidy");
    assert.equal(wm.log.length, 2);
    wm.undo();
    assert.deepEqual([x(wm, "a"), x(wm, "b")], [10, 10]);
    assert.equal(wm.canUndo, false);
    assert.equal(wm.redoLabel, "Tidy");
    wm.redo();
    assert.deepEqual([x(wm, "a"), x(wm, "b")], [100, 200]);
    assert.deepEqual(replay(wm.origin, wm.log), wm.getState());
  });

  test("rejection: state, history, log untouched; failing command identified; intermediate effects dropped", () => {
    const { wm, calls } = rig();
    const rejected = [];
    const before = wm.getState();
    const out = wm.transaction((m) => {
      m.move("a", { x: 100 });
      const bad = m.dispatch({ type: "window/move", id: "zz", x: 1 });
      assert.equal(bad.ok, false);
      m.move("b", { x: 5 });
    });
    assert.equal(out.ok, false);
    assert.deepEqual([out.failed.index, out.failed.command.id, out.reason], [1, "zz", "unknown-window"]);
    assert.equal(wm.getState(), before);
    assert.equal(wm.canUndo, false);
    assert.equal(wm.log.length, 0);
    assert.equal(calls.renders, 0);
    assert.deepEqual(calls.effects, []);
    void rejected;
  });

  test("onRejected fires once for the failing command; subscribers hear the rejection once", () => {
    const seen = [];
    const { wm, calls } = rig({ onRejected: (event, command) => seen.push([event.reason, command.id]) });
    wm.transaction((m) => {
      m.move("a", { x: 1 });
      m.close("nope");
    });
    assert.deepEqual(seen, [["unknown-window", "nope"]]);
    assert.equal(calls.notes, 1);
  });

  test("throw rolls back and rethrows; later use of the staged manager throws", () => {
    const { wm, calls } = rig();
    let leaked;
    assert.throws(() => wm.transaction((m) => {
      leaked = m;
      m.move("a", { x: 99 });
      throw new RangeError("boom");
    }), RangeError);
    assert.equal(x(wm, "a"), 10);
    assert.equal(calls.notes, 0);
    assert.throws(() => leaked.move("a", { x: 1 }), TypeError);
    assert.throws(() => leaked.state, TypeError);
    assert.equal(x(wm, "a"), 10);
  });

  test("nested, async and outer-manager calls are refused", () => {
    const { wm } = rig();
    assert.throws(() => wm.transaction(() => wm.transaction(() => {})), TypeError);
    assert.throws(() => wm.simulate(() => wm.simulate(() => {})), TypeError);
    assert.throws(() => wm.transaction((m) => m.transaction(() => {})), TypeError);
    assert.throws(() => wm.transaction(() => wm.dispatch({ type: "window/blur" })), TypeError);
    assert.throws(() => wm.transaction(() => wm.undo()), TypeError);
    assert.throws(() => wm.transaction(async () => {}), TypeError);
    let late;
    assert.throws(() => wm.transaction((m) => {
      m.move("a", { x: 1 });
      late = m;
      const deferred = Promise.resolve().then(() => m.move("b", { x: 2 }));
      deferred.catch(() => {});
      return deferred;
    }), TypeError);
    assert.equal(x(wm, "a"), 10, "the promise-returning callback was rolled back");
    assert.throws(() => late.move("b", { x: 2 }), TypeError);
    // not stuck in the staged state afterwards
    assert.equal(wm.move("a", { x: 3 }).ok, true);
  });

  test("a command rejected inside does not stop the callback; the whole run fails with the first failure", () => {
    const { wm } = rig();
    const out = wm.transaction((m) => {
      m.close("x1");
      m.close("x2");
    });
    assert.equal(out.failed.command.id, "x1");
    assert.equal(out.steps.length, 2);
  });

  test("staged manager sees staged state and refs resolve", () => {
    const { wm } = rig();
    wm.transaction((m) => {
      m.move(wm.ref("a"), { x: 77 });
      assert.equal(m.state.windows.a.placement.x, 77);
      assert.equal(m.placement("a").x, 77);
      assert.equal(wm.getState().windows.a.placement.x, 10);
    });
    assert.equal(x(wm, "a"), 77);
  });

  test("a no-op transaction is unchanged: no step, no notification", () => {
    const { wm, calls } = rig();
    const out = wm.transaction((m) => m.move("a", { x: 10 }));
    assert.equal(out.outcome, "unchanged");
    assert.equal(calls.notes, 0);
    assert.equal(wm.canUndo, false);
    assert.equal(wm.log.length, 0);
    assert.equal(wm.transaction(() => {}).outcome, "unchanged");
    assert.equal(calls.notes, 0);
  });

  test("compatibility: object-based edits inside transactions (#22)", () => {
    const { wm } = rig();
    const out = wm.transaction((m) => {
      m.move("a", { x: 1 });
      m.resize("a", { width: 111 });
      m.edit("a", { y: 5, height: 77 });
      m.edit("a", {});
      m.move("a", { x: "center" });
      assert.throws(() => m.move("a", 10, 10), TypeError);
      assert.throws(() => m.move("a", { width: 1 }), TypeError);
    });
    assert.equal(out.ok, true);
    assert.deepEqual(wm.getState().windows.a.placement, { x: "center", y: 5, width: 111, height: 77 });
    assert.equal(out.edits.length, 5);
    const bad = wm.transaction((m) => m.edit("a", { x: NaN }));
    assert.equal(bad.reason, "invalid-geometry");
  });

  test("context summary and adjusted edits", () => {
    const { wm } = rig();
    wm.dispatch({ type: "window/set-constraints", id: "a", constraints: { maxWidth: 100 } });
    const out = wm.transaction((m) => {
      m.resize("a", { width: 500 });
      m.move("b", { x: 1 });
    }, { context: true });
    assert.equal(out.outcome, "adjusted");
    assert.deepEqual(out.change.context.adjusted, ["a"]);
    assert.deepEqual(out.change.context.requested, ["a", "b"]);
    assert.deepEqual(out.change.context.provenance, { a: [0], b: [1] });
  });

  test("generators and staged dispatch options are refused", () => {
    const { wm } = rig();
    assert.throws(() => wm.transaction(function* () {}), TypeError);
    assert.throws(() => wm.transaction(async function* () {}), TypeError);
    assert.throws(() => wm.transaction((m) => m.dispatch({ type: "window/blur" }, { context: true })), TypeError);
  });

  test("setRenderer and render on the outer manager are refused inside a callback", () => {
    const { wm } = rig();
    assert.throws(() => wm.transaction(() => wm.setRenderer("primary", { commit() {} })), TypeError);
    assert.throws(() => wm.simulate(() => wm.render()), TypeError);
    assert.doesNotThrow(() => wm.render());
  });

  test("invalid options throw", () => {
    const { wm } = rig();
    assert.throws(() => wm.transaction(() => {}, { nope: 1 }), TypeError);
    assert.throws(() => wm.transaction(() => {}, { name: "" }), TypeError);
    assert.throws(() => wm.transaction(() => {}, { state: seed() }), TypeError);
    assert.throws(() => wm.transaction("x"), TypeError);
  });

  test("wm.batch is an atomic list; failure reports the command", () => {
    const { wm, calls } = rig();
    assert.equal(wm.batch([{ type: "window/move", id: "a", x: 1 }, { type: "window/move", id: "b", x: 2 }]).ok, true);
    assert.equal(calls.notes, 1);
    const bad = wm.batch([{ type: "window/move", id: "a", x: 9 }, { type: "window/move", id: "q", x: 2 }]);
    assert.deepEqual([bad.ok, bad.failed.index], [false, 1]);
    assert.equal(x(wm, "a"), 1);
    assert.throws(() => wm.batch("x"), TypeError);
  });

  test("foreign references fail a transaction step", () => {
    const { wm } = rig();
    const other = createWindowManager({ state: seed() });
    const out = wm.transaction((m) => m.dispatch({ type: "window/focus", id: other.ref("a") }));
    assert.equal(out.reason, "foreign-reference");
  });
});

describe("simulate(fn) (#17)", () => {
  test("never notifies, renders, runs effects, touches history, or commits", () => {
    const { wm, calls } = rig();
    const before = wm.getState();
    const out = wm.simulate((m) => {
      m.move("a", { x: 100 });
      m.focus("b");
    });
    assert.equal(out.ok, true);
    assert.equal(out.state.windows.a.placement.x, 100);
    assert.equal(wm.getState(), before);
    assert.deepEqual([calls.notes, calls.renders, calls.effects.length], [0, 0, 0]);
    assert.equal(wm.canUndo, false);
    assert.equal(wm.log.length, 0);
    assert.equal(wm.undoLabel, null);
  });

  test("the same callback gives the same result in either mode", () => {
    const fn = (m) => {
      m.move("a", { x: 5 });
      m.resize("b", { width: 9 });
    };
    const { wm } = rig();
    const sim = wm.simulate(fn);
    const real = wm.transaction(fn);
    assert.deepEqual([sim.ok, sim.outcome, sim.edits, sim.events], [real.ok, real.outcome, real.edits, real.events]);
    assert.deepEqual(sim.state, real.state);
  });

  test("rejection, throw, async", () => {
    const { wm, calls } = rig();
    assert.equal(wm.simulate((m) => m.close("zz")).ok, false);
    assert.throws(() => wm.simulate(() => { throw new Error("x"); }), /x/);
    assert.throws(() => wm.simulate(async () => {}), TypeError);
    assert.throws(() => wm.simulate((m) => m.transaction(() => {})), TypeError);
    assert.equal(calls.notes, 0);
  });

  test("simulate(command, state?) is unchanged, including an alternate state and context", () => {
    const { wm } = rig();
    const alt = update(wm.getState(), { type: "window/move", id: "a", x: 500 }).state;
    const out = wm.simulate({ type: "window/move", id: "a", y: 1 }, alt);
    assert.equal(out.state.windows.a.placement.x, 500);
    assert.equal(wm.getState().windows.a.placement.y, 20);
    assert.equal(wm.simulate({ type: "window/move", id: "a", x: 3 }, undefined, { context: true }).change.context.requested[0], "a");
  });

  test("simulate(fn, { state }) stages on an alternate state", () => {
    const { wm } = rig();
    const alt = update(wm.getState(), { type: "window/move", id: "a", x: 500 }).state;
    const out = wm.simulate((m) => m.move("a", { y: 1 }), { state: alt });
    assert.deepEqual([out.state.windows.a.placement.x, out.state.windows.a.placement.y], [500, 1]);
  });
});

describe("undoLabel and redoLabel (#17)", () => {
  test("empty stacks are null; unnamed steps use the catalog title", () => {
    const { wm } = rig();
    assert.deepEqual([wm.undoLabel, wm.redoLabel], [null, null]);
    wm.move("a", { x: 1 });
    assert.equal(wm.undoLabel, "Move window");
    wm.undo();
    assert.deepEqual([wm.undoLabel, wm.redoLabel], [null, "Move window"]);
    wm.redo();
    assert.deepEqual([wm.undoLabel, wm.redoLabel], ["Move window", null]);
  });

  test("unnamed transactions: one title, or the first and how many more kinds", () => {
    const { wm } = rig();
    wm.transaction((m) => { m.move("a", { x: 1 }); m.move("b", { x: 1 }); });
    assert.equal(wm.undoLabel, "Move window");
    wm.transaction((m) => { m.move("a", { x: 2 }); m.resize("b", { width: 5 }); });
    assert.equal(wm.undoLabel, "Move window (+1 more)");
  });

  test("extension commands fall back to their type; the catalog option names them", () => {
    const ext = { "x/ping": (state) => ({ state: { ...state, ping: 1 } }) };
    const wm = createWindowManager({ state: seed(), history: true, extensions: ext, catalog: { "x/ping": { title: "Ping" } } });
    wm.dispatch({ type: "x/ping" });
    assert.equal(wm.undoLabel, "Ping");
    const bare = createWindowManager({ state: seed(), history: true, extensions: ext });
    bare.dispatch({ type: "x/ping" });
    assert.equal(bare.undoLabel, "x/ping");
  });

  test("grouped gestures are one step with the command's title", () => {
    const { wm } = rig();
    for (let i = 1; i <= 5; i += 1) wm.move("a", { x: i, y: i }, { gesture: "g1" });
    assert.equal(wm.undoLabel, "Move window");
    wm.undo();
    assert.equal(x(wm, "a"), 10);
    assert.equal(wm.canUndo, false);
  });

  test("ignored actions never become the label or an undo step; redo survives", () => {
    const { wm } = rig({ history: { ignore: ["window/focus"] } });
    wm.transaction((m) => m.move("a", { x: 1 }), { name: "Nudge" });
    wm.focus("b");
    assert.equal(wm.undoLabel, "Nudge");
    wm.undo();
    assert.equal(wm.redoLabel, "Nudge");
    wm.focus("a");
    assert.equal(wm.redoLabel, "Nudge");
    wm.redo();
    assert.equal(wm.undoLabel, "Nudge");
  });

  test("a transaction of only ignored commands is not an undo step", () => {
    const { wm } = rig({ history: { ignore: ["window/focus", "window/raise"] } });
    wm.transaction((m) => { m.focus("b"); m.raise("a"); }, { name: "Look" });
    assert.equal(wm.canUndo, false);
    assert.equal(wm.undoLabel, null);
    assert.deepEqual(replay(wm.origin, wm.log), wm.getState());
  });

  test("redo is invalidated by a new step", () => {
    const { wm } = rig();
    wm.transaction((m) => m.move("a", { x: 1 }), { name: "One" });
    wm.undo();
    assert.equal(wm.redoLabel, "One");
    wm.move("a", { x: 2 });
    assert.equal(wm.redoLabel, null);
    assert.equal(wm.canRedo, false);
  });

  test("filtered traversal: labels follow the steps that remain", () => {
    const { wm } = rig();
    wm.transaction((m) => m.move("a", { x: 1 }), { name: "A" });
    wm.transaction((m) => m.move("b", { x: 1 }), { name: "B" });
    wm.transaction((m) => m.move("a", { x: 9 }), { name: "C" });
    wm.undo({ where: (commands) => commands.some((c) => c.id === "b") });
    assert.equal(wm.undoLabel, "A");
    assert.equal(wm.redoLabel, "B");
  });

  test("a rejected or simulated transaction does not change labels; load is a labelled step", () => {
    const { wm } = rig();
    wm.transaction((m) => m.move("a", { x: 1 }), { name: "Keep" });
    wm.transaction((m) => m.close("zz"), { name: "Nope" });
    wm.simulate((m) => m.move("a", { x: 2 }));
    assert.equal(wm.undoLabel, "Keep");
    wm.load(seed());
    assert.equal(wm.undoLabel, "Load state");
  });
});

describe("transactions and coalesced gestures (#17)", () => {
  const drag = (wm, token, from, to) => { for (let i = from; i <= to; i += 1) wm.move("a", { x: i, y: i }, { gesture: token }); };

  test("a transaction closes an open gesture: the same token afterwards is a new step", () => {
    const { wm } = rig();
    drag(wm, "g", 1, 3);
    wm.transaction((m) => m.move("b", { x: 50 }), { name: "Nudge" });
    drag(wm, "g", 4, 6);
    assert.equal(x(wm, "a"), 6);
    wm.undo();
    assert.equal(x(wm, "a"), 3, "the second drag was its own step");
    wm.undo();
    assert.equal(x(wm, "b"), 10);
    wm.undo();
    assert.equal(x(wm, "a"), 10);
    assert.equal(wm.canUndo, false);
  });

  test("even a rejected or unchanged transaction closes the open gesture", () => {
    const { wm } = rig();
    drag(wm, "g", 1, 2);
    wm.transaction((m) => m.close("zz"));
    drag(wm, "g", 3, 4);
    wm.undo();
    assert.equal(x(wm, "a"), 2);
  });

  test("gesture-tagged commands inside a transaction are one step and log as the transaction", () => {
    const { wm } = rig();
    wm.transaction((m) => {
      m.move("a", { x: 1, y: 1 }, { gesture: "g" });
      m.move("a", { x: 2, y: 2 }, { gesture: "g" });
    });
    assert.equal(wm.log.length, 2);
    wm.undo();
    assert.equal(x(wm, "a"), 10);
    assert.equal(wm.canUndo, false);
    wm.redo();
    assert.equal(x(wm, "a"), 2);
    assert.deepEqual(replay(wm.origin, wm.log), wm.getState());
  });
});
