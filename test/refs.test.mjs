import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createWindowManager, replay } from "../src/index.mjs";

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

  test("a ref is an identity, not a rectangle: it carries no geometry of its own", () => {
    const wm = make();
    const a = wm.ref("a");
    assert.equal(a.x, undefined);
    assert.equal(a.width, undefined);
    assert.deepEqual(Object.keys(a).sort(), ["exists", "id", "toJSON", "toString", "window"]);
  });
});
