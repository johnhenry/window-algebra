import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createWindowManager, createState, update } from "../src/index.mjs";
import { createFrameScheduler } from "../src/browser/index.mjs";

const seed = (...ids) => ids.reduce((s, id) => update(s, { type: "window/create", id, mode: "floating", focus: false, placement: { x: 10, y: 10, width: 200, height: 100 } }).state, createState());
const rig = (options = {}) => createWindowManager({ state: seed("a", "b"), history: true, ...options });
const frames = () => {
  const queue = [];
  return { queue, request: (fn) => queue.push(fn) - 1, step: () => queue.splice(0).forEach((fn) => fn?.()) };
};
const collect = (wm, target, options) => {
  const seen = [];
  const sub = wm.observeWindow(target, (change, info) => seen.push({ ...change, info }), options);
  return { seen, sub };
};

describe("observeWindow: one window by id or reference (#29)", () => {
  test("delivers only when the record changes, with previous and next", () => {
    const wm = rig();
    const { seen } = collect(wm, "a");
    wm.move("a", { x: 50 });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].kind, "changed");
    assert.equal(seen[0].id, "a");
    assert.equal(seen[0].exists, true);
    assert.equal(seen[0].previous.placement.x, 10);
    assert.equal(seen[0].window.placement.x, 50);
    assert.equal(seen[0].window, wm.getState().windows.a);
    assert.equal(seen[0].info.command.type, "window/move");
    assert.equal(seen[0].info.initial, false);
  });

  test("a ref works as the target, a foreign one or a bad one is a TypeError, as is an unknown option", () => {
    const wm = rig();
    const other = createWindowManager();
    const { seen } = collect(wm, wm.ref("a"));
    wm.move("a", { x: 1 });
    assert.equal(seen.length, 1);
    assert.throws(() => wm.observeWindow(other.ref("a"), () => {}), TypeError);
    assert.throws(() => wm.observeWindow("", () => {}), TypeError);
    assert.throws(() => wm.observeWindow(7, () => {}), TypeError);
    assert.throws(() => wm.observeWindow("a", "nope"), TypeError);
    assert.throws(() => wm.observeWindow("a", () => {}, { nope: 1 }), TypeError);
  });

  test("unrelated focus changes and other windows' edits deliver nothing", () => {
    const wm = rig();
    const { seen } = collect(wm, "a");
    wm.focus("b");
    wm.move("b", { x: 99 });
    wm.raise("b");
    wm.createWorkspace("two");
    wm.dispatch({ type: "config/set", gap: 3 });
    assert.deepEqual(seen, []);
    wm.focus("a");
    assert.deepEqual(seen, [], "focusing the target itself does not change its record either");
  });

  test("initial delivery: the current record, or exists: false for a missing target (a distinct case from unchanged)", () => {
    const wm = rig();
    const present = collect(wm, "a", { initial: true });
    assert.equal(present.seen.length, 1);
    assert.equal(present.seen[0].kind, "initial");
    assert.equal(present.seen[0].exists, true);
    assert.equal(present.seen[0].previous, undefined);
    assert.equal(present.seen[0].info.initial, true);
    const missing = collect(wm, "ghost", { initial: true });
    assert.deepEqual([missing.seen[0].kind, missing.seen[0].exists, missing.seen[0].window], ["initial", false, undefined]);
    wm.move("a", { x: 2 });
    wm.focus("b");
    assert.equal(missing.seen.length, 1, "a target that stays missing says nothing more");
    assert.equal(collect(wm, "a").seen.length, 0, "without initial there is no first delivery");
  });

  test("close, then re-create with the same id: removed, then added; identity is the id", () => {
    const wm = rig();
    const { seen } = collect(wm, wm.ref("a"));
    wm.close("a");
    assert.deepEqual(seen.map((c) => [c.kind, c.exists]), [["removed", false]]);
    assert.equal(seen[0].window, undefined);
    assert.equal(seen[0].previous.id, "a");
    wm.close("a");
    assert.equal(seen.length, 1, "closing what is already gone is a rejection, not a change");
    wm.create({ id: "a", mode: "floating" });
    assert.deepEqual(seen.map((c) => c.kind), ["removed", "added"]);
    assert.equal(seen[1].previous, undefined);
  });

  test("close and re-create inside one transaction is a change, marked `reused`", () => {
    const wm = rig();
    const { seen } = collect(wm, "a");
    wm.transaction((s) => {
      s.close("a");
      s.create({ id: "a", mode: "floating", placement: { x: 10, y: 10, width: 200, height: 100 } });
    });
    assert.deepEqual(seen.map((c) => [c.kind, c.reused]), [["changed", true]], "an equal record is still a different window: it says `reused`");
    wm.transaction((s) => {
      s.close("a");
      s.create({ id: "a", mode: "floating", title: "again" });
    });
    assert.deepEqual(seen.map((c) => c.kind), ["changed", "changed"]);
  });

  test("undo and redo restore a window: the target hears added, changed and removed", () => {
    const wm = rig();
    const { seen } = collect(wm, "a");
    wm.move("a", { x: 60 });
    wm.close("a");
    seen.length = 0;
    wm.undo();
    assert.deepEqual(seen.map((c) => c.kind), ["added"]);
    assert.equal(seen[0].window.placement.x, 60);
    assert.equal(seen[0].info.command, null);
    assert.equal(seen[0].info.events[0].type, "history/changed");
    wm.undo();
    assert.deepEqual(seen.map((c) => c.kind), ["added", "changed"]);
    assert.equal(seen[1].window.placement.x, 10);
    wm.redo();
    wm.redo();
    assert.deepEqual(seen.map((c) => c.kind), ["added", "changed", "changed", "removed"]);
  });

  test("load that changes the window is delivered; one that leaves it equal is not", () => {
    const wm = rig();
    const { seen } = collect(wm, "a");
    wm.load(JSON.stringify(wm.getState()));
    assert.equal(seen.length, 0);
    const next = update(wm.getState(), { type: "window/move", id: "a", x: 7 }).state;
    wm.load(next);
    assert.deepEqual(seen.map((c) => c.kind), ["changed"]);
  });

  test("a batch or transaction notifies once: one delivery, previous is the state before the whole step", () => {
    const wm = rig();
    const { seen } = collect(wm, "a");
    const whole = [];
    wm.observe((state, events, command) => whole.push(command.type));
    wm.batch([{ type: "window/move", id: "a", x: 20 }, { type: "window/move", id: "a", x: 30 }, { type: "window/resize", id: "a", width: 250 }]);
    assert.equal(whole.length, 1);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].previous.placement.x, 10);
    assert.equal(seen[0].window.placement.x, 30);
    assert.equal(seen[0].window.placement.width, 250);
  });

  test("a failed transaction delivers nothing (the rejection is a full-listener matter)", () => {
    const wm = rig();
    const { seen } = collect(wm, "a");
    const out = wm.batch([{ type: "window/move", id: "a", x: 20 }, { type: "window/move", id: "ghost", x: 1 }]);
    assert.equal(out.ok, false);
    assert.deepEqual(seen, []);
  });

  test("simulate (command or callback) and rejected commands notify nobody", () => {
    const wm = rig();
    const { seen } = collect(wm, "a");
    let full = 0;
    wm.subscribe(() => (full += 1));
    wm.simulate({ type: "window/move", id: "a", x: 500 });
    wm.simulate((s) => s.move("a", { x: 400 }));
    assert.equal(seen.length, 0);
    assert.equal(full, 0);
    wm.move("ghost", { x: 1 });
    assert.equal(seen.length, 0);
    assert.equal(full, 1, "a full listener still hears the rejection");
  });

  test("reentrant updates: a listener that dispatches never sees a stale or duplicate value, and nesting is depth first", () => {
    const wm = rig();
    const log = [];
    wm.observeWindow("a", (change) => {
      log.push(["first", change.window.placement.x]);
      if (change.window.placement.x === 20) wm.move("a", { x: 21 });
    });
    wm.observeWindow("a", (change) => log.push(["second", change.window.placement.x]));
    wm.move("a", { x: 20 });
    assert.deepEqual(log, [["first", 20], ["first", 21], ["second", 21]]);
    assert.equal(wm.getState().windows.a.placement.x, 21);
  });

  test("custom equality: only the fields you care about", () => {
    const wm = rig();
    const { seen } = collect(wm, "a", { equals: (x, y) => x?.title === y?.title });
    wm.move("a", { x: 3 });
    assert.equal(seen.length, 0);
    wm.dispatch({ type: "window/set-title", id: "a", title: "T" });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].window.placement.x, 3);
    assert.throws(() => wm.observeWindow("a", () => {}, { equals: "loose" }), TypeError);
  });

  test("subscribeWindow returns an unsubscribe function; observeWindow a disposable; both idempotent", () => {
    const wm = rig();
    let count = 0;
    const off = wm.subscribeWindow("a", () => (count += 1));
    wm.move("a", { x: 1 });
    off();
    off();
    wm.move("a", { x: 2 });
    assert.equal(count, 1);
    {
      using sub = wm.observeWindow("a", () => (count += 1));
      wm.move("a", { x: 3 });
      assert.equal(sub.closed, false);
    }
    wm.move("a", { x: 4 });
    assert.equal(count, 2);
  });
});

describe("observeSelector: a typed selection with an equality policy (#29)", () => {
  test("delivers (value, previous, info) only when the selection changes", () => {
    const wm = rig();
    const seen = [];
    wm.observeSelector((s) => s.focus.window, (value, previous, info) => seen.push([value, previous, info.command?.type]));
    wm.move("a", { x: 1 });
    assert.deepEqual(seen, []);
    wm.focus("a");
    wm.focus("b");
    wm.focus("b");
    assert.deepEqual(seen, [["a", null, "window/focus"], ["b", "a", "window/focus"]]);
  });

  test("initial delivery has previous undefined and info.initial", () => {
    const wm = rig();
    const seen = [];
    wm.observeSelector((s) => Object.keys(s.windows).length, (value, previous, info) => seen.push([value, previous, info.initial]), { initial: true });
    wm.create({ id: "c" });
    assert.deepEqual(seen, [[2, undefined, true], [3, 2, false]]);
  });

  test("equality: 'is' (default) treats a new array as a change; 'shallow' and 'deep' do not", () => {
    const wm = rig();
    const counts = { is: 0, shallow: 0, deep: 0, custom: 0 };
    const pick = (s) => ({ ids: Object.keys(s.windows).join(","), n: 1 });
    wm.observeSelector(pick, () => (counts.is += 1));
    wm.observeSelector(pick, () => (counts.shallow += 1), { equals: "shallow" });
    wm.observeSelector((s) => ({ nested: { x: s.windows.a.placement.x } }), () => (counts.deep += 1), { equals: "deep" });
    wm.observeSelector((s) => s.windows.a.placement.x, () => (counts.custom += 1), { equals: (a, b) => Math.abs(a - b) < 5 });
    wm.focus("a");
    assert.deepEqual(counts, { is: 1, shallow: 0, deep: 0, custom: 0 });
    wm.move("a", { x: 12 });
    assert.equal(counts.deep, 1);
    assert.equal(counts.custom, 0, "within tolerance");
    wm.move("a", { x: 40 });
    assert.equal(counts.custom, 1);
  });

  test("selector errors: reported to onError, never thrown at the command; the observation stays open and the value counts as unchanged", () => {
    const wm = rig();
    const errors = [];
    const seen = [];
    wm.observeSelector(
      (s) => {
        if (s.windows.a.placement.x === 13) throw new Error("bad selection");
        return s.windows.a.placement.x;
      },
      (value) => seen.push(value),
      { onError: (error) => errors.push(error.message) },
    );
    wm.move("a", { x: 12 });
    const out = wm.move("a", { x: 13 });
    assert.equal(out.ok, true);
    wm.move("a", { x: 14 });
    assert.deepEqual(errors, ["bad selection"]);
    assert.deepEqual(seen, [12, 14]);
  });

  test("a selector that throws on the first read reports it (initial) and recovers", () => {
    const wm = rig();
    const errors = [];
    const seen = [];
    let broken = true;
    wm.observeSelector(() => {
      if (broken) throw new Error("not yet");
      return 1;
    }, (value, previous) => seen.push([value, previous]), { initial: true, onError: (e) => errors.push(e.message) });
    assert.deepEqual(errors, ["not yet"]);
    broken = false;
    wm.focus("a");
    assert.deepEqual(seen, [[1, undefined]]);
  });

  test("without onError a selector error is rethrown asynchronously, not at the dispatch", () => {
    const wm = rig();
    const real = globalThis.queueMicrotask;
    const queued = [];
    globalThis.queueMicrotask = (fn) => queued.push(fn);
    let out;
    try {
      wm.observeSelector(() => {
        throw new Error("async boom");
      }, () => {});
      out = wm.focus("a");
    } finally {
      globalThis.queueMicrotask = real;
    }
    assert.equal(out.ok, true);
    assert.equal(queued.length, 2, "once for the first read, once for the notification");
    assert.throws(() => queued[1](), /async boom/);
  });

  test("ID reuse in a selector: closing and re-creating is just a value change", () => {
    const wm = rig();
    const seen = [];
    wm.observeSelector((s) => s.windows.a?.title ?? null, (value) => seen.push(value));
    wm.dispatch({ type: "window/set-title", id: "a", title: "one" });
    wm.close("a");
    wm.create({ id: "a", title: "two", mode: "floating" });
    assert.deepEqual(seen, ["one", null, "two"]);
  });

  test("a bad selector or listener is a TypeError", () => {
    const wm = rig();
    assert.throws(() => wm.observeSelector(7, () => {}), TypeError);
    assert.throws(() => wm.observeSelector(() => 1, 7), TypeError);
  });
});

describe("scheduled observation (#29, aligned with constrain#23)", () => {
  test("a burst coalesces to one delivery with the last value; a return to the starting value delivers nothing", () => {
    const wm = rig();
    const f = frames();
    const schedule = createFrameScheduler(f.request);
    const seen = [];
    wm.observeSelector((s) => s.windows.a.placement.x, (value, previous) => seen.push([value, previous]), { schedule });
    wm.move("a", { x: 11 });
    wm.move("a", { x: 12 });
    wm.move("a", { x: 13 });
    assert.deepEqual(seen, []);
    f.step();
    assert.deepEqual(seen, [[13, 10]]);
    wm.move("a", { x: 50 });
    wm.move("a", { x: 13 });
    f.step();
    assert.equal(seen.length, 1, "back to the last delivered value: nothing to say");
  });

  test("unchanged selections schedule no work at all", () => {
    const wm = rig();
    let scheduled = 0;
    wm.observeSelector((s) => s.windows.a.placement.x, () => {}, { schedule: () => (scheduled += 1) });
    wm.focus("b");
    wm.move("b", { x: 70 });
    wm.createWorkspace("w");
    assert.equal(scheduled, 0);
    wm.move("a", { x: 70 });
    assert.equal(scheduled, 1);
  });

  test("flush delivers now, cancel drops, dispose before the frame delivers nothing", () => {
    const wm = rig();
    const f = frames();
    const schedule = createFrameScheduler(f.request);
    const seen = [];
    const sub = wm.observeWindow("a", (change) => seen.push(change.window.placement.x), { schedule });
    wm.move("a", { x: 31 });
    sub.flush();
    assert.deepEqual(seen, [31]);
    wm.move("a", { x: 32 });
    sub.cancel();
    f.step();
    assert.deepEqual(seen, [31]);
    wm.move("a", { x: 33 });
    sub.dispose();
    f.step();
    assert.deepEqual(seen, [31]);
  });

  test("target deletion, rollback, simulation and undo under a scheduler", () => {
    const wm = rig();
    const f = frames();
    const schedule = createFrameScheduler(f.request);
    const kinds = [];
    wm.observeWindow("a", (change) => kinds.push(change.kind), { schedule });
    wm.simulate((s) => s.move("a", { x: 99 }));
    wm.batch([{ type: "window/move", id: "a", x: 1 }, { type: "window/move", id: "ghost", x: 1 }]);
    f.step();
    assert.deepEqual(kinds, []);
    wm.close("a");
    f.step();
    wm.undo();
    f.step();
    assert.deepEqual(kinds, ["removed", "added"]);
  });

  test("a reentrant edit from a scheduled listener is delivered by the next task, not recursively", () => {
    const wm = rig();
    const f = frames();
    const schedule = createFrameScheduler(f.request);
    const seen = [];
    wm.observeSelector((s) => s.windows.a.placement.x, (value) => {
      seen.push(value);
      if (value === 40) wm.move("a", { x: 41 });
    }, { schedule });
    wm.move("a", { x: 40 });
    f.step();
    assert.deepEqual(seen, [40]);
    f.step();
    assert.deepEqual(seen, [40, 41]);
  });

  test("cancellation before a scheduled render: disposing the manager stops both the render and the observation", () => {
    const f = frames();
    const schedule = createFrameScheduler(f.request);
    const commits = [];
    const wm = createWindowManager({ state: seed("a"), schedule, renderer: { commit: () => commits.push(1) } });
    const seen = [];
    wm.observeWindow("a", (c) => seen.push(c.kind), { schedule });
    wm.move("a", { x: 5 });
    wm.dispose();
    f.step();
    assert.deepEqual([commits.length, seen.length], [0, 0]);
  });

  test("the render still happens when only the observation is disposed", () => {
    const f = frames();
    const schedule = createFrameScheduler(f.request);
    const commits = [];
    const wm = createWindowManager({ state: seed("a"), schedule, renderer: { commit: () => commits.push(1) } });
    wm.observeWindow("a", () => assert.fail("disposed")).dispose();
    wm.move("a", { x: 5 });
    f.step();
    assert.equal(commits.length, 1);
  });
});
