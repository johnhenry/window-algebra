/**
 * A command, layout or modifier `type` that happens to be an `Object.prototype` key ("toString", "constructor",
 * "__proto__", ...) is an unknown type like any other: it is never looked up through the prototype chain.
 * Every test here failed before the fix (see CHANGELOG, Unreleased).
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createState, createWindowManager, update, replay, derive, compile, views, DROPS, LAYOUTS, dropInterpreterFor, withModifiers, suppressesGaps } from "../src/index.mjs";

const NAMES = ["toString", "valueOf", "hasOwnProperty", "constructor", "__proto__", "isPrototypeOf"];
const withWindows = (layout) => replay(createState({ layout }), ["a", "b", "c"].map((id) => ({ type: "window/create", id })));
const rejection = (out) => out.events.find((event) => event.type === "command/rejected")?.reason;
const viewIds = (state) => views(derive(state)).map((node) => node.id);

describe("a command type named like an Object.prototype key is an unknown command", () => {
  for (const type of NAMES) {
    test(`update: ${type}`, () => {
      const state = createState();
      let out;
      assert.doesNotThrow(() => { out = update(state, { type }); });
      assert.equal(out.ok, false);
      assert.equal(out.reason, "unknown-command");
      assert.equal(out.state, state);
      // With an extensions map that does not define it, too (its inherited members are not handlers).
      assert.equal(update(state, { type }, {}).reason, "unknown-command");
      assert.equal(update(state, { type }, { "my/command": (s) => ({ state: s, events: [], effects: [] }) }).reason, "unknown-command");
    });
    test(`manager: ${type}`, () => {
      const wm = createWindowManager();
      const events = [];
      wm.subscribe((_state, emitted) => events.push(...emitted));
      assert.doesNotThrow(() => wm.dispatch({ type }));
      assert.equal(events.find((event) => event.type === "command/rejected")?.reason, "unknown-command");
    });
  }

  test("an extension that defines such a type as its own key still handles it", () => {
    const extensions = { toString: (state) => ({ state: { ...state, touched: true }, events: [], effects: [] }) };
    const out = update(createState(), { type: "toString" }, extensions);
    assert.equal(out.ok, true);
    assert.equal(out.state.touched, true);
  });
});

describe("a layout type named like an Object.prototype key is an unknown layout", () => {
  for (const type of NAMES) {
    test(`manager refuses it: ${type}`, () => {
      const wm = createWindowManager();
      const events = [];
      wm.subscribe((_state, emitted) => events.push(...emitted));
      const before = wm.getState();
      wm.setLayout({ type });
      wm.dispatch({ type: "workspace/create", id: "two", layout: { type } });
      wm.dispatch({ type: "layout/toggle", a: { type }, b: { type: "columns" } });
      assert.deepEqual(events.filter((event) => event.type === "command/rejected").map((event) => event.reason), ["unknown-layout", "unknown-layout", "unknown-layout"]);
      assert.equal(wm.getState(), before);
    });
    test(`a state that already holds it drops like any unregistered layout: ${type}`, () => {
      // The pure `update` cannot know the registry, so such a spec can be in a saved or synced state.
      assert.equal(dropInterpreterFor(DROPS, { type }), DROPS.default);
      const state = withWindows({ type });
      const expected = update(withWindows({ type: "not-registered" }), { type: "window/drop", id: "c", target: "a", zone: "left" });
      let out;
      assert.doesNotThrow(() => { out = update(state, { type: "window/drop", id: "c", target: "a", zone: "left" }); });
      assert.equal(rejection(out), undefined);
      assert.deepEqual(out.state.workspaces.main.windows, expected.state.workspaces.main.windows);
      assert.notDeepEqual(out.state.workspaces.main.windows, state.workspaces.main.windows);
    });
  }
  test("a host layout registered under such a name is still accepted", () => {
    const wm = createWindowManager({ layouts: { constructor: LAYOUTS.columns } });
    const events = [];
    wm.subscribe((_state, emitted) => events.push(...emitted));
    wm.setLayout({ type: "constructor" });
    assert.equal(events.some((event) => event.type === "command/rejected"), false);
    assert.equal(wm.getState().workspaces.main.layout.type, "constructor");
  });
});

describe("a modifier type named like an Object.prototype key is ignored, like any unknown modifier", () => {
  for (const type of NAMES) {
    test(`derive and compile: ${type}`, () => {
      const plain = withWindows({ type: "columns" });
      const state = update(plain, { type: "layout/set", layout: { type: "columns", modifiers: [{ type }] } }).state;
      let tree;
      assert.doesNotThrow(() => { tree = derive(state); });
      assert.doesNotThrow(() => compile(tree));
      assert.deepEqual(viewIds(state), viewIds(plain));
      assert.deepEqual(tree, derive(update(plain, { type: "layout/set", layout: { type: "columns", modifiers: [{ type: "not-registered" }] } }).state));
    });
    test(`withModifiers and suppressesGaps: ${type}`, () => {
      const interpreter = () => "base";
      assert.equal(withModifiers(interpreter, [{ type }]), interpreter);
      assert.equal(suppressesGaps([{ type }], { tiledIds: [] }), false);
    });
  }
  test("a host modifier registered under such a name still runs", () => {
    const interpreter = () => "base";
    const registry = { valueOf: () => (inner) => () => `wrapped ${inner()}` };
    assert.equal(withModifiers(interpreter, [{ type: "valueOf" }], registry)(), "wrapped base");
  });
});
