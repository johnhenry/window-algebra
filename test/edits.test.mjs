import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createWindowManager, createState, replay, update, directionOf } from "../src/index.mjs";

const make = (options = {}, windowOptions = {}) => {
  const wm = createWindowManager({ history: true, ...options });
  wm.create({ id: "a", mode: "floating", placement: { x: 10, y: 20, width: 300, height: 200 }, ...windowOptions });
  return wm;
};
const placement = (wm, id = "a") => wm.getState().windows[id].placement;

describe("object-based move, resize and edit (#22)", () => {
  test("move(id, { x }) keeps y; move(id, { y }) keeps x; both may be given", () => {
    const wm = make();
    wm.move("a", { x: 50 });
    assert.deepEqual(placement(wm), { x: 50, y: 20, width: 300, height: 200 });
    wm.move("a", { y: 70 });
    assert.deepEqual(placement(wm), { x: 50, y: 70, width: 300, height: 200 });
    wm.move("a", { x: 1, y: 2 });
    assert.deepEqual(placement(wm), { x: 1, y: 2, width: 300, height: 200 });
  });

  test("resize(id, { width }) keeps height and position; height alone keeps width", () => {
    const wm = make();
    wm.resize("a", { width: 400 });
    assert.deepEqual(placement(wm), { x: 10, y: 20, width: 400, height: 200 });
    wm.resize("a", { height: 90 });
    assert.deepEqual(placement(wm), { x: 10, y: 20, width: 400, height: 90 });
  });

  test("native size limits still apply to resize and to the size half of an edit", () => {
    const wm = make({}, { constraints: { minWidth: 100, maxWidth: 350 } });
    wm.resize("a", { width: 9999 });
    assert.equal(placement(wm).width, 350);
    wm.edit("a", { x: 5, width: 5 });
    assert.deepEqual(placement(wm), { x: 5, y: 20, width: 100, height: 200 });
  });

  test("edit(id, { x, width }) is one command: one event, one log entry, one undo step, one notification", () => {
    const wm = make();
    const seen = [];
    wm.subscribe((_state, events, command) => command && seen.push([command.type, events.map((e) => e.type)]));
    const steps = wm.log.length;
    const out = wm.edit("a", { x: 30, width: 500 });
    assert.deepEqual(placement(wm), { x: 30, y: 20, width: 500, height: 200 });
    assert.deepEqual(seen, [["window/resize", ["window/resized"]]]);
    wm.subscribe(() => {});
    assert.equal(out.events.length, 1);
    assert.equal(wm.log.length, steps + 1);
    assert.deepEqual(wm.log.at(-1), { type: "window/resize", id: "a", x: 30, width: 500 });
    wm.undo();
    assert.deepEqual(placement(wm), { x: 10, y: 20, width: 300, height: 200 });
    wm.redo();
    assert.deepEqual(placement(wm), { x: 30, y: 20, width: 500, height: 200 });
  });

  test("a position-only edit is a window/move; any size field makes it a window/resize", () => {
    const wm = make();
    wm.edit("a", { x: 1, y: 2 });
    assert.equal(wm.log.at(-1).type, "window/move");
    wm.edit("a", { y: 9, height: 50 });
    assert.deepEqual(wm.log.at(-1), { type: "window/resize", id: "a", y: 9, height: 50 });
  });

  test("an edit that fails validation changes nothing at all (atomic)", () => {
    const wm = make();
    const before = wm.getState();
    const out = wm.edit("a", { x: 99, width: -5 });
    assert.equal(wm.getState(), before);
    assert.equal(out.events[0].type, "command/rejected");
    assert.equal(out.events[0].reason, "invalid-geometry");
    assert.equal(wm.log.length, 1);
  });

  test("omitted and undefined fields are preserved; they never reach the command", () => {
    const wm = make();
    wm.move("a", { x: 5, y: undefined });
    assert.deepEqual(wm.log.at(-1), { type: "window/move", id: "a", x: 5 });
    assert.deepEqual(placement(wm), { x: 5, y: 20, width: 300, height: 200 });
  });

  test("an empty patch is a no-op: no command, no history, no notification, no event", () => {
    const wm = make();
    let notified = 0;
    wm.subscribe(() => (notified += 1));
    const before = wm.getState();
    const log = wm.log.length;
    for (const call of [() => wm.move("a", {}), () => wm.resize("a", {}), () => wm.edit("a", {}), () => wm.edit("a", { x: undefined })]) {
      const out = call();
      assert.equal(out.state, before);
      assert.deepEqual(out.events, []);
      assert.deepEqual(out.effects, []);
    }
    assert.equal(notified, 0);
    assert.equal(wm.log.length, log);
    assert.equal(wm.canUndo, true);
    wm.undo();
    assert.equal(wm.getState().windows.a, undefined, "the only undo step was the create, not an empty edit");
  });

  test("an empty patch for an unknown window is still the unknown-window rejection", () => {
    const wm = make();
    const rejected = [];
    const wm2 = createWindowManager({ onRejected: (r) => rejected.push(r.reason) });
    const out = wm2.edit("ghost", {});
    assert.equal(out.events[0].reason, "unknown-window");
    assert.deepEqual(rejected, ["unknown-window"]);
    assert.equal(wm.edit("ghost", { x: 1 }).events[0].reason, "unknown-window");
  });

  test("invalid field values are rejections (invalid-geometry), never throws", () => {
    const wm = make();
    const before = wm.getState();
    for (const patch of [{ x: Number.NaN }, { x: Infinity }, { x: "left" }, { y: null }, { x: true }]) {
      assert.equal(wm.move("a", patch).events[0]?.reason, "invalid-geometry", JSON.stringify(patch));
    }
    for (const patch of [{ width: -1 }, { width: Number.NaN }, { height: "tall" }, { width: null }]) {
      assert.equal(wm.resize("a", patch).events[0]?.reason, "invalid-geometry", JSON.stringify(patch));
    }
    assert.equal(wm.getState(), before);
  });

  test("an unknown field, a field that does not belong to the method, or a non-object patch is a programmer error (TypeError)", () => {
    const wm = make();
    assert.throws(() => wm.move("a", { w: 3 }), /unknown field "w"/);
    assert.throws(() => wm.move("a", { width: 3 }), TypeError);
    assert.throws(() => wm.resize("a", { x: 3 }), TypeError);
    assert.throws(() => wm.edit("a", { depth: 3 }), TypeError);
    for (const bad of [null, undefined, 5, "x", [1, 2]]) {
      assert.throws(() => wm.edit("a", bad), TypeError, String(bad));
      assert.throws(() => wm.move("a", bad), TypeError);
    }
  });

  test("the pre-0.2 positional form throws a TypeError that points at the migration guide", () => {
    const wm = make();
    assert.throws(() => wm.move("a", 10, 10), /docs\/migration\/0\.2\.0\.md/);
    assert.throws(() => wm.resize("a", 100, 100), /docs\/migration\/0\.2\.0\.md/);
    assert.throws(() => wm.move("a", 10), /\{ x, y \}/);
  });

  test("centering: \"center\" per axis, kept as a request so a later resize stays centred", () => {
    const wm = make();
    wm.move("a", { x: "center" });
    assert.deepEqual(placement(wm), { x: "center", y: 20, width: 300, height: 200 });
    wm.resize("a", { width: 500 });
    assert.equal(placement(wm).x, "center");
    wm.edit("a", { x: "center", y: "center", height: 100 });
    assert.deepEqual(placement(wm), { x: "center", y: "center", width: 500, height: 100 });
    wm.move("a", { x: 7 });
    assert.deepEqual(placement(wm).x, 7);
  });

  test("rtl: x stays the inline-start offset (it is not flipped by the method)", () => {
    const wm = make({ state: createState({ config: { direction: "rtl" } }) });
    assert.equal(directionOf(wm.getState()), "rtl");
    wm.edit("a", { x: 25, width: 120 });
    assert.deepEqual(placement(wm), { x: 25, y: 20, width: 120, height: 200 });
  });

  test("a tiled window's requested geometry is stored the same way", () => {
    const wm = createWindowManager();
    wm.create({ id: "t" });
    wm.edit("t", { x: 3, width: 111 });
    assert.equal(wm.getState().windows.t.placement.x, 3);
    assert.equal(wm.getState().windows.t.placement.width, 111);
  });

  test("a third argument carries command metadata: gesture coalescing and history still work", () => {
    const wm = make();
    wm.move("a", { x: 1, y: 1 }, { gesture: "g1" });
    wm.move("a", { x: 2, y: 2 }, { gesture: "g1" });
    wm.move("a", { x: 3, y: 3 }, { gesture: "g1" });
    assert.deepEqual(wm.log.filter((c) => c.type === "window/move"), [{ type: "window/move", id: "a", x: 3, y: 3, gesture: "g1" }]);
    wm.undo();
    assert.deepEqual(placement(wm), { x: 10, y: 20, width: 300, height: 200 });
    wm.move("a", { x: 4 }, { history: false });
    assert.equal(wm.log.at(-1).history, false);
  });

  test("metadata cannot smuggle in a type or an id", () => {
    const wm = make();
    wm.move("a", { x: 8 }, { type: "window/close", id: "other", gesture: "g" });
    assert.deepEqual(wm.log.at(-1), { type: "window/move", id: "a", x: 8, gesture: "g" });
  });

  test("replay of the log equals the state; simulate(command, state?) is untouched", () => {
    const wm = make();
    wm.edit("a", { x: 30, width: 500 });
    wm.move("a", { y: 44 });
    wm.resize("a", { height: 66 });
    assert.deepEqual(replay(wm.origin, wm.log), wm.getState());
    const before = wm.getState();
    const out = wm.simulate({ type: "window/resize", id: "a", width: 123, x: 4 });
    assert.equal(out.state.windows.a.placement.width, 123);
    assert.equal(wm.getState(), before);
    const alt = createState();
    assert.equal(wm.simulate({ type: "window/move", id: "a", x: 1 }, alt).events[0].reason, "unknown-window");
  });

  test("the native command results are what the methods return", () => {
    const wm = make();
    const viaMethod = wm.edit("a", { x: 99, width: 77 });
    const pure = update(wm.origin, { type: "window/create", id: "z" });
    assert.ok(pure.state);
    assert.deepEqual(viaMethod.events, [{ type: "window/resized", id: "a", placement: { x: 99, y: 20, width: 77, height: 200 } }]);
  });
});

describe("review fixes for object-based edits (#22)", () => {
  test("an empty patch for an unknown window is rejected under its own command type", () => {
    const wm = createWindowManager();
    assert.equal(wm.resize("zzz", {}).events[0].command, "window/resize");
    assert.equal(wm.move("zzz", {}).events[0].command, "window/move");
    assert.equal(wm.edit("zzz", {}).events[0].command, "window/move");
    assert.equal(wm.edit("zzz", { width: 5 }).events[0].command, "window/resize");
    assert.equal(wm.resize("zzz", { width: 5 }).events[0].command, "window/resize");
  });

  test("only a plain object is a patch: a Date or Map (no own fields) is a TypeError, not an empty no-op", () => {
    const wm = make();
    for (const bad of [new Date(), new Map(), new Set(), new (class P {})(), () => {}, /x/]) {
      assert.throws(() => wm.edit("a", bad), TypeError);
      assert.throws(() => wm.move("a", bad), TypeError);
      assert.throws(() => wm.resize("a", bad), TypeError);
    }
    assert.doesNotThrow(() => wm.move("a", Object.create(null)));
    wm.move("a", Object.assign(Object.create(null), { x: 4 }));
    assert.equal(placement(wm).x, 4);
  });

  test("an empty patch with a foreign reference is still reported, not swallowed", () => {
    const wm = make();
    const foreign = make().ref("a");
    assert.equal(wm.edit(foreign, {}).events[0].reason, "foreign-reference");
  });

  test("a mixed edit emits exactly one event, window/resized, whose placement carries the new position too", () => {
    const wm = make();
    const out = wm.edit("a", { x: 99, y: 5, width: 77 });
    assert.deepEqual(out.events, [{ type: "window/resized", id: "a", placement: { x: 99, y: 5, width: 77, height: 200 } }]);
  });

  test("excess keys in a non-literal patch are a runtime TypeError (the compiler cannot see them)", () => {
    const wm = make();
    const patch = { x: 1, colour: "red" };
    assert.throws(() => wm.move("a", patch), /unknown field "colour"/);
    assert.equal(placement(wm).x, 10);
  });
});
