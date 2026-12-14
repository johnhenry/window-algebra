import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createState, update, replay, rulesFor, createWindowManager } from "../src/index.mjs";

const run = (state, ...commands) => commands.reduce((s, c) => {
  const out = update(s, c);
  assert.equal(out.ok, true, `${c.type}: ${out.reason}`);
  return out.state;
}, state);
const reason = (state, command) => update(state, command).reason;
const rule = (id, set, extra = {}) => ({ id, lifetime: "continuous", match: { app: "t" }, set, ...extra });
const base = (...more) => run(createState(), { type: "workspace/create", id: "two" }, { type: "window/create", id: "a", app: "t" }, { type: "window/create", id: "b" }, ...more);
const lease = (state, field, id = "a") => state.windows[id].policy?.[field];

describe("structural continuous policies (#33)", () => {
  test("mode: the rule goes through set-mode, so the layout tree follows; ending the match gives it back", () => {
    let state = base();
    assert.equal(state.windows.a.mode, "tiled");
    state = run(state, { type: "rule/add", rule: rule("float", { mode: "floating" }) });
    assert.equal(state.windows.a.mode, "floating");
    assert.deepEqual(lease(state, "mode"), { rule: "float", base: "tiled", applied: "floating" });
    assert.equal(state.windows.b.mode, "tiled");
    const dropped = run(state, { type: "rule/disable", id: "float" });
    assert.equal(dropped.windows.a.mode, "tiled");
    assert.equal(dropped.windows.a.policy, undefined);
    assert.deepEqual(dropped.workspaces[dropped.windows.a.workspace].windows, state.workspaces[state.windows.a.workspace].windows);
    // The same state a user's own set-mode produces (the tree holds the window again).
    const byHand = run(base(), { type: "window/set-mode", id: "a", mode: "floating" }, { type: "window/set-mode", id: "a", mode: "tiled" });
    assert.deepEqual(dropped.layoutTrees ?? dropped.workspaces, byHand.layoutTrees ?? byHand.workspaces);
  });

  test("layer: the window moves in the stack, descendants travel with it", () => {
    let state = base({ type: "window/create", id: "kid", parent: "a" });
    state = run(state, { type: "rule/add", rule: rule("top", { layer: "top" }) });
    assert.equal(state.windows.a.layer, "top");
    assert.ok(state.stack.top.includes("a"));
    assert.ok(!state.stack.normal.includes("a"));
    assert.equal(state.windows.kid.layer, "top", "set-layer carries the child");
    state = run(state, { type: "rule/remove", id: "top" });
    assert.equal(state.windows.a.layer, "normal");
    assert.ok(state.stack.normal.includes("a") && !state.stack.top.includes("a"));
  });

  test("workspace: moves through move-to-workspace; a missing workspace is skipped with nothing half applied", () => {
    let state = base();
    state = run(state, { type: "rule/add", rule: rule("ws", { workspace: "two" }) });
    assert.equal(state.windows.a.workspace, "two");
    assert.ok(state.workspaces.two.windows.includes("a"));
    assert.ok(!state.workspaces[lease(state, "workspace").base].windows.includes("a"));
    state = run(state, { type: "rule/remove", id: "ws" });
    assert.equal(state.windows.a.workspace, base().windows.a.workspace);
    assert.ok(state.workspaces[base().windows.a.workspace].windows.includes("a"));
    const before = base();
    const out = update(before, { type: "rule/add", rule: rule("nope", { workspace: "ghost" }) });
    assert.equal(out.ok, true);
    assert.equal(out.state.windows.a.workspace, before.windows.a.workspace);
    assert.equal(out.state.windows.a.policy, undefined);
    assert.deepEqual(out.state.workspaces, before.workspaces);
    assert.deepEqual(out.events.filter((e) => e.type === "window/policy-changed").map((e) => [e.change, e.reason]), [["skipped", "unknown-workspace"]]);
  });

  test("workspace: a skipped policy lands when the workspace appears", () => {
    let state = base({ type: "rule/add", rule: rule("ws", { workspace: "later" }) });
    assert.equal(state.windows.a.policy, undefined);
    state = run(state, { type: "workspace/create", id: "later" });
    assert.equal(state.windows.a.workspace, "later");
  });

  test("workspace: a child (modal parent on another workspace) is left to its parent; a hidden scratchpad window stays hidden", () => {
    let state = run(base(), { type: "window/create", id: "dlg", app: "t", parent: "b", modal: true });
    state = run(state, { type: "rule/add", rule: rule("ws", { workspace: "two" }) });
    assert.equal(state.windows.dlg.workspace, state.windows.b.workspace, "has-parent: skipped");
    assert.equal(state.windows.dlg.policy?.workspace, undefined);
    assert.equal(state.windows.a.workspace, "two");
    const hidden = run(base({ type: "window/to-scratchpad", id: "a" }), { type: "rule/add", rule: rule("ws", { workspace: "two" }) });
    assert.equal(hidden.windows.a.workspace, null);
    assert.equal(hidden.windows.a.policy, undefined);
  });

  test("status: runs the status handlers (minimize drops focus; fullscreen takes the screen)", () => {
    let state = base({ type: "window/focus", id: "a" });
    state = run(state, { type: "rule/add", rule: rule("min", { status: "minimized" }) });
    assert.equal(state.windows.a.status, "minimized");
    assert.notEqual(state.focus.window, "a");
    state = run(state, { type: "rule/remove", id: "min" });
    assert.equal(state.windows.a.status, "normal");
    const full = run(base({ type: "window/fullscreen", id: "b" }), { type: "rule/add", rule: rule("fs", { status: "fullscreen" }) });
    assert.equal(full.windows.a.status, "fullscreen");
    assert.equal(full.windows.b.status, "normal", "one fullscreen window per output");
  });

  test("placement: resizes through window/resize, honours constraints, merges across rules, only governs the keys it names", () => {
    let state = base({ type: "window/set-mode", id: "a", mode: "floating" });
    const own = state.windows.a.placement;
    state = run(state, { type: "rule/add", rule: rule("p1", { placement: { width: 500 } }) }, { type: "rule/add", rule: rule("p2", { placement: { x: 30 } }) });
    assert.equal(state.windows.a.placement.width, 500);
    assert.equal(state.windows.a.placement.x, 30);
    assert.equal(state.windows.a.placement.height, own.height);
    assert.equal(lease(state, "placement").rule, "p2");
    state = run(state, { type: "window/move", id: "a", y: 77 });
    assert.deepEqual(lease(state, "placement").applied, { x: 30, width: 500 }, "y is not governed: moving it is not an override");
    state = run(state, { type: "rule/remove", id: "p2" });
    assert.equal(state.windows.a.placement.x, own.x);
    assert.equal(state.windows.a.placement.width, 500);
    assert.equal(state.windows.a.placement.y, 77);
    const clamped = run(base(), { type: "rule/add", rule: rule("c", { constraints: { maxWidth: 200 } }) }, { type: "rule/add", rule: rule("w", { placement: { width: 900 } }) });
    assert.equal(clamped.windows.a.placement.width, 200, "the handler clamps; the lease records what was written");
    assert.deepEqual(lease(clamped, "placement").applied, { width: 200 });
    assert.notDeepEqual(lease(clamped, "placement"), { overridden: true });
  });

  test("anchor: written to the record; an anchor on a missing window is skipped", () => {
    let state = run(base(), { type: "rule/add", rule: rule("anc", { anchor: { to: "b", side: "right" } }) });
    assert.deepEqual(state.windows.a.anchor, { to: "b", side: "right" });
    state = run(state, { type: "rule/remove", id: "anc" });
    assert.equal(state.windows.a.anchor, null);
    const bad = run(base(), { type: "rule/add", rule: rule("anc", { anchor: { to: "ghost" } }) });
    assert.equal(bad.windows.a.anchor, null);
    assert.equal(bad.windows.a.policy, undefined);
    const self = run(base(), { type: "rule/add", rule: rule("anc", { anchor: { to: "a" } }) });
    assert.equal(self.windows.a.anchor, null);
    assert.equal(reason(base(), { type: "rule/add", rule: rule("x", { anchor: { to: 3 } }) }), "invalid-rule");
  });

  test("a user's own change overrides until the window goes; ending the match leaves it; release hands it back", () => {
    for (const [field, value, edit, own] of [
      ["mode", "floating", { type: "window/set-mode", id: "a", mode: "tiled" }, (w) => w.mode === "tiled"],
      ["layer", "top", { type: "window/set-layer", id: "a", layer: "modal" }, (w) => w.layer === "modal"],
      ["workspace", "two", { type: "window/move-to-workspace", id: "a", workspace: "main" }, (w) => w.workspace === "main"],
      ["status", "maximized", { type: "window/restore", id: "a" }, (w) => w.status === "normal"],
      ["placement", { width: 410 }, { type: "window/resize", id: "a", width: 333 }, (w) => w.placement.width === 333],
    ]) {
      let state = run(base(), { type: "rule/add", rule: rule("r", { [field]: value }) });
      assert.ok(state.windows.a.policy?.[field]?.rule, `${field} applied`);
      state = run(state, edit);
      assert.deepEqual(lease(state, field), { overridden: true }, field);
      assert.ok(own(state.windows.a), field);
      state = run(state, { type: "rule/disable", id: "r" });
      assert.ok(own(state.windows.a), `${field}: the match ending never resets the user's value`);
      state = run(state, { type: "rule/enable", id: "r" });
      assert.ok(own(state.windows.a), `${field}: a new match does not take it back`);
      state = run(state, { type: "window/release-override", id: "a", field });
      assert.ok(!own(state.windows.a), `${field}: released, the rule takes it`);
      assert.ok(state.windows.a.policy[field].rule, field);
    }
  });

  test("a create command's explicit value is the user's", () => {
    let state = run(createState(), { type: "workspace/create", id: "two" }, { type: "rule/add", rule: rule("r", { mode: "floating", workspace: "two" }) });
    state = run(state, { type: "window/create", id: "a", app: "t", mode: "tiled", workspace: "main" });
    assert.equal(state.windows.a.mode, "tiled");
    assert.deepEqual(lease(state, "mode"), { overridden: true });
    assert.deepEqual(lease(state, "workspace"), { overridden: true });
    state = run(state, { type: "window/create", id: "c", app: "t" });
    assert.equal(state.windows.c.mode, "floating");
    assert.equal(state.windows.c.workspace, "two");
  });

  test("priority and ties: the higher priority wins a field, a tie goes to the later rule; toggling the winner falls back", () => {
    let state = base({ type: "rules/set", rules: [rule("lo", { layer: "top" }), rule("hi", { layer: "background" }, { priority: 2 }), rule("tie", { layer: "system" }, { priority: 2 })] });
    assert.equal(state.windows.a.layer, "system");
    assert.equal(lease(state, "layer").rule, "tie");
    state = run(state, { type: "rule/disable", id: "tie" });
    assert.equal(state.windows.a.layer, "background");
    assert.equal(lease(state, "layer").rule, "hi");
    assert.equal(lease(state, "layer").base, "normal");
    state = run(state, { type: "rule/disable", id: "hi" });
    assert.equal(state.windows.a.layer, "top");
    state = run(state, { type: "rule/disable", id: "lo" });
    assert.equal(state.windows.a.layer, "normal");
    assert.equal(state.windows.a.policy, undefined);
  });

  test("the match ending: a window that stops matching gives its structural fields back, one that starts takes them", () => {
    let state = run(base(), { type: "rule/add", rule: rule("m", { mode: "floating", layer: "top", workspace: "two" }) });
    const w = state.windows.a;
    assert.deepEqual([w.mode, w.layer, w.workspace], ["floating", "top", "two"]);
    state = run(state, { type: "window/set-title", id: "a", title: "x" }); // still matches (app)
    state = run(state, { type: "rules/set", rules: [rule("m", { mode: "floating", layer: "top", workspace: "two" }, { match: { title: "Terminal" } })] });
    assert.deepEqual([state.windows.a.mode, state.windows.a.layer, state.windows.a.workspace], ["tiled", "normal", "main"]);
    state = run(state, { type: "window/set-title", id: "a", title: "Terminal" });
    assert.deepEqual([state.windows.a.mode, state.windows.a.layer, state.windows.a.workspace], ["floating", "top", "two"]);
  });

  test("giving back a base that no longer exists lets the lease go without a partial apply", () => {
    let state = base();
    const home = state.windows.a.workspace;
    state = run(state, { type: "workspace/create", id: "away" }, { type: "rule/add", rule: rule("ws", { workspace: "away" }) });
    // Remove the base workspace (b moves away with it), then end the match.
    state = run(state, { type: "workspace/activate", id: "two" }, { type: "workspace/remove", id: home });
    const out = update(state, { type: "rule/remove", id: "ws" });
    assert.equal(out.ok, true);
    assert.equal(out.state.windows.a.workspace, "away");
    assert.equal(out.state.windows.a.policy, undefined);
    assert.ok(out.events.some((e) => e.type === "window/policy-changed" && e.change === "released"));
  });

  test("a rule edit changes the value in place (updated), through the handler", () => {
    let state = run(base(), { type: "rule/add", rule: rule("r", { layer: "top" }) });
    state = run(state, { type: "rule/replace", id: "r", rule: rule("r", { layer: "background" }) });
    assert.equal(state.windows.a.layer, "background");
    assert.deepEqual(lease(state, "layer"), { rule: "r", base: "normal", applied: "background" });
  });

  test("undo, replay and bulk replacement", () => {
    const commands = [
      { type: "workspace/create", id: "two" },
      { type: "window/create", id: "a", app: "t" },
      { type: "window/create", id: "b", app: "t" },
      { type: "rules/set", rules: [rule("r", { mode: "floating", layer: "top", workspace: "two", status: "maximized", placement: { width: 480 } })] },
      { type: "window/set-mode", id: "b", mode: "tiled" },
      { type: "window/create", id: "c", app: "t" },
    ];
    const end = replay(createState(), commands);
    assert.deepEqual(end, replay(createState(), commands), "deterministic");
    assert.equal(end.windows.c.layer, "top");
    assert.deepEqual(lease(end, "mode", "b"), { overridden: true });
    assert.equal(end.windows.a.status, "maximized");
    const replaced = run(end, { type: "rules/set", rules: [] });
    assert.deepEqual([replaced.windows.a.mode, replaced.windows.a.layer, replaced.windows.a.workspace, replaced.windows.a.status], ["tiled", "normal", "main", "normal"]);
    assert.equal(replaced.windows.a.policy, undefined);
    assert.equal(replaced.windows.b.mode, "tiled");
    const kept = run(end, { type: "rules/set", rules: [rule("r", { mode: "floating", layer: "top", workspace: "two", status: "maximized", placement: { width: 480 } })] });
    assert.deepEqual(kept.windows.a, end.windows.a, "same id, same set: untouched");
    const wm = createWindowManager({ state: createState(), history: true });
    for (const c of commands.slice(0, 4)) wm.dispatch(c);
    const applied = wm.getState();
    wm.dispatch(commands[5]);
    assert.equal(wm.getState().windows.c.layer, "top");
    wm.undo();
    assert.deepEqual(wm.getState(), applied);
    wm.undo();
    assert.equal(wm.getState().windows.a.layer, "normal");
    assert.equal(wm.getState().windows.a.policy, undefined);
    wm.redo();
    assert.equal(wm.getState().windows.a.layer, "top");
  });

  test("a manager over a state with structural policies settles them at once", () => {
    const given = run(base(), { type: "rule/add", rule: rule("r", { layer: "top" }) });
    const stripped = { ...given, windows: { ...given.windows, a: { ...given.windows.a, layer: "normal", policy: undefined } } };
    delete stripped.windows.a.policy;
    const wm = createWindowManager({ state: { ...stripped, stack: { ...stripped.stack, normal: stripped.stack.normal, top: stripped.stack.top.filter((id) => id !== "a") } } });
    assert.equal(wm.getState().windows.a.layer, "top");
    assert.deepEqual(rulesFor(wm.getState(), "a").governed.layer.state, "applied");
  });

  test("a continuous rule with no continuous work does not touch other windows (same references)", () => {
    const state = base({ type: "rule/add", rule: rule("r", { layer: "top" }) });
    const next = run(state, { type: "window/focus", id: "b" });
    assert.equal(next.windows.a, state.windows.a);
  });

  test("invalid structural values are rejected as invalid rules", () => {
    for (const set of [{ placement: { x: "left" } }, { placement: { width: -1 } }, { placement: { depth: 1 } }, { anchor: { to: {} } }]) {
      assert.equal(reason(createState(), { type: "rule/add", rule: rule("r", set) }), "invalid-rule", JSON.stringify(set));
    }
  });
});
