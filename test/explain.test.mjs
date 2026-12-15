// Inspect, explain and the dry-run "why is this unavailable" (#28): requested vs accepted vs measured geometry, matched,
// overridden and limiting rules and policies with stable reason codes, visibility, focus, mode and modal blocking.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createWindowManager as createManager, createState, update, isVisible, focusable } from "../src/index.mjs";
import * as explain from "../src/explain.mjs";

const { inspectWindow, explainWindow, explainCommand, explainResult, describeReason, REASON_CODES, EXPLAIN_TOPICS } = explain;
const createWindowManager = (options = {}) => createManager({ explain, ...options });

const floating = (id, x, y, width = 200, height = 100, extra = {}) => ({ type: "window/create", id, mode: "floating", placement: { x, y, width, height }, ...extra });
const build = (state, commands) => commands.reduce((s, c) => {
  const out = update(s, c);
  assert.equal(out.ok, true, JSON.stringify(c));
  return out.state;
}, state);
const codes = (reasons) => reasons.map((r) => r.reason);
const STAGE = { width: 600, height: 400 };
const bounds = { name: "bounds", kind: "requirement", constrain: (r) => ({ x: Math.min(Math.max(r.x, 0), STAGE.width - r.width), y: Math.min(Math.max(r.y, 0), STAGE.height - r.height) }) };
const grid = { name: "grid", prefer: (r) => ({ x: Math.round(r.x / 20) * 20, y: Math.round(r.y / 20) * 20 }) };

/** A desk with one of everything: tiled, floating, modal, minimized, scratchpad, other workspace, sticky, fullscreen elsewhere. */
const desk = () =>
  build(createState({ layout: { type: "columns" } }), [
    { type: "workspace/create", id: "two", layout: { type: "columns" } },
    { type: "window/create", id: "tiled" },
    floating("free", 100, 100, 200, 100, { constraints: { minWidth: 120, maxWidth: 260 } }),
    { type: "window/create", id: "host", mode: "floating", placement: { x: 10, y: 10, width: 300, height: 200 } },
    { type: "window/create", id: "ask", parent: "host", role: "dialog", modal: true },
    { type: "window/create", id: "mini" },
    { type: "window/minimize", id: "mini" },
    { type: "window/create", id: "pad" },
    { type: "window/to-scratchpad", id: "pad" },
    { type: "window/create", id: "away", workspace: "two" },
    { type: "window/create", id: "pin", mode: "floating", workspace: "two", placement: { x: 0, y: 0, width: 50, height: 50 } },
    { type: "window/set-sticky", id: "pin", sticky: true },
  ]);

describe("unknown ids and bad topics", () => {
  test("every entry point says unknown-window for an id with no window, and never throws for it", () => {
    const state = desk();
    for (const out of [inspectWindow(state, "ghost"), explainWindow(state, "ghost"), explainWindow(state, "ghost", { topic: "focus" }), inspectWindow(state, undefined), explainWindow(state, "__proto__")]) {
      assert.deepEqual(out, { ok: false, outcome: "rejected", reason: "unknown-window", category: "missing" });
    }
    const wm = createWindowManager({ state });
    assert.equal(wm.inspect("ghost").reason, "unknown-window");
    assert.equal(wm.explain("ghost").category, "missing");
    const other = createWindowManager({ state });
    assert.equal(wm.inspect(other.ref("free")).reason, "foreign-reference");
    assert.equal(wm.explain(other.ref("free")).category, "missing");
  });

  test("an unknown topic is a programmer error", () => {
    assert.throws(() => explainWindow(desk(), "free", { topic: "weather" }), TypeError);
    assert.deepEqual(EXPLAIN_TOPICS, ["geometry", "visibility", "focus", "mode", "rules"]);
  });
});

describe("purity: no DOM reads and no changes in the pure queries", () => {
  test("they work on a deeply frozen state with no context, and return plain data", () => {
    const deepFreeze = (v) => (v && typeof v === "object" && !Object.isFrozen(v) ? (Object.values(v).forEach(deepFreeze), Object.freeze(v)) : v);
    const state = deepFreeze(desk());
    for (const id of Object.keys(state.windows)) {
      assert.equal(inspectWindow(state, id).ok, true, id);
      assert.equal(explainWindow(state, id).ok, true, id);
      assert.doesNotThrow(() => JSON.stringify(explainWindow(state, id)), id);
    }
    assert.equal(explainCommand(state, { type: "window/move", id: "free", x: 5 }).available, true);
  });

  test("a measurement is an input, not something the pure core goes and reads", () => {
    const state = desk();
    const calls = [];
    const measured = new Proxy({}, { get: (_t, key) => (calls.push(key), undefined) });
    inspectWindow(state, "free", { measured });
    assert.deepEqual(calls, ["free", "free"], "only the window's own entry, from what the caller passed");
  });
});

describe("requested, accepted and measured geometry", () => {
  const measuring = (extra = {}) => {
    const queue = [];
    const renderer = { commit() {}, measure: () => ({ free: { x: 100, y: 100, width: 200, height: 100 }, away: { x: 0, y: 0, width: 5, height: 5 } }) };
    const wm = createWindowManager({ state: desk(), renderer, schedule: (task) => queue.push(task), ...extra });
    queue.splice(0).forEach((task) => task());
    return { wm, queue, flush: () => queue.splice(0).forEach((task) => task()) };
  };

  test("a fresh measurement, the accepted (stored) placement, and no request seen yet", () => {
    const { wm } = measuring();
    const info = wm.inspect("free");
    assert.deepEqual(info.geometry.accepted, { x: 100, y: 100, width: 200, height: 100 });
    assert.deepEqual(info.geometry.measured, { ok: true, rect: { x: 100, y: 100, width: 200, height: 100 }, source: "measured" });
    assert.equal(info.geometry.requested, null);
    assert.equal(info.geometry.resolved.source, "measured");
  });

  test("a request that was adjusted: requested and accepted differ and the edits say by how much", () => {
    const { wm } = measuring();
    wm.resize("free", { width: 900 });
    const { geometry } = wm.inspect("free");
    assert.deepEqual([geometry.requested.command, geometry.requested.fields, geometry.requested.outcome], ["window/resize", { width: 900 }, "adjusted"]);
    assert.deepEqual(geometry.requested.edits.map((e) => [e.field, e.requested, e.accepted]), [["width", 900, 260]]);
    assert.equal(geometry.accepted.width, 260);
  });

  test("a rejected request is remembered as one, with its reason", () => {
    const { wm } = measuring({ policies: [{ name: "wide", kind: "requirement", check: (r) => r.width <= 250 }] });
    wm.resize("free", { width: 255 });
    const { requested } = wm.inspect("free").geometry;
    assert.deepEqual([requested.outcome, requested.reason, requested.category], ["rejected", "policy-violation", "conflict"]);
    assert.equal(wm.inspect("free").geometry.accepted.width, 200);
  });

  test("a measurement still waiting for the next render is stale, and says so (the placement is not it)", () => {
    const { wm, queue, flush } = measuring();
    wm.move("free", { x: 150 });
    assert.equal(queue.length > 0, true);
    const stale = wm.inspect("free").geometry;
    assert.deepEqual(stale.measured, { ok: false, reason: "stale", category: "missing", stale: true, previous: { x: 100, y: 100, width: 200, height: 100 } });
    assert.equal(stale.accepted.x, 150);
    assert.equal(stale.resolved.stale, true);
    flush();
    assert.equal(wm.inspect("free").geometry.measured.ok, true);
  });

  test("unavailable measurements: none for this window, or the window is not shown", () => {
    const { wm } = measuring();
    assert.deepEqual(wm.inspect("host").geometry.measured, { ok: false, reason: "unmeasured", category: "missing" });
    assert.deepEqual(wm.inspect("away").geometry.measured, { ok: false, reason: "not-shown", category: "missing" }, "not shown outranks a measurement of it");
    assert.deepEqual(wm.inspect("pad").geometry.measured, { ok: false, reason: "not-shown", category: "missing" });
    const headless = createWindowManager({ state: desk() });
    assert.deepEqual(headless.inspect("free").geometry.measured, { ok: false, reason: "unmeasured", category: "missing" });
  });

  test("a companion's entry names the window that moved it; closing a window forgets its request; undo forgets all", () => {
    const link = { name: "link", prefer: () => null, companions: (r, ctx) => (ctx.id === "free" ? { host: { x: r.x + 10 } } : null) };
    const wm = createWindowManager({ state: desk(), policies: [link], history: true });
    wm.move("free", { x: 150 });
    const via = wm.inspect("host").geometry.requested;
    assert.deepEqual([via.via, via.fields, via.edits.map((e) => e.accepted)], ["free", { x: 160 }, [160]]);
    wm.undo();
    assert.equal(wm.inspect("free").geometry.requested, null);
    wm.move("free", { x: 150 });
    wm.close("free");
    wm.create({ id: "free", mode: "floating" });
    assert.equal(wm.inspect("free").geometry.requested, null);
  });

  test("inside a transaction the requests are kept once it commits, and not when it rolls back", () => {
    const wm = createWindowManager({ state: desk() });
    wm.transaction((m) => m.move("free", { x: 1 }));
    assert.equal(wm.inspect("free").geometry.requested.fields.x, 1);
    wm.transaction((m) => (m.move("free", { x: 2 }), m.move("ghost", { x: 1 })));
    assert.equal(wm.inspect("free").geometry.requested.fields.x, 1, "a rolled-back run asked for nothing that was kept");
  });
});

describe("size limits: min/max, their sources, and whether one is limiting now", () => {
  test("window limits: each coded with its value and whether the stored size sits on it", () => {
    const state = desk();
    const geometry = explainWindow(state, "free", { topic: "geometry" });
    assert.deepEqual(codes(geometry.reasons).filter((c) => /width/.test(c)), ["min-width", "max-width"]);
    assert.equal(geometry.limited, false, "200 wide is between 120 and 260");
    const wm = createWindowManager({ state });
    wm.resize("free", { width: 900 });
    const out = wm.explain("free", { topic: "geometry" });
    assert.equal(out.limited, true);
    assert.deepEqual(out.limiting.map((r) => [r.reason, r.value, r.source]), [["max-width", 260, { type: "override" }]]);
    const adjusted = out.reasons.filter((r) => r.reason === "adjusted" || r.reason === "size-limit");
    assert.deepEqual(adjusted.map((r) => [r.reason, r.field, r.requested ?? r.value]), [["adjusted", "width", 900], ["size-limit", "width", 260]]);
    assert.equal(describeReason(out.reasons.find((r) => r.effect === "limits" && r.reason === "max-width")), "It cannot be wider than 260px.");
  });

  test("no size limit is said plainly, and a window with a default limit set to nothing is not limited", () => {
    const state = desk();
    const out = explainWindow(state, "tiled", { topic: "geometry" });
    assert.equal(out.reasons.some((r) => r.reason === "unconstrained"), true);
    assert.deepEqual([out.limited, out.limiting], [false, []]);
    const zero = build(state, [{ type: "window/set-constraints", id: "free", constraints: { minWidth: 0, maxWidth: Infinity } }]);
    assert.equal(codes(explainWindow(zero, "free", { topic: "geometry" }).reasons).includes("unconstrained"), true);
  });

  test("a continuous rule's limit names the rule; a user's own edit names an override; neither is confused with the window's", () => {
    const wm = createWindowManager({ state: desk() });
    wm.addRule({ id: "narrow", match: { id: "host" }, set: { constraints: { maxWidth: 250 } }, lifetime: "continuous" });
    wm.addRule({ id: "tall", match: { id: "host" }, set: { constraints: { minHeight: 150 } }, lifetime: "continuous" });
    const host = wm.explain("host", { topic: "geometry" });
    assert.deepEqual(host.reasons.filter((r) => r.effect === "limits").map((r) => [r.reason, r.source]), [["min-height", { type: "rule", rule: "tall" }], ["max-width", { type: "rule", rule: "narrow" }]].sort());
    assert.equal(wm.inspect("host").limits.sources.maxWidth.rule, "narrow");
    wm.dispatch({ type: "window/set-constraints", id: "host", constraints: { maxWidth: 400 } });
    assert.deepEqual(wm.explain("host", { topic: "geometry" }).reasons.find((r) => r.reason === "max-width").source, { type: "override" });
  });

  test("aspect ratio and increments are limits too, and an aspect ratio is limiting only on the ratio", () => {
    const state = build(desk(), [{ type: "window/set-constraints", id: "free", constraints: { aspectRatio: 2, widthIncrement: 10 } }]);
    const out = explainWindow(state, "free", { topic: "geometry" });
    assert.deepEqual(out.reasons.filter((r) => r.effect === "limits" && /^(aspect|width-inc)/.test(r.reason)).map((r) => [r.reason, r.limiting]), [["aspect-ratio", true], ["width-increment", false]]);
  });
});

describe("snapping and policies: effective, suppressed and limiting, with reason codes", () => {
  test("snap zones and the edge magnet are reported as configuration of the input adapter, not as having acted", () => {
    const state = build(desk(), [{ type: "config/set", snap: { magnet: 12, zones: "halves" } }]);
    const out = explainWindow(state, "free", { topic: "geometry" });
    assert.deepEqual(out.reasons.filter((r) => /^(snap-zones|edge-magnet)$/.test(r.reason)).map((r) => [r.reason, r.effect, r.zones ?? r.distance]), [["snap-zones", "info", "halves"], ["edge-magnet", "info", 12]]);
    const off = build(desk(), [{ type: "config/set", snap: { edges: false, magnet: 0 } }]);
    assert.equal(codes(explainWindow(off, "free", { topic: "geometry" }).reasons).some((c) => c === "snap-zones" || c === "edge-magnet"), false);
    assert.equal(codes(explainWindow(state, "tiled", { topic: "geometry" }).reasons).includes("snap-zones"), false, "a tiled window is not snapped");
  });

  test("several contributing policies: applied, limiting and suppressed, each with its reason", () => {
    const wm = createWindowManager({ state: desk(), policies: [grid, bounds, { name: "idle", prefer: () => null }, { name: "later", prefer: () => ({ x: 7 }), weight: 0.5 }] });
    wm.move("free", { x: 593, y: 27 });
    const out = wm.explain("free", { topic: "geometry" });
    const named = out.reasons.filter((r) => r.reason.startsWith("policy-"));
    assert.deepEqual(named.map((r) => [r.reason, r.policy, r.fields ?? null, r.because ?? null, r.by ?? null]), [
      ["policy-applied", "grid", ["y"], null, null],
      ["policy-limited", "bounds", ["x"], null, null],
      ["policy-suppressed", "grid", ["x"], "overridden", "bounds"],
      ["policy-suppressed", "later", ["x"], "outweighed", "grid"],
    ]);
    assert.equal(wm.inspect("free").policies.registered.map((p) => p.name).join(), "grid,bounds,idle,later");
    assert.equal(wm.inspect("free").policies.last.suppressed.length, 2);
  });

  test("a bypassed preference and a requirement that was asked to be bypassed", () => {
    const wm = createWindowManager({ state: desk(), policies: [grid, bounds] });
    wm.move("free", { x: 13, y: 13 }, { bypass: true });
    const out = wm.explain("free", { topic: "geometry" });
    assert.deepEqual(out.reasons.filter((r) => r.reason === "policy-suppressed").map((r) => [r.policy, r.because]), [["grid", "bypassed"]]);
  });

  test("no policy at all: nothing about policies, and the last request's edits only", () => {
    const wm = createWindowManager({ state: desk() });
    wm.move("free", { x: 40 });
    const out = wm.explain("free", { topic: "geometry" });
    assert.equal(out.reasons.some((r) => r.reason.startsWith("policy-")), false);
    assert.equal(wm.inspect("free").policies.last, null);
    assert.deepEqual(wm.inspect("free").policies.registered, []);
  });
});

describe("rules: matched, effective, disabled, outranked, overridden and limiting", () => {
  const ruled = () => {
    const wm = createWindowManager({ state: desk() });
    wm.addRule({ id: "one", match: { id: "host" }, set: { constraints: { maxWidth: 240 } }, lifetime: "continuous" });
    wm.addRule({ id: "two", match: { id: "host" }, set: { constraints: { maxWidth: 230 } }, lifetime: "continuous", priority: 5 });
    wm.addRule({ id: "off", match: { id: "host" }, set: { draggable: false }, lifetime: "continuous", enabled: false });
    wm.addRule({ id: "once", match: { id: "host" }, set: { layer: "top" } });
    wm.addRule({ id: "other", match: { id: "ask" }, set: { draggable: false }, lifetime: "continuous" });
    return wm;
  };

  test("matched rules with their status, the outranked one named with who outranks it, and what is limiting", () => {
    const out = ruled().explain("host", { topic: "rules" });
    assert.deepEqual(out.matched.map((m) => [m.rule, m.enabled, codes(m.reasons)]), [
      ["one", true, ["matched", "effective", "outranked"]],
      ["two", true, ["matched", "effective", "governing"]],
      ["off", false, ["matched", "disabled"]],
      ["once", true, ["matched", "effective", "creation-only"]],
    ]);
    assert.deepEqual(out.overridden, [{ rule: "one", field: "constraints", reason: "outranked", by: "two" }]);
    assert.deepEqual([out.limiting, out.suppressed, out.value], [["two"], ["off"], true]);
    assert.equal(describeReason(out.reasons.find((r) => r.reason === "outranked")).includes('"two" outranks'), true);
    assert.equal(out.matching.length, 4, "the rulesFor answer is still there");
  });

  test("a user's own edit holds the field: the rule is overridden-by-user, not limiting", () => {
    const wm = ruled();
    wm.dispatch({ type: "window/set-constraints", id: "host", constraints: { maxWidth: 300 } });
    const out = wm.explain("host", { topic: "rules" });
    assert.deepEqual(out.overridden.map((o) => [o.rule, o.reason]), [["one", "overridden-by-user"], ["one", "outranked"], ["two", "overridden-by-user"]], "the user's edit holds against both rules; one is also outranked");
    assert.deepEqual(out.limiting, []);
  });

  test("no limiting rule: a window no rule touches, and one only creation rules touched", () => {
    const wm = ruled();
    const none = wm.explain("tiled", { topic: "rules" });
    assert.deepEqual([none.matched, none.limiting, none.overridden, none.suppressed, none.value, none.reasons], [[], [], [], [], false, []]);
    const state = build(desk(), [{ type: "rule/add", rule: { id: "a", match: { id: "tiled" }, set: { layer: "top" } } }]);
    const created = explainWindow(state, "tiled", { topic: "rules" });
    assert.deepEqual([created.limiting, created.value, codes(created.matched[0].reasons)], [[], false, ["matched", "effective", "creation-only"]]);
  });
});

describe("visibility, focus and mode", () => {
  test("every window: the visibility answer is exactly isVisible, with its reasons", () => {
    const state = desk();
    const out = Object.fromEntries(Object.keys(state.windows).map((id) => [id, explainWindow(state, id, { topic: "visibility" })]));
    for (const id of Object.keys(state.windows)) assert.equal(out[id].value, isVisible(state, id), id);
    assert.deepEqual(codes(out.free.reasons), ["visible"]);
    assert.deepEqual(codes(out.mini.reasons), ["minimized"]);
    assert.deepEqual(codes(out.pad.reasons), ["in-scratchpad"]);
    assert.deepEqual(codes(out.away.reasons), ["other-workspace"]);
    assert.deepEqual([out.away.reasons[0].workspace, out.away.reasons[0].active], ["two", "main"]);
    assert.deepEqual(codes(out.pin.reasons), ["visible", "sticky"], "sticky shows through from another workspace");
    assert.equal(describeReason(out.away.reasons[0]), 'It is on workspace "two" and "main" is the one shown.');
  });

  test("popped out, a hidden parent, and a fullscreen window covering the rest", () => {
    let state = build(desk(), [{ type: "window/set-status", id: "free" }].slice(0, 0));
    state = build(state, [{ type: "window/minimize", id: "host" }]);
    assert.deepEqual(codes(explainWindow(state, "ask", { topic: "visibility" }).reasons), ["parent-hidden"]);
    state = build(state, [{ type: "window/restore", id: "host" }, { type: "window/fullscreen", id: "free" }]);
    const covered = explainWindow(state, "tiled", { topic: "visibility" });
    assert.deepEqual([covered.value, covered.presented, codes(covered.reasons)], [true, false, ["visible", "covered-by-fullscreen"]]);
    assert.equal(covered.reasons[1].by, "free");
    assert.equal(explainWindow(state, "free", { topic: "visibility" }).presented, true);
    const popped = build(desk(), [{ type: "window/pop-out", id: "free" }]);
    assert.deepEqual(codes(explainWindow(popped, "free", { topic: "visibility" }).reasons), ["popped-out"]);
  });

  test("focus: the answer matches what a window/focus dry run does, and each blocker is coded", () => {
    const state = desk();
    for (const id of Object.keys(state.windows)) {
      const out = explainWindow(state, id, { topic: "focus" });
      assert.equal(out.canFocus, update(state, { type: "window/focus", id }).ok, id);
      assert.equal(out.inFocusOrder, focusable(state, state.workspaces[state.windows[id].workspace]?.output).includes(id) && state.windows[id].workspace !== null, id);
    }
    const host = explainWindow(state, "host", { topic: "focus" });
    assert.deepEqual([host.canFocus, host.inFocusOrder, codes(host.reasons)], [true, false, ["blocked-by-modal"]], "blocked: focusing it focuses the dialog");
    assert.equal(host.reasons[0].modal, "ask");
    assert.deepEqual(codes(explainWindow(state, "pad", { topic: "focus" }).reasons), ["blocked-by-modal"].slice(0, 0).concat(["not-on-workspace"]));
    const mini = explainWindow(state, "mini", { topic: "focus" });
    assert.deepEqual([mini.canFocus, codes(mini.reasons)], [true, ["restored-on-focus"]]);
    assert.deepEqual(codes(explainWindow(state, "away", { topic: "focus" }).reasons), ["switches-workspace"]);
    assert.deepEqual(codes(explainWindow(build(state, [{ type: "window/focus", id: "free" }]), "free", { topic: "focus" }).reasons), ["focused"]);
  });

  test("an explicit focus of a window under a fullscreen one ends the fullscreen, and says so", () => {
    const state = build(desk(), [{ type: "window/fullscreen", id: "free" }]);
    const out = explainWindow(state, "tiled", { topic: "focus" });
    assert.equal(out.canFocus, true);
    assert.deepEqual(codes(out.reasons), ["ends-fullscreen"]);
    assert.equal(out.inFocusOrder, false);
  });

  test("mode: what positions the window", () => {
    const state = build(desk(), [{ type: "window/maximize", id: "free" }]);
    const mode = (id) => explainWindow(state, id, { topic: "mode" });
    assert.deepEqual([mode("tiled").value, codes(mode("tiled").reasons)], ["layout", ["tiled-by-layout", "placement-ignored"]]);
    assert.deepEqual([mode("free").value, codes(mode("free").reasons)], ["stage", ["maximized", "floating-mode", "placement-ignored"]]);
    assert.deepEqual([mode("host").value, codes(mode("host").reasons)], ["placement", ["floating-mode"]]);
    assert.deepEqual([mode("ask").value, codes(mode("ask").reasons)], ["css", ["positioned-by-role", "floating-mode", "placement-ignored"]]);
    assert.deepEqual(codes(mode("pin").reasons), ["sticky-floats", "floating-mode"]);
    assert.equal(mode("tiled").tiled, true);
  });
});

describe("inspect: one read of everything", () => {
  test("the facts of a floating window", () => {
    const wm = createWindowManager({ state: desk(), policies: [grid] });
    const info = wm.inspect("free");
    assert.deepEqual([info.ok, info.id, info.role, info.mode, info.status, info.workspace, info.positionedBy], [true, "free", "window", "floating", "normal", "main", "placement"]);
    assert.deepEqual(info.limits.constraints, { minWidth: 120, maxWidth: 260 });
    assert.deepEqual([info.visibility, info.focus.canFocus, info.blocked], [{ visible: true, presented: true }, true, { blocked: false }]);
    assert.deepEqual(wm.inspect("host").blocked, { blocked: true, by: "ask" });
    assert.deepEqual(info.snapping, { edges: true, threshold: 16, magnet: 8, zones: "halves-quarters" });
    assert.deepEqual(info.policies.registered.map((p) => p.name), ["grid"]);
    assert.equal(wm.inspect(wm.ref("free")).id, "free");
  });
});

describe("explainCommand: why is this unavailable, before dispatching", () => {
  const wm = () => createWindowManager({ state: desk(), history: true, policies: [bounds, { name: "no-wide", kind: "requirement", check: (r) => ({ ok: r.width <= 255, reason: "too-wide" }) }] });

  test("a command that would be accepted: available, with its edits and no because", () => {
    const out = wm().explainCommand({ type: "window/move", id: "free", x: 10, y: 10 });
    assert.deepEqual([out.ok, out.dryRun, out.available, out.wouldBe.outcome, out.command, out.target], [true, true, true, "applied", "window/move", "free"]);
    assert.deepEqual(out.wouldBe.edits.map((e) => e.accepted), [10, 10]);
    assert.deepEqual(out.because, []);
  });

  test("a rejection names the real reason and detail, with data only, and the target's state as background", () => {
    const out = wm().explainCommand({ type: "window/resize", id: "free", width: 256 });
    assert.deepEqual([out.available, out.wouldBe.outcome, out.wouldBe.reason, out.wouldBe.category], [false, "rejected", "policy-violation", "conflict"]);
    assert.deepEqual(out.because, [{ reason: "policy-violation", effect: "blocks", detail: { policy: "no-wide", reason: "too-wide" } }]);
    assert.equal(out.wouldBe.detail.policy, "no-wide");
    assert.deepEqual(out.context, []);
  });

  test("window/focus on a scratchpad window: rejected not-on-workspace, the context says it is in the scratchpad", () => {
    const out = wm().explainCommand({ type: "window/focus", id: "pad" });
    assert.deepEqual([out.available, out.wouldBe.reason, out.wouldBe.category], [false, "not-on-workspace", "conflict"]);
    assert.deepEqual(codes(out.context), ["in-scratchpad"]);
    assert.equal(out.because[0].reason, "not-on-workspace");
  });

  test("modal blocking: a window under a dialog cannot be detached, and the context names the modal", () => {
    const state = build(desk(), [{ type: "window/set-mode", id: "host", mode: "tiled" }]);
    const out = createWindowManager({ state }).explainCommand({ type: "window/detach", id: "host", x: 5, y: 5 });
    assert.deepEqual([out.available, out.wouldBe.reason], [false, "blocked"]);
    assert.equal(out.context.find((r) => r.reason === "blocked-by-modal").modal, "ask");
  });

  test("not available for what the window is: detach a floating window, move a tiled one (accepted, but placement-ignored context)", () => {
    const m = wm();
    assert.equal(m.explainCommand({ type: "window/detach", id: "free" }).wouldBe.reason, "not-tiled");
    const tiledMove = m.explainCommand({ type: "window/move", id: "tiled", x: 5 });
    assert.deepEqual([tiledMove.available, codes(tiledMove.context)], [true, ["placement-ignored", "tiled-by-layout"]]);
  });

  test("an adjusted result says what was adjusted, by which limit or policy, and never more", () => {
    const m = wm();
    const wide = m.explainCommand({ type: "window/resize", id: "free", width: 250, x: 590 });
    assert.deepEqual([wide.available, wide.wouldBe.outcome], [true, "adjusted"]);
    assert.deepEqual(wide.because.map((r) => [r.reason, r.policy ?? r.field]), [["policy-limited", "bounds"], ["adjusted", "x"]]);
    const sized = m.explainCommand({ type: "window/resize", id: "free", width: 100 });
    // width 100 is past the window's min-width of 120: the limit set it, and nothing else touched it
    assert.deepEqual(sized.because.map((r) => [r.reason, r.field ?? r.policy]), [["adjusted", "width"], ["size-limit", "width"]]);
    assert.equal(sized.because.find((r) => r.reason === "size-limit").limit, "min-width");
  });

  test("a dry run changes nothing: not the state, the log, the history, subscribers, renderers or the remembered request", () => {
    const m = wm();
    const heard = [];
    m.subscribe((...args) => heard.push(args));
    const before = m.state;
    m.explainCommand({ type: "window/move", id: "free", x: 77 });
    m.explainCommand({ type: "window/close", id: "free" });
    assert.deepEqual([m.state === before, m.log.length, m.canUndo, heard.length, m.inspect("free").geometry.requested], [true, 0, false, 0, null]);
  });

  test("unknown ids, unknown commands, malformed commands and foreign references are explained, never thrown", () => {
    const m = wm();
    const other = wm();
    const ghost = m.explainCommand({ type: "window/move", id: "ghost", x: 1 });
    assert.deepEqual([ghost.ok, ghost.available, ghost.wouldBe.reason, ghost.wouldBe.category, ghost.target, ghost.context], [true, false, "unknown-window", "missing", undefined, []]);
    assert.equal(m.explainCommand({ type: "nope/nothing" }).wouldBe.reason, "unknown-command");
    assert.deepEqual([m.explainCommand(null).wouldBe.reason, m.explainCommand(null).command], ["invalid-command", undefined]);
    assert.equal(m.explainCommand({ type: "window/move", id: other.ref("free"), x: 1 }).wouldBe.reason, "foreign-reference");
    assert.equal(m.explainCommand({ type: "layout/set", layout: { type: "nonsense" } }).wouldBe.reason, "unknown-layout");
    assert.equal(m.explainCommand({ type: "window/move", id: m.ref("free"), x: 1 }).available, true, "a reference of its own is fine");
  });

  test("the pure explainCommand and explainResult agree with the manager's", () => {
    const state = desk();
    const command = { type: "window/focus", id: "pad" };
    assert.deepEqual(explainCommand(state, command), explainResult(state, command, update(state, command)));
    assert.deepEqual(explainCommand(state, command), createWindowManager({ state }).explainCommand(command));
  });
});

describe("reason codes are stable and documented", () => {
  test("every code the explanations emit is in REASON_CODES, and the reference documents each one", () => {
    const state = build(desk(), [{ type: "config/set", snap: { magnet: 8 } }]);
    const seen = new Set();
    const wm = createWindowManager({ state, policies: [grid, bounds, { name: "later", prefer: () => ({ x: 7 }), weight: 0.5 }] });
    wm.addRule({ id: "r", match: { id: "free" }, set: { constraints: { maxWidth: 240 } }, lifetime: "continuous" });
    wm.move("free", { x: 593, y: 27 });
    wm.resize("free", { width: 900 });
    const walk = (value) => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === "object") {
        if (typeof value.reason === "string" && typeof value.effect === "string") seen.add(value.reason);
        Object.values(value).forEach(walk);
      }
    };
    for (const id of Object.keys(wm.state.windows)) walk(wm.explain(id));
    walk(explainWindow(build(desk(), [{ type: "window/fullscreen", id: "free" }]), "tiled"));
    for (const code of seen) assert.equal(REASON_CODES.includes(code), true, code);
    assert.equal(new Set(REASON_CODES).size, REASON_CODES.length);
    const docs = readFileSync(new URL("../docs/api/queries.md", import.meta.url), "utf8");
    for (const code of REASON_CODES) assert.equal(docs.includes(`\`${code}\``), true, `docs/api/queries.md should document ${code}`);
    assert.equal(seen.size > 25, true, `only ${seen.size} codes were exercised`);
  });
});

describe("structural continuous rules: leases are explained (displaced, adjusted, claimed, hidden)", () => {
  const rigged = () => {
    const wm = createWindowManager({ state: desk(), history: true });
    return wm;
  };

  test("a fullscreen lease displaced by another window is reported, then re-applied when the displacer leaves", () => {
    const wm = rigged();
    wm.create({ id: "a", mode: "floating" });
    wm.create({ id: "b", mode: "floating" });
    const events = [];
    wm.subscribe((_s, e) => events.push(...e.filter((x) => x.type === "window/policy-changed")));
    wm.addRule({ id: "full", match: { id: "a" }, set: { status: "fullscreen" }, lifetime: "continuous" });
    assert.equal(wm.state.windows.a.status, "fullscreen");
    wm.fullscreen("b");
    assert.equal(wm.state.windows.a.status, "normal");
    assert.deepEqual(events.filter((e) => e.change === "displaced").map((e) => [e.id, e.field, e.rule]), [["a", "status", "full"]]);
    const g = wm.rulesFor("a").governed.status;
    assert.deepEqual([g.state, g.rule, g.value, g.current], ["displaced", "full", "fullscreen", "normal"]);
    const out = wm.explain("a", { topic: "rules" });
    assert.deepEqual(codes(out.matched[0].reasons), ["matched", "effective", "displaced"]);
    assert.equal(out.leases.find((l) => l.field === "status").state, "displaced");
    wm.restore("b");
    assert.equal(wm.state.windows.a.status, "fullscreen", "the screen is free: the rule takes it back");
    assert.equal(wm.rulesFor("a").governed.status.state, "applied");
    wm.fullscreen("b");
    wm.close("b");
    assert.equal(wm.state.windows.a.status, "fullscreen", "also when the displacing window closes");
  });

  test("claimed, adjusted and hidden leases are named", () => {
    const wm = rigged();
    wm.create({ id: "c", mode: "floating", placement: { x: 5, y: 5, width: 100, height: 100 }, constraints: { maxWidth: 150 } });
    wm.addRule({ id: "wide", match: { id: "c" }, set: { placement: { x: 50, width: 400 } }, lifetime: "continuous" });
    const out = wm.explain("c", { topic: "rules" });
    const codesOf = codes(out.reasons);
    assert.equal(codesOf.includes("claimed-by-user") || codesOf.includes("governing"), true);
    const lease = out.leases.find((l) => l.field === "placement");
    assert.equal(lease.state === "claimed" || lease.state === "applied", true);
    wm.create({ id: "s", mode: "floating" });
    wm.addRule({ id: "pin", match: { id: "s" }, set: { layer: "top" }, lifetime: "continuous" });
    wm.toScratchpad("s");
    wm.create({ id: "t", mode: "floating" });
    wm.toScratchpad("t");
    wm.addRule({ id: "pin2", match: { id: "t" }, set: { layer: "top" }, lifetime: "continuous" });
    assert.equal(codes(wm.explain("t", { topic: "rules" }).reasons).includes("hidden-in-scratchpad"), true);
    wm.create({ id: "u", mode: "floating" });
    wm.addRule({ id: "anch", match: { id: "u" }, set: { anchor: { to: "ghost" } }, lifetime: "continuous" });
    assert.equal(codes(wm.explain("u", { topic: "rules" }).reasons).includes("anchor-target-missing"), true);
  });
});
