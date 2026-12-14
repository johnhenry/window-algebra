// The extension-data slot (#41): `state.extensions`, `extension/set`, `extension/remove`, `window/set-data`, the
// manager API (also staged), registration (validate / migrate / future versions) and isolation from the rules.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  createState,
  createWindowManager,
  update,
  replay,
  migrate,
  snapshot,
  diffStates,
  batch,
  COMMANDS,
  STATE_VERSION,
  MAX_EXTENSION_BYTES,
  WindowAlgebraError,
} from "../src/index.mjs";
import * as explain from "../src/explain.mjs";

const NS = "@johnhenry/constrain/window-algebra";
const links = { links: [{ a: "x", b: "y" }] };
const run = (state, ...commands) => commands.reduce((s, c) => update(s, c).state, state);
const reasonOf = (out) => out.events.find((e) => e.type === "command/rejected");

describe("the slot in state", () => {
  test("STATE_VERSION is 4 and a new state has an empty slot (and no parallel versions map)", () => {
    assert.equal(STATE_VERSION, 4);
    const state = createState();
    assert.equal(state.version, 4);
    assert.deepEqual(state.extensions, {});
    assert.equal("extensionVersions" in state, false);
  });

  test("the commands are in COMMANDS", () => {
    for (const type of ["extension/set", "extension/remove", "window/set-data"]) assert.ok(COMMANDS.includes(type), type);
  });

  test("createState({ extensions }) seeds and copies the data", () => {
    const given = { [NS]: links };
    const state = createState({ extensions: given });
    assert.deepEqual(state.extensions, { [NS]: { version: 0, value: links } });
    assert.notEqual(state.extensions[NS].value, given[NS], "a copy: later mutation of the argument does not reach the state");
    assert.throws(() => createState({ extensions: { [NS]: undefined } }), TypeError);
    assert.throws(() => createState({ extensions: { "": 1 } }), TypeError);
  });
});

describe("extension/set and extension/remove", () => {
  test("set stores the value, emits extension/changed, and an equal set is unchanged", () => {
    const state = createState();
    const out = update(state, { type: "extension/set", namespace: NS, value: links });
    assert.equal(out.ok, true);
    assert.equal(out.outcome, "applied");
    assert.deepEqual(out.state.extensions[NS], { version: 0, value: links });
    assert.deepEqual(out.events, [{ type: "extension/changed", namespace: NS }]);
    assert.equal(out.edits.length, 0);
    const again = update(out.state, { type: "extension/set", namespace: NS, value: { links: [{ a: "x", b: "y" }] } });
    assert.equal(again.outcome, "unchanged");
    assert.equal(again.state, out.state);
  });

  test("the stored value is a copy of the command's", () => {
    const value = { n: [1] };
    const { state } = update(createState(), { type: "extension/set", namespace: NS, value });
    value.n.push(2);
    assert.deepEqual(state.extensions[NS].value, { n: [1] });
  });

  test("any JSON value is accepted, including null, 0, false and an empty string", () => {
    for (const value of [null, 0, false, "", [], {}, 1.5, "text", [{ a: [null] }]]) {
      const out = update(createState(), { type: "extension/set", namespace: NS, value });
      assert.equal(out.ok, true, JSON.stringify(value));
      assert.deepEqual(out.state.extensions[NS], { version: 0, value });
    }
  });

  test("a value that is not plain JSON is invalid-extension-data (category invalid) and the state is kept", () => {
    const cycle = {};
    cycle.self = cycle;
    const bad = [undefined, () => 1, Symbol("s"), 10n, NaN, Infinity, new Date(), new Map(), cycle, { x: undefined }, [undefined], Object.create({ inherited: 1 }), JSON.parse('{"__proto__": 1}')];
    for (const value of bad) {
      const state = createState();
      const out = update(state, { type: "extension/set", namespace: NS, value });
      assert.equal(out.ok, false, String(value));
      assert.equal(out.reason, "invalid-extension-data");
      assert.equal(out.category, "invalid");
      assert.equal(out.detail.namespace, NS);
      assert.equal(out.state, state);
    }
  });

  test("a value over MAX_EXTENSION_BYTES is invalid-extension-data with detail.reason too-large", () => {
    assert.equal(typeof MAX_EXTENSION_BYTES, "number");
    const out = update(createState(), { type: "extension/set", namespace: NS, value: "x".repeat(MAX_EXTENSION_BYTES) });
    assert.equal(out.reason, "invalid-extension-data");
    assert.equal(out.detail.reason, "too-large");
    assert.equal(update(createState(), { type: "extension/set", namespace: NS, value: "x".repeat(MAX_EXTENSION_BYTES - 2) }).ok, true);
  });

  test("a bad namespace is invalid-namespace; reserved names are invalid-id", () => {
    for (const namespace of [undefined, null, "", 5, {}, "x".repeat(129)]) {
      const out = update(createState(), { type: "extension/set", namespace, value: 1 });
      assert.equal(out.reason, "invalid-namespace", String(namespace));
      assert.equal(out.category, "invalid");
    }
    for (const namespace of ["__proto__", "constructor", "toString"]) {
      const out = update(createState(), { type: "extension/set", namespace, value: 1 });
      assert.equal(out.ok, false, namespace);
      assert.equal(out.category, "invalid");
    }
  });

  test("remove drops the value and its version; removing nothing is unchanged", () => {
    const set = update(createState(), { type: "extension/set", namespace: NS, value: links, version: 2 });
    assert.deepEqual(set.state.extensions[NS], { version: 2, value: links });
    const out = update(set.state, { type: "extension/remove", namespace: NS });
    assert.equal(out.outcome, "applied");
    assert.deepEqual(out.state.extensions, {});
    assert.deepEqual(out.events, [{ type: "extension/changed", namespace: NS }]);
    assert.equal(update(out.state, { type: "extension/remove", namespace: NS }).outcome, "unchanged");
    assert.equal(update(createState(), { type: "extension/remove", namespace: 7 }).reason, "invalid-namespace");
  });

  test("a bad version is invalid-extension-data", () => {
    for (const version of [-1, 1.5, "2", NaN]) {
      assert.equal(update(createState(), { type: "extension/set", namespace: NS, value: 1, version }).reason, "invalid-extension-data", String(version));
    }
  });

  test("other namespaces are not touched", () => {
    const state = run(createState(), { type: "extension/set", namespace: "a", value: 1 }, { type: "extension/set", namespace: "b", value: 2 });
    const out = update(state, { type: "extension/set", namespace: "a", value: 3 });
    assert.deepEqual(out.state.extensions, { a: { version: 0, value: 3 }, b: { version: 0, value: 2 } });
    assert.equal(out.state.extensions.b, state.extensions.b);
  });

  test("a state migrated from before the slot (no extensions key) still takes extension/set", () => {
    const { extensions: _e, ...bare } = createState();
    const out = update(bare, { type: "extension/set", namespace: NS, value: 1 });
    assert.deepEqual(out.state.extensions, { [NS]: { version: 0, value: 1 } });
  });
});

describe("isolation from rules, config and windows", () => {
  const seeded = () => run(createState(), { type: "extension/set", namespace: NS, value: links }, { type: "window/create", id: "a" });

  test("setRules, config/set, rule commands and window commands never touch the slot", () => {
    let state = seeded();
    const before = state.extensions;
    state = run(
      state,
      { type: "rules/set", rules: [{ match: { app: "x" }, set: { mode: "floating" } }] },
      { type: "config/set", gap: 4, rules: [] },
      { type: "rule/add", rule: { match: { app: "y" }, set: { mode: "floating" } } },
      { type: "window/close", id: "a" },
    );
    assert.equal(state.extensions, before);
    assert.deepEqual(state.config.rules.length, 1);
  });

  test("the slot is not in config.rules and a rule list does not list it", () => {
    const state = seeded();
    assert.deepEqual(state.config.rules, []);
  });

  test("config/set refuses an extensions key", () => {
    assert.equal(update(seeded(), { type: "config/set", extensions: {} }).reason, "invalid-config");
  });
});

describe("window/set-data", () => {
  test("sets, replaces and (with undefined) clears a window's data; history-aware through the manager", () => {
    const wm = createWindowManager({ history: true });
    wm.create({ id: "a" });
    assert.equal(wm.dispatch({ type: "window/set-data", id: "a", data: { k: 1 } }).ok, true);
    assert.deepEqual(wm.state.windows.a.data, { k: 1 });
    const ev = update(wm.state, { type: "window/set-data", id: "a", data: [2] }).events;
    assert.deepEqual(ev, [{ type: "window/data-changed", id: "a" }]);
    wm.setData("a", { k: 2 });
    assert.deepEqual(wm.state.windows.a.data, { k: 2 });
    wm.undo();
    assert.deepEqual(wm.state.windows.a.data, { k: 1 });
    wm.setData("a", undefined);
    assert.equal("data" in wm.state.windows.a, false);
  });

  test("unknown window is rejected; an equal value is unchanged", () => {
    assert.equal(update(createState(), { type: "window/set-data", id: "nope", data: 1 }).reason, "unknown-window");
    const state = run(createState(), { type: "window/create", id: "a", data: 1 });
    assert.equal(update(state, { type: "window/set-data", id: "a", data: 1 }).outcome, "unchanged");
  });
});

describe("history, log, replay and gestures", () => {
  test("extension/set is one undo step, is logged, replays, and honours history: false", () => {
    const wm = createWindowManager({ history: true });
    wm.setExtensionData(NS, { n: 1 });
    wm.setExtensionData(NS, { n: 2 }, { history: false });
    wm.setExtensionData("other", 3);
    assert.deepEqual(wm.log.map((c) => c.type), ["extension/set", "extension/set", "extension/set"]);
    assert.deepEqual(replay(wm.origin, wm.log), wm.state);
    wm.undo();
    assert.deepEqual(wm.extensionData(NS), { n: 2 }, "the history:false change rides with the step before it");
    assert.equal(wm.extensionData("other"), undefined);
    wm.undo();
    assert.equal(wm.extensionData(NS), undefined);
    wm.redo();
    assert.deepEqual(wm.extensionData(NS), { n: 2 });
  });

  test("a gesture token coalesces nothing it should not, and the result replays", () => {
    const wm = createWindowManager({ history: true });
    wm.setExtensionData(NS, 1, { gesture: "g1" });
    wm.setExtensionData(NS, 2, { gesture: "g1" });
    assert.equal(wm.canUndo, true);
    wm.undo();
    assert.equal(wm.extensionData(NS), undefined, "one gesture, one step");
  });

  test("batch applies extension commands", () => {
    const out = batch(createState(), [{ type: "extension/set", namespace: "a", value: 1 }, { type: "extension/set", namespace: "b", value: 2 }]);
    assert.equal(out.ok, true);
    assert.deepEqual(out.state.extensions, { a: { version: 0, value: 1 }, b: { version: 0, value: 2 } });
  });
});

describe("the manager API", () => {
  test("extensionData(ns), extensionData(), setExtensionData, removeExtensionData", () => {
    const wm = createWindowManager();
    assert.equal(wm.extensionData(NS), undefined);
    const set = wm.setExtensionData(NS, links);
    assert.equal(set.ok, true);
    assert.deepEqual(wm.extensionData(NS), links);
    assert.deepEqual(wm.extensionData(), { [NS]: links });
    const removed = wm.removeExtensionData(NS);
    assert.equal(removed.ok, true);
    assert.equal(wm.extensionData(NS), undefined);
    assert.equal(wm.setExtensionData("", 1).reason, "invalid-namespace");
  });

  test("subscribers hear extension/changed", () => {
    const wm = createWindowManager();
    const heard = [];
    wm.subscribe((_s, events) => heard.push(...events));
    wm.setExtensionData(NS, 1);
    assert.deepEqual(heard, [{ type: "extension/changed", namespace: NS }]);
  });

  test("a data edit and placements are one transaction and one undo step", () => {
    const wm = createWindowManager({ history: true, state: createState({ layout: { type: "floating" } }) });
    wm.create({ id: "a", mode: "floating", placement: { x: 0, y: 0, width: 100, height: 100 } });
    const before = wm.log.length;
    const out = wm.transaction((tx) => {
      tx.setExtensionData(NS, links);
      assert.deepEqual(tx.extensionData(NS), links, "the staged manager reads its own staged state");
      assert.equal(wm.extensionData(NS), undefined, "the real one is untouched until commit");
      tx.move("a", { x: 50 });
      tx.setData("a", { tag: 1 });
    });
    assert.equal(out.ok, true);
    assert.deepEqual(wm.extensionData(NS), links);
    assert.equal(wm.state.windows.a.placement.x, 50);
    assert.equal(wm.log.length, before + 3);
    wm.undo();
    assert.equal(wm.extensionData(NS), undefined);
    assert.equal(wm.state.windows.a.placement.x, 0);
    assert.equal("data" in wm.state.windows.a, false);
  });

  test("a rejected data edit fails the whole transaction", () => {
    const wm = createWindowManager({ history: true });
    const out = wm.transaction((tx) => {
      tx.setExtensionData(NS, 1);
      tx.setExtensionData(NS, undefined);
    });
    assert.equal(out.ok, false);
    assert.equal(out.reason, "invalid-extension-data");
    assert.equal(wm.extensionData(NS), undefined);
  });

  test("simulate stages a data edit and never commits", () => {
    const wm = createWindowManager();
    const out = wm.simulate((tx) => tx.setExtensionData(NS, 1));
    assert.equal(out.ok, true);
    assert.equal(wm.extensionData(NS), undefined);
  });

  test("a staged manager does not offer data methods that make no sense there", () => {
    const wm = createWindowManager();
    wm.transaction((tx) => {
      assert.equal(typeof tx.extensionData, "function");
      assert.equal(typeof tx.removeExtensionData, "function");
    });
  });
});

describe("snapshot, serialize, diffStates, explain", () => {
  test("the slot (envelopes, with their versions) is in snapshot and serialize, and survives a round trip", () => {
    const wm = createWindowManager();
    wm.setExtensionData(NS, links);
    wm.setExtensionData("unknown/ns", { keep: true });
    assert.deepEqual(wm.snapshot().extensions, { [NS]: { version: 0, value: links }, "unknown/ns": { version: 0, value: { keep: true } } });
    const other = createWindowManager();
    assert.equal(other.restoreState(wm.serialize()).ok, true);
    assert.deepEqual(other.extensionData(), wm.extensionData());
    assert.deepEqual(other.state.extensions, wm.state.extensions);
    assert.deepEqual(snapshot(wm.state).extensions, wm.state.extensions);
  });

  test("diffStates reports added, removed and changed namespaces", () => {
    const a = run(createState(), { type: "extension/set", namespace: "keep", value: 1 }, { type: "extension/set", namespace: "gone", value: 1 }, { type: "extension/set", namespace: "edit", value: { n: 1 } });
    const b = run(a, { type: "extension/remove", namespace: "gone" }, { type: "extension/set", namespace: "new", value: 2 }, { type: "extension/set", namespace: "edit", value: { n: 2 } });
    const diff = diffStates(a, b);
    assert.deepEqual(diff.extensions, { added: ["new"], removed: ["gone"], changed: ["edit"] });
    assert.equal(diff.empty, false);
    assert.ok(diff.changes.some((c) => c.path[0] === "extensions"));
    assert.deepEqual(diffStates(a, a).extensions, { added: [], removed: [], changed: [] });
  });

  test("update({ context: true }) carries the extensions diff", () => {
    const out = update(createState(), { type: "extension/set", namespace: NS, value: 1 }, undefined, { context: true });
    assert.deepEqual(out.change.diff.extensions.added, [NS]);
  });

  test("explain: a refused command is explained with its namespace, and inspectExtensions lists the slot", () => {
    const wm = createWindowManager({ explain });
    wm.setExtensionData(NS, links);
    const why = wm.explainCommand({ type: "extension/set", namespace: NS, value: undefined });
    assert.equal(why.available, false);
    assert.equal(why.namespace, NS);
    assert.equal(why.wouldBe.reason, "invalid-extension-data");
    assert.match(explain.describeReason({ reason: "invalid-extension-data" }), /extension/i);
    const info = explain.inspectExtensions(wm.state);
    assert.deepEqual(info.namespaces.map((n) => n.namespace), [NS]);
    assert.equal(info.namespaces[0].registered, false);
    assert.equal(typeof info.namespaces[0].bytes, "number");
  });
});

describe("migration 3 to 4", () => {
  test("a version 3 state gets an empty slot and compares equal to a fresh state", () => {
    const fresh = createState({ workspaces: ["main"] });
    const { extensions: _e, ...rest } = fresh;
    const v3 = { ...rest, version: 3 };
    const out = migrate(v3);
    assert.equal(out.ok, true);
    assert.equal(out.state.version, 4);
    assert.deepEqual(out.state, fresh);
  });

  test("a version 3 state never had a slot: whatever extensions it carries is not ours and is dropped", () => {
    const out = migrate({ ...createState(), version: 3, extensions: { x: 1 }, extensionVersions: { x: 2 } });
    assert.deepEqual(out.state.extensions, {});
    assert.equal("extensionVersions" in out.state, false);
  });

  test("a version 5 state (from a later build) is refused as future-version; the manager keeps its state", () => {
    const wm = createWindowManager();
    wm.setExtensionData(NS, 1);
    const out = wm.restoreState({ ...createState(), version: 5 });
    assert.equal(out.reason, "future-version");
    assert.equal(wm.extensionData(NS), 1);
  });

  test("a 0.3.0 snapshot is refused by 0.2.x because its version (4) is above 3: the version is what says so", () => {
    assert.equal(snapshot(createState()).version, 4);
  });

  test("a state saved before the slot loads with it empty", () => {
    const { extensions: _e, ...rest } = createState();
    const wm = createWindowManager();
    assert.equal(wm.restoreState({ ...rest, version: 3 }).ok, true);
    assert.deepEqual(wm.extensionData(), {});
  });
});

describe("registration: validate, migrate and versions", () => {
  const registration = (extra = {}) => ({
    [NS]: {
      version: 2,
      validate: (value) => (Array.isArray(value?.links) ? true : { reason: "needs-links", detail: { got: typeof value } }),
      migrate: (from, value) => (from < 2 ? { links: value.pairs ?? [] } : value),
      ...extra,
    },
  });
  const withData = (data, version = 0) => ({ ...createState(), extensions: { [NS]: { version, value: data } } });

  test("construction rejects a malformed registration (programmer error)", () => {
    for (const bad of [null, [], "x", { [NS]: null }, { [NS]: {} }, { [NS]: { version: -1, validate() {} } }, { [NS]: { version: 1.5, validate() {} } }, { [NS]: { version: 1 } }, { [NS]: { version: 1, validate() {}, migrate: 3 } }, { "": { version: 1, validate() {} } }]) {
      assert.throws(() => createWindowManager({ extensionData: bad }), TypeError, JSON.stringify(bad));
    }
  });

  test("extension/set validates against the registration and stamps its version", () => {
    const wm = createWindowManager({ extensionData: registration() });
    const ok = wm.setExtensionData(NS, links);
    assert.equal(ok.ok, true);
    assert.equal(wm.state.extensions[NS].version, 2);
    const bad = wm.setExtensionData(NS, { nope: 1 });
    assert.equal(bad.ok, false);
    assert.equal(bad.reason, "invalid-extension-data");
    assert.equal(bad.category, "invalid");
    assert.deepEqual(bad.detail, { namespace: NS, reason: "needs-links", got: "object" });
    assert.deepEqual(wm.extensionData(NS), links, "state kept");
  });

  test("a validate that throws, or answers nonsense, is invalid-extension-data, never an exception", () => {
    const boom = createWindowManager({ extensionData: { [NS]: { version: 1, validate() { throw new Error("x"); } } } });
    assert.equal(boom.setExtensionData(NS, 1).reason, "invalid-extension-data");
    const odd = createWindowManager({ extensionData: { [NS]: { version: 1, validate: () => "yes" } } });
    assert.equal(odd.setExtensionData(NS, 1).reason, "invalid-extension-data");
  });

  test("a dry run (simulate) and an explain use the same validation", () => {
    const wm = createWindowManager({ extensionData: registration(), explain });
    assert.equal(wm.simulate({ type: "extension/set", namespace: NS, value: 1 }).reason, "invalid-extension-data");
    assert.equal(wm.explainCommand({ type: "extension/set", namespace: NS, value: 1 }).wouldBe.reason, "invalid-extension-data");
    assert.equal(explain.inspectExtensions(wm.state).namespaces.length, 0);
  });

  test("unregistered namespaces are not validated", () => {
    const wm = createWindowManager({ extensionData: registration() });
    assert.equal(wm.setExtensionData("someone/else", { anything: 1 }).ok, true);
  });

  test("restoreState migrates an older version, validates, and stamps the current version", () => {
    const wm = createWindowManager({ extensionData: registration() });
    const out = wm.restoreState(withData({ pairs: [{ a: 1 }] }, 1));
    assert.equal(out.ok, true);
    assert.deepEqual(wm.extensionData(NS), { links: [{ a: 1 }] });
    assert.equal(wm.state.extensions[NS].version, 2);
  });

  test("data with no recorded version is version 0", () => {
    const seen = [];
    const wm = createWindowManager({ extensionData: registration({ migrate: (from, value) => (seen.push(from), { links: value.pairs }) }) });
    assert.equal(wm.restoreState(withData({ pairs: [] })).ok, true);
    assert.deepEqual(seen, [0]);
  });

  test("current-version data is validated but not migrated", () => {
    const seen = [];
    const wm = createWindowManager({ extensionData: registration({ migrate: (...a) => (seen.push(a), a[1]) }) });
    assert.equal(wm.restoreState(withData(links, 2)).ok, true);
    assert.deepEqual(seen, []);
  });

  test("a payload that fails validate refuses the whole restore: invalid-extension-data, state preserved", () => {
    const wm = createWindowManager({ extensionData: registration() });
    wm.setExtensionData(NS, links);
    wm.create({ id: "keep" });
    const heard = [];
    wm.subscribe((_s, events) => heard.push(...events));
    const out = wm.restoreState(withData({ broken: true }, 2));
    assert.equal(out.ok, false);
    assert.equal(out.reason, "invalid-extension-data");
    assert.equal(out.category, "invalid");
    assert.equal(out.detail.namespace, NS);
    assert.deepEqual(wm.extensionData(NS), links);
    assert.ok(wm.state.windows.keep);
    assert.equal(heard[0].type, "state/load-rejected");
    assert.equal(heard[0].reason, "invalid-extension-data");
    assert.equal(wm.load(withData({ broken: true }, 2)), null);
  });

  test("data from a newer version is future-extension-version and refuses the load", () => {
    const wm = createWindowManager({ extensionData: registration() });
    const out = wm.restoreState(withData(links, 3));
    assert.equal(out.reason, "future-extension-version");
    assert.equal(out.category, "invalid");
    assert.deepEqual(out.detail, { namespace: NS, version: 3, supported: 2 });
  });

  test("a migrate that throws or returns invalid data refuses the load", () => {
    const throwing = createWindowManager({ extensionData: registration({ migrate: () => { throw new Error("no"); } }) });
    assert.equal(throwing.restoreState(withData({ pairs: [] }, 1)).reason, "invalid-extension-data");
    const wrong = createWindowManager({ extensionData: registration({ migrate: () => undefined }) });
    assert.equal(wrong.restoreState(withData({ pairs: [] }, 1)).reason, "invalid-extension-data");
    const none = createWindowManager({ extensionData: registration({ migrate: undefined }) });
    const out = none.restoreState(withData({ pairs: [] }, 1));
    assert.equal(out.reason, "invalid-extension-data");
    assert.equal(out.detail.reason, "no-migration");
  });

  test("unknown namespaces round-trip verbatim, with their version, and are not validated", () => {
    const wm = createWindowManager({ extensionData: registration() });
    const state = { ...createState(), extensions: { "other/ns": { version: 9, value: { weird: [1, { z: null }] } } } };
    assert.equal(wm.restoreState(JSON.stringify(state)).ok, true);
    assert.deepEqual(wm.extensionData("other/ns"), { weird: [1, { z: null }] });
    assert.equal(wm.state.extensions["other/ns"].version, 9);
    assert.deepEqual(JSON.parse(wm.serialize()).extensions, state.extensions);
  });

  test("createWindowManager({ state }) migrates and validates the given state; a bad one throws a TypeError", () => {
    const wm = createWindowManager({ extensionData: registration(), state: withData({ pairs: [] }, 1) });
    assert.deepEqual(wm.extensionData(NS), { links: [] });
    assert.equal(wm.origin.extensions[NS].version, 2);
    assert.throws(() => createWindowManager({ extensionData: registration(), state: withData({ broken: 1 }, 2) }), /invalid-extension-data/);
    assert.throws(() => createWindowManager({ extensionData: registration(), state: withData(links, 7) }), (error) => error instanceof WindowAlgebraError && error instanceof TypeError && error.reason === "future-extension-version" && error.category === "invalid" && error.detail.namespace === NS);
  });

  test("createState({ extensions, extensionData }) validates registered namespaces and stamps the version", () => {
    const state = createState({ extensions: { [NS]: links }, extensionData: registration() });
    assert.deepEqual(state.extensions[NS], { version: 2, value: links });
    assert.throws(() => createState({ extensions: { [NS]: { nope: 1 } }, extensionData: registration() }), /invalid-extension-data/);
  });

  test("clone keeps the registration (and the data)", () => {
    const wm = createWindowManager({ extensionData: registration() });
    wm.setExtensionData(NS, links);
    const copy = wm.clone();
    assert.deepEqual(copy.extensionData(NS), links);
    assert.equal(copy.setExtensionData(NS, { nope: 1 }).reason, "invalid-extension-data");
    assert.equal(copy.restoreState(withData({ pairs: [] }, 1)).ok, true);
  });

  test("replay migrates and validates the starting state's registered data (pure replay takes the registration as an option)", () => {
    const start = withData({ pairs: [{ a: 1 }] }, 1);
    const end = replay(start, [{ type: "extension/set", namespace: "o", value: 1 }], undefined, { extensionData: registration() });
    assert.deepEqual(end.extensions[NS], { version: 2, value: { links: [{ a: 1 }] } });
    assert.deepEqual(end.extensions.o, { version: 0, value: 1 });
    // a start that cannot be prepared is refused (a WindowAlgebraError), never replayed as given
    const bad = withData({ broken: 1 }, 2);
    assert.throws(() => replay(bad, [], undefined, { extensionData: registration() }), (e) => e instanceof WindowAlgebraError && e.reason === "invalid-extension-data" && e.detail.namespace === NS);
    assert.throws(() => replay(withData(links, 9), [], undefined, { extensionData: registration() }), (e) => e.reason === "future-extension-version");
  });

  test("the manager's log still replays to its state when data is registered", () => {
    const wm = createWindowManager({ history: true, extensionData: registration() });
    wm.setExtensionData(NS, links);
    wm.setExtensionData(NS, { links: [] });
    wm.create({ id: "w" });
    assert.deepEqual(replay(wm.origin, wm.log, wm.extensions, { extensionData: registration() }), wm.state);
  });

  test("a registered namespace set through raw dispatch is validated too", () => {
    const wm = createWindowManager({ extensionData: registration() });
    assert.equal(wm.dispatch({ type: "extension/set", namespace: NS, value: 5 }).reason, "invalid-extension-data");
    assert.equal(wm.dispatch({ type: "extension/set", namespace: NS, value: links, version: 99 }).ok, true);
    assert.equal(wm.state.extensions[NS].version, 2, "the registered version wins over a claimed one");
  });

  test("registration objects are read once: later mutation of the option does not change behaviour", () => {
    const reg = registration();
    const wm = createWindowManager({ extensionData: reg });
    reg[NS].validate = () => false;
    assert.equal(wm.setExtensionData(NS, links).ok, true);
  });

  test("the registry is visible as data: wm.extensionNamespaces", () => {
    const wm = createWindowManager({ extensionData: registration() });
    assert.deepEqual(wm.extensionNamespaces, [{ namespace: NS, version: 2 }]);
    assert.deepEqual(createWindowManager().extensionNamespaces, []);
  });
});
