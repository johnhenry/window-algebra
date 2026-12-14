import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createWindowManager, createState, replay, update } from "../src/index.mjs";
import { spawnSync } from "node:child_process";

const make = (options = {}) => {
  const wm = createWindowManager({ history: true, ...options });
  wm.create({ id: "a", title: "A", mode: "floating", placement: { x: 10, y: 20, width: 300, height: 200 } });
  wm.create({ id: "b", title: "B" });
  return wm;
};

describe("stable manager-owned window references (#23)", () => {
  test("wm.ref(id) is the same frozen object every time, and wm.refs lists the live windows' refs", () => {
    const wm = make();
    const a = wm.ref("a");
    assert.equal(wm.ref("a"), a);
    assert.equal(a.id, "a");
    assert.ok(Object.isFrozen(a));
    assert.deepEqual(wm.refs.map((r) => r.id), ["a", "b"]);
    assert.equal(wm.refs[0], a);
    assert.ok(Object.isFrozen(wm.refs));
    assert.equal(String(a), "a");
    assert.equal(JSON.stringify({ r: a }), '{"r":"a"}');
  });

  test("a ref does not retain a state record: window is looked up live, so immutable updates are seen", () => {
    const wm = make();
    const a = wm.ref("a");
    const old = a.window;
    wm.move("a", { x: 99 });
    assert.equal(old.placement.x, 10, "the old immutable record is unchanged");
    assert.equal(a.window.placement.x, 99);
    assert.notEqual(a.window, old);
    assert.equal(a.exists, true);
  });

  test("methods accept an id or a ref; the log and serialized commands keep plain ids", () => {
    const wm = make();
    const a = wm.ref("a");
    const b = wm.ref("b");
    wm.focus(a);
    assert.equal(wm.getState().focus.window, "a");
    wm.edit(a, { x: 5, width: 111 });
    wm.move(a, { y: 6 });
    wm.resize(a, { height: 7 });
    wm.raise(a);
    wm.swap(a, b);
    wm.setMode(b, "floating");
    wm.moveBefore(b, a);
    wm.minimize(b);
    wm.restore(b);
    wm.close(b);
    for (const command of wm.log) {
      for (const key of ["id", "target"]) if (key in command) assert.equal(typeof command[key], "string", `${command.type}.${key}`);
    }
    assert.ok(wm.log.some((c) => c.type === "window/swap" && c.id === "a" && c.target === "b"));
    const json = JSON.stringify(wm.log);
    assert.deepEqual(replay(wm.origin, JSON.parse(json)), wm.getState());
    assert.equal(wm.getState().windows.b, undefined);
  });

  test("dispatch normalizes refs in id and target too (never serialized as objects)", () => {
    const wm = make();
    wm.dispatch({ type: "window/swap", id: wm.ref("a"), target: wm.ref("b") });
    assert.deepEqual(wm.log.at(-1), { type: "window/swap", id: "a", target: "b" });
    const out = wm.simulate({ type: "window/focus", id: wm.ref("b") });
    assert.equal(out.state.focus.window, "b");
  });

  test("scratchpad and optional-id methods accept refs and still work without one", () => {
    const wm = make();
    wm.toScratchpad(wm.ref("b"));
    wm.toggleScratchpad(wm.ref("b"));
    wm.swapNext(wm.ref("a"));
    wm.toggleScratchpad();
    assert.equal(typeof wm.log.find((c) => c.type === "scratchpad/toggle").id, "string");
  });

  test("missing ids: a ref may name a window that does not exist yet; using it is the normal unknown-window rejection", () => {
    const wm = make();
    const rejected = [];
    const watched = createWindowManager({ onRejected: (r) => rejected.push(r.reason) });
    const ghost = wm.ref("ghost");
    assert.equal(ghost.exists, false);
    assert.equal(ghost.window, undefined);
    assert.deepEqual(wm.refs.map((r) => r.id), ["a", "b"], "refs lists live windows only");
    assert.equal(wm.focus(ghost).events[0].reason, "unknown-window");
    assert.equal(wm.edit(ghost, { x: 1 }).events[0].reason, "unknown-window");
    assert.equal(wm.focus("ghost").events[0].reason, "unknown-window");
    watched.focus(watched.ref("nobody"));
    assert.deepEqual(rejected, ["unknown-window"]);
    wm.create({ id: "ghost" });
    assert.equal(ghost.exists, true);
  });

  test("wm.ref rejects anything that is not a non-empty id or one of its own refs (TypeError)", () => {
    const wm = make();
    for (const bad of ["", 5, null, undefined, {}, { id: "a" }]) assert.throws(() => wm.ref(bad), TypeError, String(bad));
    assert.equal(wm.ref(wm.ref("a")), wm.ref("a"));
  });

  test("closing a window: the ref lives on, reports exists=false, and rejects like a missing id", () => {
    const wm = make();
    const b = wm.ref("b");
    wm.close(b);
    assert.equal(b.exists, false);
    assert.equal(b.window, undefined);
    assert.equal(wm.focus(b).events[0].reason, "unknown-window");
    assert.deepEqual(wm.refs.map((r) => r.id), ["a"]);
  });

  test("recreated under the same id: the same ref now names the new window (identity is the id, not the record)", () => {
    const wm = make();
    const b = wm.ref("b");
    const first = b.window;
    wm.close(b);
    wm.create({ id: "b", title: "B again" });
    assert.equal(wm.ref("b"), b);
    assert.equal(b.exists, true);
    assert.equal(b.window.title, "B again");
    assert.equal(first.title, "B", "the retained record is still the old one");
    wm.focus(b);
    assert.equal(wm.getState().focus.window, "b");
  });

  test("undo and redo: refs follow the id through history", () => {
    const wm = make();
    const b = wm.ref("b");
    wm.close(b);
    assert.equal(b.exists, false);
    wm.undo();
    assert.equal(b.exists, true);
    assert.equal(wm.simulate({ type: "window/focus", id: b }).events.some((e) => e.type === "command/rejected"), false);
    wm.redo();
    assert.equal(b.exists, false);
  });

  test("load / restore: refs follow ids across a replaced state", () => {
    const wm = make();
    const saved = wm.serialize();
    const a = wm.ref("a");
    wm.close(a);
    assert.equal(a.exists, false);
    wm.load(saved);
    assert.equal(a.exists, true);
    assert.equal(wm.ref("a"), a);
    const fresh = createWindowManager();
    fresh.load(saved);
    assert.deepEqual(fresh.refs.map((r) => r.id), ["a", "b"]);
    assert.notEqual(fresh.ref("a"), a, "a different manager owns different refs");
  });

  test("foreign refs are refused: a command/rejected event (foreign-reference), no state change, no log entry", () => {
    const wm = make();
    const other = make();
    const rejected = [];
    const watched = make({ onRejected: (r, c) => rejected.push([r.reason, c.type]) });
    const foreign = other.ref("a");
    const before = wm.getState();
    const out = wm.focus(foreign);
    assert.equal(out.state, before);
    assert.equal(out.events[0].type, "command/rejected");
    assert.equal(out.events[0].reason, "foreign-reference");
    assert.equal(wm.edit(foreign, { x: 1 }).events[0].reason, "foreign-reference");
    assert.equal(wm.swap(wm.ref("a"), foreign).events[0].reason, "foreign-reference");
    assert.equal(wm.dispatch({ type: "window/close", id: foreign }).events[0].reason, "foreign-reference");
    assert.equal(wm.simulate({ type: "window/close", id: foreign }).events[0].reason, "foreign-reference");
    assert.equal(wm.getState(), before);
    assert.equal(wm.log.length, 2);
    watched.close(foreign);
    assert.deepEqual(rejected, [["foreign-reference", "window/close"]]);
    assert.throws(() => wm.ref(foreign), TypeError);
    assert.equal(wm.rect(foreign).reason, "foreign-reference");
    assert.equal(wm.placement(foreign), undefined);
  });

  test("refs in create's parent and anchor.to are stored as plain ids: modal blocking and the close cascade work", () => {
    const wm = make();
    const a = wm.ref("a");
    wm.create({ id: "dlg", parent: a, role: "dialog", modal: true });
    wm.create({ id: "tip", role: "tooltip", anchor: { to: wm.ref("b"), side: "top" } });
    assert.equal(wm.getState().windows.dlg.parent, "a");
    assert.equal(typeof wm.getState().windows.dlg.parent, "string");
    assert.equal(wm.getState().windows.tip.anchor.to, "b");
    assert.equal(typeof wm.getState().windows.tip.anchor.to, "string");
    assert.deepEqual(JSON.parse(JSON.stringify(wm.log)).map((c) => c.parent ?? c.anchor?.to).filter(Boolean), ["a", "b"]);
    assert.ok(wm.log.every((c) => c.parent === undefined || typeof c.parent === "string"));
    // the modal dialog blocks its parent, as it would with a plain id
    assert.equal(wm.focus("a").events.some((e) => e.type === "window/focused" && e.id === "a"), false);
    // closing the parent closes the dialog
    wm.close("dlg");
    wm.create({ id: "kid", parent: a });
    wm.close(a);
    assert.equal("kid" in wm.getState().windows, false);
    assert.deepEqual(replay(wm.origin, wm.log), wm.getState());
  });

  test("a foreign ref as parent or anchor.to is a foreign-reference rejection", () => {
    const wm = make();
    const foreign = make().ref("a");
    const before = wm.getState();
    assert.equal(wm.create({ id: "x", parent: foreign }).events[0].reason, "foreign-reference");
    assert.equal(wm.create({ id: "y", anchor: { to: foreign } }).events[0].reason, "foreign-reference");
    assert.equal(wm.getState(), before);
    assert.equal(wm.log.length, 2);
  });

  test("the pure core rejects a non-string id, target or parent instead of coercing it", () => {
    const state = replay(createState(), [{ type: "window/create", id: "a" }, { type: "window/create", id: "b" }]);
    const ref = { id: "a", toString: () => "a" };
    for (const command of [
      { type: "window/focus", id: ref },
      { type: "window/close", id: 5 },
      { type: "window/swap", id: "a", target: ref },
      { type: "window/create", id: "c", parent: ref },
      { type: "window/create", id: "d", anchor: { to: ref } },
    ]) {
      const out = update(state, command);
      assert.equal(out.state, state, command.type);
      assert.equal(out.events[0].type, "command/rejected");
      assert.equal(out.events[0].reason, "invalid-id");
    }
    assert.notEqual(update(state, { type: "window/focus", id: "a" }).state, state);
  });

  test("a ref is an identity, not a rectangle: it carries no geometry of its own", () => {
    const wm = make();
    const a = wm.ref("a");
    assert.equal(a.x, undefined);
    assert.equal(a.width, undefined);
    assert.deepEqual(Object.keys(a).sort(), ["exists", "id", "toJSON", "toString", "window"]);
  });
});

describe("review fixes for window references (#23)", () => {
  test("wm.refs is one frozen array per state: identical while the state is unchanged, fresh after a change", () => {
    const wm = make();
    assert.equal(wm.refs, wm.refs);
    const before = wm.refs;
    wm.create({ id: "c" });
    assert.notEqual(wm.refs, before);
    assert.equal(wm.refs, wm.refs);
    assert.deepEqual(wm.refs.map((r) => r.id), ["a", "b", "c"]);
    assert.equal(wm.refs[0], before[0], "the references themselves stay identical");
  });

  test("the reference cache is weak: transient ids are collected, a held reference keeps its identity", () => {
    const script = `
      import { createRefCache } from ${JSON.stringify(new URL("../src/ref-cache.mjs", import.meta.url).href)};
      const cache = createRefCache((id) => Object.freeze({ id }));
      const held = cache.get("held");
      for (let i = 0; i < 5000; i += 1) cache.get("transient-" + i);
      if (cache.size !== 5001) throw new Error("setup: " + cache.size);
      for (let round = 0; round < 5 && cache.size > 10; round += 1) {
        globalThis.gc();
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      if (cache.size > 10) throw new Error("transient references were not evicted: " + cache.size);
      if (cache.get("held") !== held) throw new Error("a held reference lost its identity");
    `;
    const out = spawnSync(process.execPath, ["--expose-gc", "--input-type=module", "-e", script], { encoding: "utf8" });
    assert.equal(out.status, 0, out.stderr);
  });
});
