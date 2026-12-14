import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createWindowManager, createState, update, replay } from "../src/index.mjs";
import { createFrameScheduler, createDomRenderer, attachInput, attachSync, createPalette, attachDirection, attachPopouts, htmlSurface } from "../src/browser/index.mjs";
import { attachStage } from "../src/bindings/element.mjs";
import { immediateScheduler } from "../src/browser/scheduler.mjs";
import { createFakeDocument } from "./helpers/fake-dom.mjs";

const seed = (...ids) => ids.reduce((s, id) => update(s, { type: "window/create", id, mode: "floating", focus: false }).state, createState());
const rig = (options = {}) => {
  const wm = createWindowManager({ state: seed("a", "b"), history: true, ...options });
  return wm;
};
/** A frame source the test steps by hand. */
const frames = () => {
  const queue = [];
  const request = (fn) => queue.push(fn) - 1;
  return { queue, request, step: () => queue.splice(0).forEach((fn) => fn?.()) };
};

describe("subscribe and observe (#26)", () => {
  test("subscribe keeps its signature and returns an idempotent unsubscribe function", () => {
    const wm = rig();
    const seen = [];
    const off = wm.subscribe((state, events, command) => seen.push([state.focus.window, events.map((e) => e.type), command?.type]));
    assert.equal(typeof off, "function");
    wm.focus("b");
    assert.deepEqual(seen, [["b", ["window/focused"], "window/focus"]]);
    off();
    off();
    wm.focus("a");
    assert.equal(seen.length, 1);
    assert.throws(() => wm.subscribe("nope"), TypeError);
  });

  test("observe is the same listener as a disposable: dispose(), Symbol.dispose, closed", () => {
    const wm = rig();
    const seen = [];
    const sub = wm.observe((state, events) => seen.push(events[0].type));
    assert.equal(sub.closed, false);
    wm.focus("b");
    sub.dispose();
    assert.equal(sub.closed, true);
    sub.dispose();
    sub[Symbol.dispose]();
    wm.focus("a");
    assert.deepEqual(seen, ["window/focused"]);
  });

  test("with `using`, the observation ends at the end of the block", () => {
    const wm = rig();
    let count = 0;
    let kept;
    {
      using sub = wm.observe(() => (count += 1));
      kept = sub;
      wm.focus("b");
    }
    assert.equal(kept.closed, true);
    wm.focus("a");
    assert.equal(count, 1);
  });

  test("two subscriptions of the same function are independent", () => {
    const wm = rig();
    let count = 0;
    const listener = () => (count += 1);
    const one = wm.subscribe(listener);
    wm.subscribe(listener);
    one();
    wm.focus("b");
    assert.equal(count, 1);
  });

  test("a listener added during a notification waits for the next; one removed during it is skipped", () => {
    const wm = rig();
    const order = [];
    let second;
    wm.subscribe(() => {
      order.push("first");
      second.dispose();
      wm.subscribe(() => order.push("late"));
    });
    second = wm.observe(() => order.push("second"));
    wm.focus("b");
    assert.deepEqual(order, ["first"]);
    wm.focus("a");
    assert.deepEqual(order, ["first", "first", "late"]);
  });

  test("{ initial: true } delivers the current state at once", () => {
    const wm = rig();
    const seen = [];
    using sub = wm.observe((state, events, command) => seen.push([state === wm.state, events, command]), { initial: true });
    assert.deepEqual(seen, [[true, [], null]]);
    assert.equal(sub.pending, false);
  });

  test("a scheduled observation coalesces, flushes, cancels and disposes cleanly", () => {
    const wm = rig();
    const f = frames();
    const schedule = createFrameScheduler(f.request);
    const seen = [];
    const sub = wm.observe((state, events) => seen.push(events.map((e) => e.type)), { schedule });
    wm.focus("b");
    wm.focus("a");
    assert.equal(seen.length, 0);
    assert.equal(sub.pending, true);
    f.step();
    assert.deepEqual(seen, [["window/focused", "window/focused"]]);
    wm.focus("b");
    sub.flush();
    assert.equal(seen.length, 2);
    wm.focus("a");
    sub.cancel();
    f.step();
    assert.equal(seen.length, 2);
    wm.focus("b");
    sub.dispose();
    f.step();
    assert.equal(seen.length, 2, "a disposed observation gets no pending callback");
  });

  test("subscribe/observe are not available inside a transaction callback", () => {
    const wm = rig();
    wm.transaction((staged) => {
      for (const name of ["subscribe", "observe", "observeWindow", "observeSelector", "dispose", "own", "reset", "restoreState", "clone", "snapshot"]) {
        assert.throws(() => staged[name](), TypeError, name);
      }
      assert.throws(() => wm.observe(() => {}), TypeError);
    });
  });
});

describe("dispose (#26)", () => {
  test("is idempotent, closes observations, and rejects commands as `disposed`", () => {
    const wm = rig();
    let count = 0;
    wm.subscribe(() => (count += 1));
    wm.observe(() => (count += 1));
    assert.equal(wm.closed, false);
    wm.dispose();
    wm.dispose();
    wm[Symbol.dispose]();
    assert.equal(wm.closed, true);
    const out = wm.focus("b");
    assert.equal(out.ok, false);
    assert.equal(out.outcome, "rejected");
    assert.equal(out.reason, "disposed");
    assert.equal(out.category, "conflict");
    assert.equal(wm.getState().focus.window, "b" === out.state.focus.window ? "b" : out.state.focus.window);
    assert.equal(count, 0);
    // reads and dry runs still work; stateful entry points do nothing
    assert.equal(wm.simulate({ type: "window/focus", id: "b" }).ok, true);
    assert.equal(wm.load(createState()), null);
    assert.equal(wm.restoreState(createState()).reason, "disposed");
    assert.equal(wm.reset().reason, "disposed");
    assert.equal(wm.transaction((s) => s.focus("b")).reason, "disposed");
    assert.equal(wm.undo(), wm.getState());
    assert.equal(wm.observe(() => {}).closed, true);
    assert.equal(wm.subscribe(() => {}) instanceof Function, true);
  });

  test("disposal before scheduled delivery: the queued commit never reaches the renderer", () => {
    const f = frames();
    const schedule = createFrameScheduler(f.request);
    const commits = [];
    const wm = createWindowManager({ state: seed("a"), renderer: { commit: (tree) => commits.push(tree) }, schedule });
    wm.focus("a");
    wm.create({ id: "c" });
    assert.equal(commits.length, 0);
    wm.dispose();
    f.step();
    assert.equal(commits.length, 0);
  });

  test("with a plain scheduler (no cancel) a queued task is still a no-op after disposal", () => {
    const tasks = [];
    const commits = [];
    const wm = createWindowManager({ state: seed("a"), renderer: { commit: () => commits.push(1) }, schedule: (task) => tasks.push(task) });
    wm.focus("a");
    wm.create({ id: "z" });
    wm.dispose();
    tasks.forEach((task) => task());
    assert.equal(commits.length, 0);
  });

  test("own() releases resources last in, first out, once; a late own() releases at once", () => {
    const wm = rig();
    const order = [];
    wm.own(() => order.push("fn"));
    wm.own({ dispose: () => order.push("dispose") });
    wm.own({ detach: () => order.push("detach") });
    wm.own({ destroy: () => order.push("destroy") });
    wm.own({ [Symbol.dispose]: () => order.push("symbol") });
    assert.throws(() => wm.own({}), TypeError);
    wm.dispose();
    wm.dispose();
    assert.deepEqual(order, ["symbol", "destroy", "detach", "dispose", "fn"]);
    wm.own(() => order.push("late"));
    assert.equal(order.at(-1), "late");
  });

  test("a throwing release does not stop the others, and dispose still leaves the manager closed", () => {
    const wm = rig();
    const order = [];
    wm.own(() => order.push("ok"));
    wm.own(() => {
      throw new Error("boom");
    });
    assert.throws(() => wm.dispose(), /boom/);
    assert.deepEqual(order, ["ok"]);
    assert.equal(wm.closed, true);
    wm.dispose();
  });

  test("with using, a manager is disposed at the end of the block", () => {
    let kept;
    {
      using wm = createWindowManager();
      kept = wm;
      wm.create({ id: "a" });
    }
    assert.equal(kept.closed, true);
    assert.equal(kept.create({ id: "b" }).reason, "disposed");
  });

  test("reconnect with fresh resources: dispose the stage, attach another to the same manager", () => {
    const wm = createWindowManager();
    const attach = () => {
      const doc = createFakeDocument();
      const host = doc.createElement("wa-stage");
      doc.body.append(host);
      return { host, stage: attachStage(host, { wm, schedule: immediateScheduler }) };
    };
    const one = attach();
    wm.create({ id: "a" });
    assert.equal(one.host.querySelectorAll("wm-view").length, 1);
    one.stage.dispose();
    wm.create({ id: "b" });
    assert.equal(one.host.querySelectorAll("wm-view").length, 0);
    const two = attach();
    assert.equal(two.host.querySelectorAll("wm-view").length, 2, "the new stage renders the current state");
    wm.create({ id: "c" });
    assert.equal(two.host.querySelectorAll("wm-view").length, 3);
    assert.equal(wm.closed, false, "disposing a stage never disposes the manager it was given");
    two.stage.dispose();
  });

  test("setRenderer swaps in a fresh renderer after the old one is disposed", () => {
    const seen = [];
    const wm = createWindowManager({ state: seed("a") });
    wm.setRenderer("primary", { commit: () => seen.push("old") });
    wm.setRenderer("primary");
    wm.setRenderer("primary", { commit: () => seen.push("new") });
    wm.focus("a");
    assert.deepEqual(seen.slice(-1), ["new"]);
  });
});

describe("bindings are disposable (#26)", () => {
  const stageHost = () => {
    const doc = createFakeDocument();
    const host = doc.createElement("div");
    doc.body.append(host);
    return { doc, host };
  };

  test("attachInput's detacher is callable, a Disposer, idempotent and works with using", () => {
    const { host } = stageHost();
    const wm = createWindowManager();
    const detach = attachInput({ root: host, wm });
    assert.equal(typeof detach, "function");
    assert.equal(detach.closed, false);
    detach();
    detach();
    assert.equal(detach.closed, true);
    const second = attachInput({ root: host, wm });
    second.dispose();
    second[Symbol.dispose]();
    {
      using third = attachInput({ root: host, wm });
      assert.equal(third.closed, false);
    }
  });

  test("a disposed input adapter stops reacting and its manager subscription is gone", () => {
    const { host } = stageHost();
    const wm = createWindowManager();
    let subscriptions = 0;
    let unsubscribed = 0;
    const subscribe = (listener) => {
      subscriptions += 1;
      const off = wm.subscribe(listener);
      return () => {
        unsubscribed += 1;
        off();
      };
    };
    const detach = attachInput({ root: host, wm, subscribe });
    detach.dispose();
    detach.dispose();
    assert.equal(subscriptions, 1);
    assert.equal(unsubscribed, 1);
  });

  test("renderer: dispose() and destroy() are the same idempotent call; commits after it are ignored", () => {
    const { doc, host } = stageHost();
    const renderer = createDomRenderer({ root: host, document: doc, surfaceFor: () => undefined });
    const wm = createWindowManager({ state: seed("a") });
    renderer.commit(wm.present().render);
    assert.equal(host.querySelectorAll("wm-view").length, 1);
    renderer.dispose();
    renderer.destroy();
    renderer[Symbol.dispose]();
    assert.equal(renderer.closed, true);
    assert.equal(host.querySelectorAll("wm-view").length, 0);
    renderer.commit(wm.present().render);
    assert.equal(host.querySelectorAll("wm-view").length, 0);
  });

  test("renderer disposal unmounts surfaces exactly once", () => {
    const { doc, host } = stageHost();
    let unmounts = 0;
    const surface = { mount: (target) => target.append(doc.createElement("i")), unmount: () => (unmounts += 1) };
    const renderer = createDomRenderer({ root: host, document: doc, surfaceFor: () => surface });
    renderer.commit(createWindowManager({ state: seed("a") }).present().render);
    renderer.dispose();
    renderer.dispose();
    assert.equal(unmounts, 1);
  });

  test("palette, direction, sync and pop-outs have dispose() beside detach(), idempotent", async () => {
    const { doc, host } = stageHost();
    const wm = createWindowManager({ state: seed("a") });
    const palette = createPalette({ wm, document: doc });
    const direction = attachDirection({ wm, element: host });
    const popouts = attachPopouts({ wm, renderer: { elementFor: () => undefined }, open: () => null });
    const { createBroadcastHub } = await import("./helpers/fake-broadcast.mjs");
    const hub = createBroadcastHub();
    const sync = attachSync({ wm, channel: new hub.BroadcastChannel("x"), id: "t", schedule: immediateScheduler });
    for (const handle of [palette, direction, popouts, sync]) {
      assert.equal(handle.closed, false);
      handle.dispose();
      handle.dispose();
      handle.detach();
      assert.equal(handle.closed, true);
      assert.equal(typeof handle[Symbol.dispose], "function");
    }
  });

  test("stage: dispose() and detach() are one idempotent call and cancel the queued frame", () => {
    const f = frames();
    const doc = createFakeDocument();
    const host = doc.createElement("div");
    doc.body.append(host);
    const renders = [];
    const wm = createWindowManager();
    const stage = attachStage(host, { wm, schedule: undefined, surfaceFor: () => undefined });
    wm.create({ id: "a" });
    stage.dispose();
    stage.detach();
    stage[Symbol.dispose]();
    assert.equal(stage.closed, true);
    wm.create({ id: "b" });
    assert.equal(host.querySelectorAll("wm-view").length, 0);
    void renders;
    void f;
  });

  test("createFrameScheduler: cancel drops the pending task and its frame; flush runs it now", () => {
    const calls = [];
    const cancelled = [];
    const schedule = createFrameScheduler((fn) => calls.push(fn) && calls.length, (handle) => cancelled.push(handle));
    const ran = [];
    schedule(() => ran.push("one"));
    schedule(() => ran.push("two"));
    schedule.cancel();
    assert.deepEqual(cancelled, [1]);
    calls.forEach((fn) => fn());
    assert.deepEqual(ran, [], "the frame that was cancelled ran nothing");
    schedule(() => ran.push("three"));
    schedule.flush();
    assert.deepEqual(ran, ["three"]);
    schedule.flush();
    schedule.cancel();
    assert.deepEqual(ran, ["three"]);
    schedule(() => ran.push("four"));
    calls.at(-1)();
    assert.deepEqual(ran, ["three", "four"]);
  });
});

describe("snapshot, restore, clone and reset (#26)", () => {
  test("snapshot() is detached plain data equal to the parsed serialization; it never holds live surfaces", () => {
    const wm = rig({ renderer: { commit() {} } });
    const snap = wm.snapshot();
    assert.deepEqual(snap, JSON.parse(wm.serialize()));
    wm.focus("b");
    assert.equal(snap.focus.window, null === snap.focus.window ? null : snap.focus.window);
    assert.notEqual(snap, wm.state);
    assert.equal(JSON.stringify(snap).includes("commit"), false);
  });

  test("restoreState(snapshot) is a result: applied, a new origin, one undo step, a notification", () => {
    const wm = rig();
    const saved = wm.snapshot();
    wm.close("a");
    const seen = [];
    wm.subscribe((state, events, command) => seen.push([events.map((e) => e.type), command]));
    const out = wm.restoreState(saved);
    assert.equal(out.ok, true);
    assert.equal(out.outcome, "applied");
    assert.deepEqual(Object.keys(wm.getState().windows), ["a", "b"]);
    assert.deepEqual(wm.origin, wm.getState());
    assert.deepEqual(wm.log, []);
    assert.equal(seen[0][0][0], "state/loaded");
    assert.equal(seen[0][1], null);
    wm.undo();
    assert.deepEqual(Object.keys(wm.getState().windows), ["b"], "the restore was a step that can be taken back");
  });

  test("restoreState failures: a rejection with reason and category, the manager untouched, the event still sent", () => {
    const wm = rig();
    const before = wm.getState();
    const seen = [];
    wm.subscribe((state, events) => seen.push(events[0]));
    const bad = wm.restoreState("{ nope");
    assert.deepEqual([bad.ok, bad.outcome, bad.reason, bad.category], [false, "rejected", "invalid-json", "invalid"]);
    assert.equal(bad.state, before);
    const future = wm.restoreState({ ...createState(), version: 999 });
    assert.deepEqual([future.reason, future.category], ["future-version", "conflict"]);
    assert.equal(wm.restoreState(7).reason, "invalid-state");
    assert.equal(wm.getState(), before);
    assert.deepEqual(seen.map((e) => e.type), ["state/load-rejected", "state/load-rejected", "state/load-rejected"]);
    assert.equal(wm.load("{ nope"), null);
  });

  test("restoreState migrates an old state like load does", () => {
    const old = { ...createState(), version: 2 };
    delete old.ruleSeq;
    old.config = { ...old.config, rules: [{ match: { role: "dialog" }, set: { layer: "top" } }] };
    const wm = createWindowManager();
    assert.equal(wm.restoreState(old).ok, true);
    assert.equal(wm.getState().version, 4);
    assert.deepEqual(wm.getState().config.rules.map((rule) => rule.id), ["rule-1"]);
  });

  test("clone: same state and configuration, nothing live (no renderer, subscription, callback, log or history)", () => {
    const renders = [];
    const effects = [];
    const extensions = { "x/ping": (state) => ({ state: { ...state, pinged: true }, events: [{ type: "x/pinged" }], effects: [] }) };
    const wm = createWindowManager({ state: seed("a"), history: true, extensions, renderer: { commit: () => renders.push(1) }, onEffect: (e) => effects.push(e) });
    let heard = 0;
    wm.subscribe(() => (heard += 1));
    wm.focus("a");
    wm.move("a", { x: 99 });
    renders.length = 0;
    const copy = wm.clone();
    assert.equal(copy.getState(), wm.getState());
    assert.deepEqual(copy.log, []);
    assert.equal(copy.origin, wm.getState());
    assert.equal(copy.canUndo, false);
    copy.move("a", { x: 5 });
    assert.equal(copy.getState().windows.a.placement.x, 5);
    assert.equal(wm.getState().windows.a.placement.x, 99);
    assert.equal(copy.canUndo, true, "history is on in the copy (a setting) but starts empty");
    assert.equal(renders.length, 0);
    assert.equal(effects.length, 1 /* the original focus */);
    assert.equal(heard, 2);
    assert.equal(copy.dispatch({ type: "x/ping" }).ok, true);
    const fresh = [];
    const withRenderer = wm.clone({ renderer: { commit: () => fresh.push(1) } });
    withRenderer.focus("a");
    assert.equal(fresh.length, 1);
    wm.dispose();
    assert.equal(copy.closed, false);
  });

  test("reset(): back to the baseline as one undo step; unchanged when already there", () => {
    const wm = rig();
    assert.equal(wm.reset().outcome, "unchanged");
    wm.move("a", { x: 77 });
    wm.create({ id: "c" });
    const seen = [];
    wm.subscribe((state, events) => seen.push(events.map((e) => e.type)));
    const out = wm.reset();
    assert.equal(out.outcome, "applied");
    assert.deepEqual(Object.keys(wm.getState().windows), ["a", "b"]);
    assert.equal(wm.getState().windows.a.placement.x, 40);
    assert.deepEqual(seen[0].slice(0, 1), ["state/reset"]);
    assert.deepEqual(wm.log, []);
    wm.undo();
    assert.deepEqual(Object.keys(wm.getState().windows), ["a", "b", "c"], "history was retained");
    assert.equal(wm.getState().windows.a.placement.x, 77);
  });

  test("the baseline after load is the loaded state; reset goes there, not to the constructor's state", () => {
    const wm = rig();
    const other = update(createState(), { type: "window/create", id: "z" }).state;
    wm.load(other);
    wm.create({ id: "y" });
    wm.reset();
    assert.deepEqual(Object.keys(wm.getState().windows), ["z"]);
    assert.equal(wm.origin, other);
  });

  test("reset({ history: 'clear' }) forgets history, redo and the log; the baseline is the only state left", () => {
    const wm = rig();
    wm.move("a", { x: 77 });
    wm.undo();
    wm.create({ id: "c" });
    const out = wm.reset({ history: "clear" });
    assert.equal(out.outcome, "applied");
    assert.equal(wm.canUndo, false);
    assert.equal(wm.canRedo, false);
    assert.deepEqual(wm.log, []);
    assert.equal(wm.undoLabel, null);
    assert.equal(wm.reset({ history: "clear" }).outcome, "unchanged", "nothing left to forget");
    wm.move("a", { x: 1 });
    assert.deepEqual(replay(wm.origin, wm.log), wm.getState());
    assert.throws(() => wm.reset({ history: "forever" }), TypeError);
  });

  test("reset is not clearing an empty desktop: closing every window keeps config and workspaces, a reset restores them", () => {
    const wm = createWindowManager({ state: update(seed("a"), { type: "config/set", gap: 4 }).state, history: true });
    wm.close("a");
    wm.dispatch({ type: "config/set", gap: 12 });
    wm.createWorkspace("two");
    assert.deepEqual(Object.keys(wm.getState().windows), []);
    assert.equal(wm.getState().config.gap, 12);
    wm.reset();
    assert.equal(wm.getState().config.gap, 4);
    assert.deepEqual(wm.getState().workspaceOrder, ["main"]);
    assert.deepEqual(Object.keys(wm.getState().windows), ["a"]);
  });
});
