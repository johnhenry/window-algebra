// Review fixes for the extension-data slot and the joint proposal (#41, PR #42): the reviewer's probes as regression tests.
//   B1 size limits before companions are derived; S1 malformed slots refused; S2 a given state is migrated; S3 one copy is
//   checked and stored; S4 bounded walks; S5 restores only to the recorded gesture start; S6 provenance in ctx.settled;
//   S7 checkAll for every geometry-changing command; S8 per-namespace { version, value } envelopes; S9 replay refuses a bad
//   start; S10 frozen reads; and the nits (unchanged set, reserved detail fields, caps, window data, constructor error).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  createState,
  createWindowManager,
  createGeometryPipeline,
  update,
  replay,
  migrate,
  WindowAlgebraError,
  MAX_EXTENSION_NAMESPACES,
  MAX_EXTENSION_SLOT_BYTES,
} from "../src/index.mjs";
import * as explain from "../src/explain.mjs";

const NS = "@johnhenry/constrain/window-algebra";
const W = (id, x, extra = {}) => ({ type: "window/create", id, mode: "floating", placement: { x, y: 0, width: 100, height: 100 }, ...extra });
const floating = (...windows) => windows.reduce((s, w) => update(s, w).state, createState({ layout: { type: "floating" } }));
const place = (state, id = "a") => state.windows[id].placement;
const plain = (value) => JSON.parse(JSON.stringify(value));
const registration = (extra = {}) => ({ [NS]: { version: 2, validate: (v) => Array.isArray(v?.links) || { reason: "needs-links" }, migrate: (from, v) => ({ links: v.pairs ?? [] }), ...extra } });

describe("B1: size limits apply before companions are derived", () => {
  const wfollow = { name: "wf", prefer: () => null, companions: (rect, ctx) => (ctx.id === "a" ? { b: { width: rect.width } } : null) };
  const equalWidths = { name: "wint", kind: "requirement", checkAll: (ctx) => ctx.proposal.b.width === ctx.proposal.a.width || { ok: false, reason: "width-link-broken" } };

  test("the root's maxWidth 120 and a width-link companion: both 120, accepted", () => {
    const state = floating(W("a", 0, { constraints: { maxWidth: 120 } }), W("b", 300));
    const out = update(state, { type: "window/resize", id: "a", width: 140 }, createGeometryPipeline([wfollow, equalWidths]).extensions);
    assert.equal(out.ok, true, JSON.stringify(out.detail));
    assert.deepEqual([place(out.state).width, place(out.state, "b").width], [120, 120]);
  });

  test("a companion hook sees the root already limited", () => {
    const seen = [];
    const spy = { name: "spy", kind: "requirement", check: (r, ctx) => (ctx.id === "b" && seen.push(ctx.proposal.a.width), true) };
    update(floating(W("a", 0, { constraints: { maxWidth: 120 } }), W("b", 300)), { type: "window/resize", id: "a", width: 140 }, createGeometryPipeline([wfollow, spy]).extensions);
    assert.deepEqual(seen, [120]);
  });

  test("a rule-applied (continuous) limit is in the window record, so it limits too", () => {
    const wm = createWindowManager({ state: floating(W("a", 0), W("b", 300)), policies: [wfollow, equalWidths] });
    wm.setRules([{ match: { id: "a" }, set: { constraints: { maxWidth: 110 } }, lifetime: "continuous" }]);
    assert.equal(wm.resize("a", { width: 150 }).ok, true);
    assert.deepEqual([place(wm.state).width, place(wm.state, "b").width], [110, 110]);
  });

  test("each companion is limited before the next hop is derived (a chain)", () => {
    const chain = { name: "chain", prefer: () => null, companions: (rect, ctx) => (ctx.id === "a" ? { b: { width: rect.width } } : ctx.id === "b" ? { c: { width: rect.width } } : null) };
    const state = floating(W("a", 0), W("b", 300, { constraints: { maxWidth: 80 } }), W("c", 600));
    const out = update(state, { type: "window/resize", id: "a", width: 200 }, createGeometryPipeline([chain], { companionDepth: 2 }).extensions);
    assert.deepEqual(["a", "b", "c"].map((id) => place(out.state, id).width), [200, 80, 80]);
  });
});

describe("S1: a malformed slot is refused as invalid-state", () => {
  const wm = () => createWindowManager({ history: true, extensionData: registration() });
  const bads = [
    { extensions: "str" },
    { extensions: [1, 2] },
    { extensions: null },
    { extensions: { [NS]: { version: 1.5, value: { links: [] } } } },
    { extensions: { [NS]: { version: "x", value: { links: [] } } } },
    { extensions: { [NS]: { value: { links: [] } } } },
    { extensions: { [NS]: 5 } },
    { extensions: { "": { version: 0, value: 1 } } },
    { extensions: { constructor: { version: 0, value: 1 } } },
  ];
  for (const bad of bads) {
    test(`restoreState ${JSON.stringify(bad).slice(0, 60)}`, () => {
      const m = wm();
      m.setExtensionData("keep", 1);
      const before = m.state;
      const out = m.restoreState({ ...createState(), ...bad });
      assert.equal(out.ok, false);
      assert.equal(out.reason, "invalid-state");
      assert.equal(out.category, "invalid");
      assert.equal("code" in out, false);
      assert.equal(m.state, before, "state kept");
      assert.equal(m.load(JSON.stringify({ ...createState(), ...bad })), null);
      assert.equal(m.state, before);
    });
  }

  test("createState and createWindowManager({ state }) throw a WindowAlgebraError with reason and category", () => {
    assert.throws(() => createWindowManager({ state: { ...createState(), extensions: "str" } }), (e) => e instanceof WindowAlgebraError && e.reason === "invalid-state" && e.category === "invalid");
    assert.throws(() => createState({ extensions: { [NS]: undefined } }), (e) => e instanceof WindowAlgebraError && e.reason === "invalid-extension-data");
    assert.throws(() => createState({ extensions: { "": 1 } }), (e) => e instanceof WindowAlgebraError && e.reason === "invalid-namespace");
  });

  test("no string-spread corruption: a string slot never reaches extension/set", () => {
    const m = wm();
    m.restoreState({ ...createState(), extensions: "abc" });
    assert.deepEqual(m.extensionData(), {});
    assert.equal(m.setExtensionData("other", 1).ok, true);
    assert.deepEqual(Object.keys(m.state.extensions), ["other"]);
    // even a state that slipped in unvalidated (the pure update) does not spread a string
    const out = update({ ...createState(), extensions: "abc" }, { type: "extension/set", namespace: "o", value: 1 });
    assert.deepEqual(Object.keys(out.state.extensions), ["o"]);
  });

  test("future version and invalid payloads keep their own reasons", () => {
    const m = wm();
    assert.equal(m.restoreState({ ...createState(), extensions: { [NS]: { version: 3, value: { links: [] } } } }).reason, "future-extension-version");
    assert.equal(m.restoreState({ ...createState(), extensions: { [NS]: { version: 2, value: { nope: 1 } } } }).reason, "invalid-extension-data");
  });
});

describe("S2: createWindowManager({ state }) migrates the given state like load", () => {
  test("a version 3 state becomes version 4 with an empty slot, and a policy reads ctx.state.extensions", () => {
    const { extensions: _e, ...rest } = floating(W("a", 0));
    const v3 = { ...rest, version: 3 };
    let seen;
    const reader = { name: "rd", kind: "requirement", check: (r, ctx) => ((seen = ctx.state.extensions), true) };
    const wm = createWindowManager({ state: v3, policies: [reader] });
    assert.equal(wm.state.version, 4);
    assert.deepEqual(wm.extensionData(), {});
    assert.equal(wm.move("a", { x: 5 }).ok, true);
    assert.deepEqual(plain(seen), {});
    assert.equal(wm.setExtensionData("@o/a", 1).ok, true);
  });

  test("a state load would refuse (a future version) throws a WindowAlgebraError", () => {
    assert.throws(() => createWindowManager({ state: { ...createState(), version: 99 } }), (e) => e instanceof WindowAlgebraError && e.reason === "future-version");
  });

  test("migrate drops a slot a version 3 never had", () => {
    assert.deepEqual(migrate({ ...createState(), version: 3, extensions: { a: 1 } }).state.extensions, {});
  });
});

describe("S3: what is validated is what is stored (one copy)", () => {
  const getterValue = () => {
    let reads = 0;
    const value = { get a() { reads += 1; return reads === 1 ? 1 : { evil: () => 1 }; } };
    return { value, reads: () => reads };
  };

  test("a getter that answers differently the second time cannot smuggle a function in", () => {
    const wm = createWindowManager({ history: true });
    const { value, reads } = getterValue();
    const out = wm.setExtensionData("@o/getter", value);
    assert.equal(out.ok, true);
    assert.equal(reads(), 1, "read exactly once");
    assert.deepEqual(wm.extensionData("@o/getter"), { a: 1 });
    assert.deepEqual(replay(wm.origin, wm.log), wm.state, "the logged command holds the same copy");
  });

  test("also through a registration (validate sees the copy that is stored) and in the pure handler", () => {
    const wm = createWindowManager({ extensionData: { "@o/getter": { version: 1, validate: (v) => typeof v.a === "number" } } });
    const { value, reads } = getterValue();
    assert.equal(wm.setExtensionData("@o/getter", value).ok, true);
    assert.equal(reads(), 1);
    const pure = getterValue();
    assert.deepEqual(update(createState(), { type: "extension/set", namespace: "x", value: pure.value }).state.extensions.x.value, { a: 1 });
    assert.equal(pure.reads(), 1);
  });

  test("a window's data is read once too", () => {
    const wm = createWindowManager({ history: true });
    wm.create({ id: "w" });
    const { value, reads } = getterValue();
    assert.equal(wm.setData("w", value).ok, true);
    assert.equal(reads(), 1);
    assert.deepEqual(wm.state.windows.w.data, { a: 1 });
  });

  test("a validate that mutates its argument cannot change what is stored", () => {
    const wm = createWindowManager({ extensionData: { x: { version: 1, validate: (v) => (v.items.push("sneaky"), true) } } });
    assert.equal(wm.setExtensionData("x", { items: [1] }).ok, true);
    assert.deepEqual(wm.extensionData("x"), { items: [1] });
  });
});

describe("S4: the walk is bounded", () => {
  test("a DAG with 2^26 paths is refused fast", () => {
    const wm = createWindowManager();
    let v = 1;
    for (let i = 0; i < 26; i += 1) v = { a: v, b: v };
    const t0 = performance.now();
    const out = wm.setExtensionData("@o/dag", v);
    const took = performance.now() - t0;
    assert.equal(out.ok, false);
    assert.equal(out.reason, "invalid-extension-data");
    assert.equal(out.detail.reason, "too-large");
    assert.ok(took < 100, `took ${took}ms`);
  });

  test("a cycle and a too-deep value are refused with a reason", () => {
    const wm = createWindowManager();
    const cycle = {};
    cycle.self = cycle;
    assert.equal(wm.setExtensionData("@o/c", cycle).detail.reason, "too-deep");
    let d = 1;
    for (let i = 0; i < 64; i += 1) d = [d];
    assert.equal(wm.setExtensionData("@o/d", d).ok, true);
    assert.equal(wm.setExtensionData("@o/d", [d]).detail.reason, "too-deep");
  });

  test("too many values (a huge array of small numbers) is too-large", () => {
    assert.equal(createWindowManager().setExtensionData("@o/n", new Array(300000).fill(1)).detail.reason, "too-large");
  });
});

describe("S5: a cancel or restore goes back only to the recorded gesture start", () => {
  const follow = { name: "follow", prefer: () => null, companions: (rect, ctx) => (ctx.id === "a" ? { b: { x: rect.x + 300 } } : null) };
  const cap = { name: "cap", kind: "requirement", constrain: (r, ctx) => (ctx.id === "b" && r.x > 600 ? { x: 600 } : null) };
  const intent = (phase) => ({ kind: "move", phase, source: "programmatic" });
  const make = () => createWindowManager({ history: true, state: floating(W("a", 0), W("b", 300)), policies: [follow, cap] });

  test("a cancel to the gesture's own start is accepted; the same cancel to anywhere else is invalid-restore", () => {
    const wm = make();
    wm.dispatch({ type: "window/move", id: "a", x: 100, gesture: "g1", intent: intent("start") });
    wm.dispatch({ type: "window/move", id: "a", x: 200, gesture: "g1", intent: intent("update") });
    const before = wm.state;
    const wrong = wm.dispatch({ type: "window/move", id: "a", x: 9999, restore: { b: { x: 9999 } }, gesture: "g1", intent: intent("cancel") });
    assert.deepEqual([wrong.ok, wrong.reason, wrong.category], [false, "invalid-restore", "invalid"]);
    assert.equal("code" in wrong, false);
    assert.equal(wm.state, before);
    const wrongCompanion = wm.dispatch({ type: "window/move", id: "a", x: 0, restore: { b: { x: 9999 } }, gesture: "g1", intent: intent("cancel") });
    assert.deepEqual([wrongCompanion.ok, wrongCompanion.reason, wrongCompanion.detail.id], [false, "invalid-restore", "b"]);
    const right = wm.dispatch({ type: "window/move", id: "a", x: 0, restore: { b: { x: 300 } }, gesture: "g1", intent: intent("cancel") });
    assert.equal(right.ok, true);
    assert.deepEqual([place(wm.state).x, place(wm.state, "b").x], [0, 300]);
    assert.deepEqual(replay(wm.origin, wm.log, wm.extensions), wm.state, "the stamped start replays");
  });

  test("a cancel with no recorded gesture is refused (the hole the reviewer found: x 9999 past a requirement)", () => {
    const wm = make();
    const out = wm.dispatch({ type: "window/move", id: "a", x: 9999, intent: intent("cancel") });
    assert.deepEqual([out.ok, out.reason, out.category], [false, "invalid-restore", "invalid"]);
    assert.equal(wm.dispatch({ type: "window/move", id: "a", x: 9999, gesture: "never-started", intent: intent("restore") }).reason, "invalid-restore");
    assert.equal(place(wm.state).x, 0);
  });

  test("a caller cannot forge the start: gestureStart on a dispatched command is overwritten by the manager's record", () => {
    const wm = make();
    wm.dispatch({ type: "window/move", id: "a", x: 100, gesture: "g1", intent: intent("start") });
    const out = wm.dispatch({ type: "window/move", id: "a", x: 9999, gesture: "g1", gestureStart: { a: { x: 9999 } }, intent: intent("cancel") });
    assert.equal(out.reason, "invalid-restore");
    assert.equal(wm.dispatch({ type: "window/move", id: "a", x: 9999, gestureStart: { a: { x: 9999 } }, intent: intent("cancel") }).reason, "invalid-restore");
  });

  test("a restore entry for a window that was not in the gesture's start is refused; a closed window is skipped", () => {
    const wm = make();
    wm.dispatch({ type: "window/move", id: "a", x: 100, gesture: "g1", intent: intent("start") });
    wm.create(W("late", 700));
    const out = wm.dispatch({ type: "window/move", id: "a", x: 0, restore: { late: { x: 1 } }, gesture: "g1", intent: intent("cancel") });
    assert.deepEqual([out.reason, out.detail.id, out.detail.reason], ["invalid-restore", "late", "not-in-the-gesture-start"]);
    const gone = wm.dispatch({ type: "window/move", id: "a", x: 0, restore: { ghost: { x: 1 } }, gesture: "g1", intent: intent("cancel") });
    assert.equal(gone.ok, true);
  });

  test("an edit session's cancel and a refused commit still put everything back", () => {
    const wm = make();
    const session = wm.beginEdit("a", { kind: "move" });
    session.update({ dx: 100 });
    assert.equal(place(wm.state, "b").x, 400);
    assert.equal(session.cancel().ok, true);
    assert.deepEqual([place(wm.state).x, place(wm.state, "b").x], [0, 300]);
  });

  test("checkAll also runs on a restore (a start that now breaks a requirement is not forced back)", () => {
    const veto = { name: "veto", kind: "requirement", checkAll: (ctx) => (ctx.proposal.a?.x === 0 ? { ok: false, reason: "no-origin" } : true) };
    const wm = createWindowManager({ history: true, state: floating(W("a", 0)), policies: [veto] });
    wm.dispatch({ type: "window/move", id: "a", x: 100, gesture: "g1", intent: intent("start") });
    const out = wm.dispatch({ type: "window/move", id: "a", x: 0, gesture: "g1", intent: intent("cancel") });
    assert.deepEqual([out.ok, out.reason, out.detail.reason], [false, "policy-violation", "no-origin"]);
  });

  test("in a transaction the start is recorded where the gesture began", () => {
    const wm = make();
    const out = wm.transaction((tx) => {
      tx.dispatch({ type: "window/move", id: "a", x: 100, gesture: "g9", intent: intent("start") });
      tx.dispatch({ type: "window/move", id: "a", x: 0, restore: { b: { x: 300 } }, gesture: "g9", intent: intent("cancel") });
    });
    assert.equal(out.ok, true);
    assert.deepEqual([place(wm.state).x, place(wm.state, "b").x], [0, 300]);
  });
});

describe("S6 and S7: checkAll covers every geometry-changing command and says who changed what", () => {
  // The proposal holds the windows the command changed; one it left alone is read from ctx.state (it is unchanged there).
  const rectOf = (ctx, id) => ctx.proposal[id] ?? ctx.state.windows[id]?.placement;
  const keepX = { name: "keep-x", kind: "requirement", checkAll: (ctx) => (rectOf(ctx, "a").width !== rectOf(ctx, "b").width ? { ok: false, reason: "widths-differ", detail: { ids: Object.keys(ctx.proposal) } } : true) };
  const mk = (...policies) => createWindowManager({ history: true, state: floating(W("a", 0), W("b", 300)), policies: [...policies] });

  test("window/set-constraints that clamps one side of a width link is refused", () => {
    const wm = mk(keepX);
    const before = wm.state;
    const out = wm.dispatch({ type: "window/set-constraints", id: "b", constraints: { maxWidth: 90 } });
    assert.deepEqual([out.ok, out.reason, out.detail.reason], [false, "policy-violation", "widths-differ"]);
    assert.equal(wm.state, before);
  });

  test("window/create is judged (a window created with another width breaks the rule)", () => {
    const only = { name: "no-33", kind: "requirement", checkAll: (ctx) => !Object.values(ctx.proposal).some((r) => r.width === 33) || { ok: false, reason: "no-33" } };
    const wm = mk(only);
    const out = wm.dispatch(W("c", 700, { placement: { x: 700, y: 0, width: 33, height: 100 } }));
    assert.deepEqual([out.ok, out.reason, out.detail.reason], [false, "policy-violation", "no-33"]);
    assert.equal(wm.state.windows.c, undefined);
  });

  test("a rule-applied change (continuous constraints) is judged, and a non-geometry command is not", () => {
    const calls = [];
    const probe = { name: "probe", kind: "requirement", checkAll: (ctx) => (calls.push([ctx.command.type, ctx.kind, Object.keys(ctx.proposal).sort().join()]), true) };
    const wm = mk(probe);
    wm.setRules([{ match: { id: "b" }, set: { constraints: { maxWidth: 60 } }, lifetime: "continuous" }]);
    assert.deepEqual(calls.at(-1), ["rules/set", "other", "b"]);
    calls.length = 0;
    wm.dispatch({ type: "window/set-title", id: "a", title: "x" });
    wm.setExtensionData("@o/n", 1);
    assert.deepEqual(calls, [], "no geometry changed: no checkAll");
  });

  test("workspace and mode changes that change how a window is placed are judged", () => {
    const seen = [];
    const probe = { name: "probe", kind: "requirement", checkAll: (ctx) => (seen.push([ctx.command.type, Object.keys(ctx.proposal).join()]), true) };
    const wm = createWindowManager({ history: true, state: update(createState({ workspaces: ["main", "two"] }), W("a", 0)).state, policies: [probe] });
    wm.dispatch({ type: "window/set-mode", id: "a", mode: "tiled" });
    assert.deepEqual(seen, [], "a window that is now laid out is no longer a floating one");
    wm.dispatch({ type: "window/toggle-floating", id: "a" });
    assert.deepEqual(seen.at(-1), ["window/toggle-floating", "a"], "floating again: placed by its placement");
    wm.dispatch({ type: "window/move-to-workspace", id: "a", workspace: "two" });
    assert.deepEqual(seen.at(-1), ["window/move-to-workspace", "a"]);
  });

  test("it runs once for a batch step and a transaction step, never for a state that did not change", () => {
    let n = 0;
    const probe = { name: "probe", kind: "requirement", checkAll: () => (n++, true) };
    const wm = createWindowManager({ history: true, state: floating(W("a", 0)), policies: [probe] });
    wm.move("a", { x: 0 });
    assert.equal(n, 0, "nothing moved");
    wm.batch([{ type: "window/move", id: "a", x: 5 }, { type: "window/move", id: "a", x: 6 }]);
    assert.equal(n, 2);
    wm.transaction((tx) => tx.move("a", { x: 9 }));
    assert.equal(n, 3);
  });

  test("ctx.settled names how each window got where it is (policy names, size-limits)", () => {
    let seen;
    const grow = { name: "grow", prefer: () => null, companions: (rect, ctx) => (ctx.id === "a" ? { b: { x: rect.x + 300, width: 500 } } : null) };
    const clamp = { name: "clamp-b", kind: "requirement", constrain: (r, ctx) => (ctx.id === "b" && r.x > 250 ? { x: 250 } : null) };
    const probe = { name: "probe", kind: "requirement", checkAll: (ctx) => ((seen = plain({ settled: ctx.settled, proposal: ctx.proposal })), true) };
    const wm = createWindowManager({ state: floating(W("a", 0), W("b", 300, { constraints: { maxWidth: 200 } })), policies: [grow, clamp, probe] });
    assert.equal(wm.move("a", { x: 100 }).ok, true);
    assert.deepEqual(Object.keys(seen.settled).sort(), ["a", "b"]);
    assert.deepEqual(seen.settled.a.changedBy, []);
    assert.deepEqual(seen.settled.a.requested, seen.settled.a.final);
    assert.equal(seen.settled.b.requested.x, 400);
    assert.equal(seen.settled.b.requested.width, 500);
    assert.deepEqual([seen.settled.b.final.x, seen.settled.b.final.width], [250, 200]);
    assert.deepEqual(seen.settled.b.changedBy.sort(), ["clamp-b", "size-limits"]);
    assert.deepEqual(seen.settled.b.askedBy, ["grow"]);
    assert.deepEqual(seen.proposal.b, seen.settled.b.final);
  });

  test("a preference that moved the root is named in changedBy", () => {
    let seen;
    const grid = { name: "grid", prefer: (r) => ({ x: Math.round(r.x / 50) * 50 }) };
    const probe = { name: "probe", kind: "requirement", checkAll: (ctx) => ((seen = plain(ctx.settled)), true) };
    createWindowManager({ state: floating(W("a", 0)), policies: [grid, probe] }).move("a", { x: 120 });
    assert.deepEqual(seen.a.changedBy, ["grid"]);
    assert.equal(seen.a.requested.x, 120);
    assert.equal(seen.a.final.x, 100);
  });

  test("ctx.command is one frozen object per command: a stable WeakMap key across hooks", () => {
    const keys = new Set();
    const note = (ctx) => keys.add(ctx.command);
    const wm = createWindowManager({ state: floating(W("a", 0), W("b", 300)), policies: [{ name: "all", kind: "requirement", prefer: undefined, constrain: (r, ctx) => (note(ctx), null), check: (r, ctx) => (note(ctx), true), checkAll: (ctx) => (note(ctx), true), companions: (r, ctx) => (note(ctx), null) }] });
    wm.move("a", { x: 5 });
    assert.equal(keys.size, 1);
    assert.equal(Object.isFrozen([...keys][0]), true);
  });
});

describe("S8: per-namespace { version, value } envelopes", () => {
  test("the slot holds envelopes and there is no parallel versions map", () => {
    const wm = createWindowManager({ extensionData: registration() });
    wm.setExtensionData(NS, { links: [] });
    wm.setExtensionData("@o/plain", 7);
    assert.deepEqual(plain(wm.state.extensions), { [NS]: { version: 2, value: { links: [] } }, "@o/plain": { version: 0, value: 7 } });
    assert.equal("extensionVersions" in wm.state, false);
  });

  test("the logged command is stamped, so a replay without the registry reproduces the versions", () => {
    const wm = createWindowManager({ history: true, extensionData: registration() });
    wm.setExtensionData(NS, { links: [["a", "b"]] });
    wm.dispatch({ type: "extension/set", namespace: NS, value: { links: [] }, version: 99 });
    wm.setExtensionData("@o/u", 1);
    assert.deepEqual(wm.log.map((c) => [c.namespace, c.version]), [[NS, 2], [NS, 2], ["@o/u", 0]]);
    assert.deepEqual(replay(wm.origin, wm.log), wm.state);
    assert.equal(replay(wm.origin, wm.log).extensions[NS].version, 2);
  });

  test("a caller-supplied version for an unregistered namespace is ignored (stamp 0)", () => {
    const wm = createWindowManager({ history: true });
    wm.dispatch({ type: "extension/set", namespace: "@o/ver", value: 1, version: 5 });
    assert.equal(wm.state.extensions["@o/ver"].version, 0);
    assert.equal(wm.log[0].version, 0);
    assert.deepEqual(replay(wm.origin, wm.log), wm.state);
  });

  test("the pure handler honours a version it is given (that is what a replay of a stamped log does)", () => {
    assert.equal(update(createState(), { type: "extension/set", namespace: "x", value: 1, version: 3 }).state.extensions.x.version, 3);
  });

  test("migration replaces the whole envelope atomically", () => {
    const wm = createWindowManager({ extensionData: registration() });
    assert.equal(wm.restoreState({ ...createState(), extensions: { [NS]: { version: 1, value: { pairs: [1] } } } }).ok, true);
    assert.deepEqual(plain(wm.state.extensions[NS]), { version: 2, value: { links: [1] } });
  });

  test("diffStates and explain read envelopes (version shows in inspectExtensions)", () => {
    const wm = createWindowManager({ extensionData: registration(), explain });
    wm.setExtensionData(NS, { links: [] });
    assert.deepEqual(wm.inspectExtensions().namespaces.map((n) => [n.namespace, n.version, n.registered, n.supported]), [[NS, 2, true, 2]]);
  });
});

describe("S9: replay refuses a bad start when given a registration", () => {
  test("a bad payload, a future version and a malformed slot throw a WindowAlgebraError naming the reason", () => {
    const start = (extensions) => ({ ...createState(), extensions });
    const opts = { extensionData: registration() };
    assert.throws(() => replay(start({ [NS]: { version: 2, value: { nope: 1 } } }), [], undefined, opts), (e) => e instanceof WindowAlgebraError && e.reason === "invalid-extension-data" && e.category === "invalid");
    assert.throws(() => replay(start({ [NS]: { version: 9, value: { links: [] } } }), [], undefined, opts), (e) => e.reason === "future-extension-version");
    assert.throws(() => replay(start("str"), [], undefined, opts), (e) => e.reason === "invalid-state");
  });
});

describe("S10: wm.extensionData() is read-only", () => {
  test("it returns a frozen deep copy, never the live state", () => {
    const wm = createWindowManager({ history: true });
    wm.setExtensionData(NS, { links: [{ a: 1 }] });
    const one = wm.extensionData(NS);
    assert.equal(Object.isFrozen(one) && Object.isFrozen(one.links) && Object.isFrozen(one.links[0]), true);
    assert.throws(() => { "use strict"; one.links.push(1); }, TypeError);
    const all = wm.extensionData();
    assert.equal(Object.isFrozen(all), true);
    assert.notEqual(all[NS], wm.state.extensions[NS], "not the envelope");
    // a loaded (unfrozen) state is copied too
    const loaded = createWindowManager();
    loaded.restoreState({ ...createState(), extensions: { x: { version: 0, value: { deep: [1] } } } });
    const view = loaded.extensionData("x");
    assert.equal(Object.isFrozen(view.deep), true);
    assert.notEqual(view, loaded.state.extensions.x.value);
    assert.deepEqual(plain(loaded.state.extensions.x.value), { deep: [1] });
  });
});

describe("nits", () => {
  test("an unchanged extension/set emits no event and notifies nobody", () => {
    const wm = createWindowManager({ history: true });
    wm.setExtensionData("@o/k", { k: 1 });
    let notes = 0;
    wm.subscribe(() => (notes += 1));
    const logged = wm.log.length;
    const out = wm.setExtensionData("@o/k", { k: 1 });
    assert.deepEqual([out.ok, out.outcome, out.events], [true, "unchanged", []]);
    assert.equal(notes, 0);
    assert.equal(wm.removeExtensionData("@o/none").outcome, "unchanged");
    assert.equal(notes, 0);
    assert.equal(wm.log.length, logged);
  });

  test("a validate cannot override the reserved detail fields", () => {
    const wm = createWindowManager({ extensionData: { x: { version: 1, validate: () => ({ reason: "mine", detail: { namespace: "spoof", reason: "spoof2", extra: 1 } }) } } });
    assert.deepEqual(wm.setExtensionData("x", 1).detail, { namespace: "x", reason: "mine", extra: 1 });
  });

  test("a checkAll or check detail cannot override policy", () => {
    const wm = createWindowManager({ state: floating(W("a", 0)), policies: [{ name: "real", kind: "requirement", checkAll: () => ({ ok: false, reason: "mine", detail: { policy: "spoof", reason: "spoof2", extra: 1 } }) }] });
    assert.deepEqual(wm.move("a", { x: 5 }).detail, { policy: "real", reason: "mine", extra: 1 });
    const check = createWindowManager({ state: floating(W("a", 0)), policies: [{ name: "real", kind: "requirement", check: () => ({ ok: false, detail: { policy: "spoof" } }) }] });
    assert.equal(check.move("a", { x: 5 }).detail.policy, "real");
  });

  test("Object.create(null) objects are accepted (and copied to plain ones); symbol keys and non-enumerables are dropped", () => {
    const wm = createWindowManager();
    const bare = Object.create(null);
    bare.k = 1;
    const odd = { a: 1, [Symbol("s")]: 2 };
    Object.defineProperty(odd, "hidden", { value: 3, enumerable: false });
    assert.equal(wm.setExtensionData("@o/bare", bare).ok, true);
    assert.equal(wm.setExtensionData("@o/odd", odd).ok, true);
    assert.deepEqual(wm.extensionData("@o/bare"), { k: 1 });
    assert.deepEqual(Object.getOwnPropertySymbols(wm.extensionData("@o/odd")), []);
    assert.deepEqual(Object.keys(wm.extensionData("@o/odd")), ["a"]);
  });

  test(`at most ${MAX_EXTENSION_NAMESPACES} namespaces: limit-exceeded (category invalid), also on load`, () => {
    const wm = createWindowManager();
    for (let i = 0; i < MAX_EXTENSION_NAMESPACES; i += 1) assert.equal(wm.setExtensionData(`@o/n${i}`, i).ok, true);
    const out = wm.setExtensionData("@o/one-more", 1);
    assert.deepEqual([out.ok, out.reason, out.category, out.detail.limit], [false, "limit-exceeded", "invalid", "namespaces"]);
    assert.equal(wm.setExtensionData("@o/n0", 99).ok, true, "replacing one is fine");
    assert.equal(wm.removeExtensionData("@o/n1").ok, true);
    assert.equal(wm.setExtensionData("@o/one-more", 1).ok, true);
    const crowded = Object.fromEntries(Array.from({ length: MAX_EXTENSION_NAMESPACES + 1 }, (_v, i) => [`n${i}`, { version: 0, value: i }]));
    const load = createWindowManager().restoreState({ ...createState(), extensions: crowded });
    assert.deepEqual([load.ok, load.reason, load.category], [false, "limit-exceeded", "invalid"]);
  });

  test("the whole slot may take at most 2 MB: limit-exceeded, also on load", () => {
    const wm = createWindowManager();
    const chunk = "x".repeat(250000);
    const fits = Math.floor(MAX_EXTENSION_SLOT_BYTES / (chunk.length + 2));
    for (let i = 0; i < fits; i += 1) assert.equal(wm.setExtensionData(`@o/b${i}`, chunk).ok, true);
    const out = wm.setExtensionData("@o/over", chunk);
    assert.deepEqual([out.ok, out.reason, out.category, out.detail.limit], [false, "limit-exceeded", "invalid", "bytes"]);
    assert.equal(wm.setExtensionData("@o/small", 1).ok, true);
    const state = { ...createState(), extensions: Object.fromEntries(Array.from({ length: fits + 1 }, (_v, i) => [`b${i}`, { version: 0, value: chunk }])) };
    assert.equal(createWindowManager().restoreState(state).reason, "limit-exceeded");
  });

  test("window/set-data validates JSON like extension data", () => {
    const wm = createWindowManager({ history: true });
    wm.create({ id: "a" });
    const before = wm.state;
    for (const bad of [new Map(), new Date(), () => 1, NaN, { x: undefined }, [1, , 3]]) {
      const out = wm.setData("a", bad);
      assert.deepEqual([out.ok, out.reason, out.category], [false, "invalid-window-data", "invalid"], String(bad));
      assert.equal(out.detail.id, "a");
    }
    assert.equal(wm.setData("a", "x".repeat(262144)).detail.reason, "too-large");
    assert.equal(wm.state, before);
    assert.equal(wm.setData("a", { ok: [1] }).ok, true);
    assert.equal(wm.setData("a", { ok: [1] }).outcome, "unchanged");
    assert.equal(update(createState(), { type: "window/set-data", id: "a", data: 1 }).reason, "unknown-window");
  });

  test("an edit session's settle does not run a registration's validate again", () => {
    let calls = 0;
    const wm = createWindowManager({ history: true, state: floating(W("a", 0)), extensionData: { x: { version: 1, validate: () => (calls++, true) } } });
    wm.setExtensionData("x", 1);
    const base = calls;
    const session = wm.beginEdit("a", { kind: "move" });
    session.update({ dx: 5 });
    wm.setExtensionData("x", 2);
    const during = calls;
    session.commit();
    assert.equal(calls, during, "settleRun replays without validating again");
    assert.equal(during, base + 1);
  });

  test("the constructor's refusal is a WindowAlgebraError (a TypeError with reason, category, detail)", () => {
    try {
      createWindowManager({ extensionData: registration(), state: { ...createState(), extensions: { [NS]: { version: 2, value: { nope: 1 } } } } });
      assert.fail("should throw");
    } catch (error) {
      assert.ok(error instanceof TypeError);
      assert.equal(error.name, "WindowAlgebraError");
      assert.deepEqual([error.reason, error.category, error.detail.namespace, error.detail.reason], ["invalid-extension-data", "invalid", NS, "needs-links"]);
    }
  });
});
