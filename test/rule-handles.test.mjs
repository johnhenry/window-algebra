import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createWindowManager, createState, update, reduce, replay, migrate, listRules, rulesFor, effectiveRules, matchRules, STATE_VERSION } from "../src/index.mjs";

const run = (state, ...commands) => commands.reduce((s, c) => {
  const out = update(s, c);
  assert.equal(out.ok, true, `${c.type}: ${out.reason}`);
  return out.state;
}, state);
const ids = (state) => state.config.rules.map((rule) => rule.id);
const reason = (state, command) => {
  const out = update(state, command);
  assert.equal(out.ok, false, command.type);
  assert.equal(out.outcome, "rejected");
  return [out.reason, out.category];
};

describe("stable rule ids (#27)", () => {
  test("rules/set and createState assign ids; explicit ids are kept", () => {
    let state = run(createState(), { type: "rules/set", rules: [{ set: { layer: "top" } }, { id: "mine", set: { layer: "modal" } }, {}] });
    assert.deepEqual(ids(state), ["rule-1", "mine", "rule-2"]);
    assert.equal(state.ruleSeq, 2);
    state = createState({ config: { rules: [{ id: "x" }, {}] } });
    assert.deepEqual(ids(state), ["x", "rule-1"]);
  });

  test("a generated id is never handed out again, even after the rule is removed", () => {
    let state = run(createState(), { type: "rule/add", rule: {} }, { type: "rule/add", rule: {} });
    assert.deepEqual(ids(state), ["rule-1", "rule-2"]);
    state = run(state, { type: "rule/remove", id: "rule-2" }, { type: "rule/add", rule: {} });
    assert.deepEqual(ids(state), ["rule-1", "rule-3"]);
  });

  test("a generated id skips one a rule already holds explicitly", () => {
    const state = run(createState(), { type: "rule/add", rule: { id: "rule-1" } }, { type: "rule/add", rule: {} });
    assert.deepEqual(ids(state), ["rule-1", "rule-2"]);
  });

  test("repeated ids are a conflict, and nothing changes", () => {
    const state = run(createState(), { type: "rule/add", rule: { id: "a" } });
    assert.deepEqual(reason(state, { type: "rules/set", rules: [{ id: "q" }, { id: "q" }] }), ["duplicate-rule-id", "conflict"]);
    assert.deepEqual(reason(state, { type: "config/set", rules: [{ id: "q" }, { id: "q" }] }), ["duplicate-rule-id", "conflict"]);
    assert.deepEqual(reason(state, { type: "rule/add", rule: { id: "a" } }), ["duplicate-rule-id", "conflict"]);
    assert.deepEqual(ids(state), ["a"]);
    assert.throws(() => createState({ config: { rules: [{ id: "q" }, { id: "q" }] } }), TypeError);
  });

  test("rules are stored canonically: defaults are not stored, views spell them out", () => {
    const state = run(createState(), { type: "rule/add", rule: { enabled: true, priority: 0, lifetime: "creation", set: { layer: "top" } } }, { type: "rule/add", rule: { enabled: false, priority: 3, lifetime: "continuous", set: { draggable: false } } });
    assert.deepEqual(state.config.rules, [
      { id: "rule-1", set: { layer: "top" } },
      { id: "rule-2", set: { draggable: false }, enabled: false, priority: 3, lifetime: "continuous" },
    ]);
    assert.deepEqual(listRules(state).map((v) => [v.id, v.index, v.enabled, v.priority, v.lifetime]), [["rule-1", 0, true, 0, "creation"], ["rule-2", 1, false, 3, "continuous"]]);
  });

  test("malformed rules are refused as invalid", () => {
    const state = createState();
    for (const rule of [null, [], { id: "" }, { id: "__proto__" }, { enabled: "yes" }, { priority: NaN }, { lifetime: "forever" }, { nope: 1 }, { lifetime: "continuous", set: { nope: 1 } }, { lifetime: "continuous", set: { placement: { depth: 1 } } }]) {
      assert.deepEqual(reason(state, { type: "rule/add", rule }), ["invalid-rule", "invalid"], JSON.stringify(rule));
    }
    assert.deepEqual(reason(state, { type: "rule/add", rule: {}, index: 3 }), ["invalid-index", "invalid"]);
    assert.deepEqual(reason(state, { type: "rules/set", rules: [{ lifetime: "forever" }] }), ["invalid-rules", "invalid"]);
  });
});

describe("rule commands (#27)", () => {
  const base = () => run(createState(), { type: "rules/set", rules: [{ id: "a", set: { layer: "top" } }, { id: "b" }, { id: "c" }] });

  test("add at an index; the event says where", () => {
    const out = update(base(), { type: "rule/add", rule: { id: "z" }, index: 1 });
    assert.deepEqual(ids(out.state), ["a", "z", "b", "c"]);
    assert.deepEqual(out.events.map((e) => e.type), ["rule/added", "rules/changed"]);
    assert.deepEqual(out.events[0], { type: "rule/added", id: "z", index: 1 });
  });

  test("replace keeps id, place and enabled-ness; the id cannot change", () => {
    let state = run(base(), { type: "rule/disable", id: "b" });
    state = run(state, { type: "rule/replace", id: "b", rule: { match: { role: "dialog" }, priority: 2 } });
    assert.deepEqual(state.config.rules[1], { id: "b", match: { role: "dialog" }, priority: 2, enabled: false });
    state = run(state, { type: "rule/replace", id: "b", rule: { id: "b", enabled: true } });
    assert.deepEqual(state.config.rules[1], { id: "b" });
    assert.deepEqual(reason(state, { type: "rule/replace", id: "b", rule: { id: "other" } }), ["invalid-rule", "invalid"]);
    assert.deepEqual(reason(state, { type: "rule/replace", id: "nope", rule: {} }), ["unknown-rule", "missing"]);
  });

  test("remove, enable, disable and toggle; no-ops are unchanged, unknown ids are missing", () => {
    let state = run(base(), { type: "rule/remove", id: "b" });
    assert.deepEqual(ids(state), ["a", "c"]);
    assert.deepEqual(reason(state, { type: "rule/remove", id: "b" }), ["unknown-rule", "missing"]);
    state = run(state, { type: "rule/disable", id: "a" });
    assert.equal(state.config.rules[0].enabled, false);
    assert.equal(update(state, { type: "rule/disable", id: "a" }).outcome, "unchanged");
    state = run(state, { type: "rule/enable", id: "a" });
    assert.equal("enabled" in state.config.rules[0], false);
    assert.equal(update(state, { type: "rule/enable", id: "a" }).outcome, "unchanged");
    state = run(state, { type: "rule/toggle", id: "c" });
    assert.equal(state.config.rules[1].enabled, false);
    state = run(state, { type: "rule/toggle", id: "c" });
    assert.equal(update(state, { type: "rule/toggle", id: "c" }).outcome, "applied");
    for (const type of ["rule/enable", "rule/disable", "rule/toggle", "rule/move"]) assert.equal(update(state, { type, id: "nope", index: 0 }).category, "missing", type);
  });

  test("move reorders; same place is unchanged; bad index is invalid", () => {
    let state = run(base(), { type: "rule/move", id: "c", index: 0 });
    assert.deepEqual(ids(state), ["c", "a", "b"]);
    assert.equal(update(state, { type: "rule/move", id: "c", index: 0 }).outcome, "unchanged");
    assert.deepEqual(reason(state, { type: "rule/move", id: "c", index: 3 }), ["invalid-index", "invalid"]);
    assert.deepEqual(reason(state, { type: "rule/move", id: "c", index: 1.5 }), ["invalid-index", "invalid"]);
  });

  test("a rejected command changes nothing; a batch holding one is atomic", () => {
    const state = base();
    const out = update(state, { type: "rule/add", rule: { lifetime: "bad" } });
    assert.equal(out.state, state);
    const wm = createWindowManager({ state, history: true });
    const failed = wm.batch([{ type: "rule/add", rule: { id: "n1" } }, { type: "rule/remove", id: "nope" }]);
    assert.equal(failed.ok, false);
    assert.equal(failed.failed.index, 1);
    assert.deepEqual(wm.rules.map((r) => r.id), ["a", "b", "c"]);
    assert.equal(wm.canUndo, false);
  });
});

describe("priority, ties and creation-time defaults (#27)", () => {
  test("rules apply lowest priority first: the highest wins a field, whatever its place; equal priority keeps list order (later wins)", () => {
    const rules = [
      { id: "late-low", priority: -1, set: { layer: "popover" } },
      { id: "high", priority: 5, set: { layer: "top" } },
      { id: "tie-1", set: { workspace: "main", status: "minimized" } },
      { id: "tie-2", set: { status: "maximized" } },
      { id: "mid", priority: 2, set: { layer: "modal" } },
    ];
    const state = run(createState(), { type: "rules/set", rules }, { type: "window/create", id: "w", focus: false });
    const created = state.windows.w;
    assert.equal(created.layer, "top");
    assert.equal(created.status, "maximized");
    const win = state.windows.w;
    assert.deepEqual(effectiveRules(state, win).map((i) => state.config.rules[i].id), ["late-low", "tie-1", "tie-2", "mid", "high"]);
  });

  test("a disabled rule matches but is not effective, and does not apply at creation", () => {
    let state = run(createState(), { type: "rules/set", rules: [{ id: "x", set: { layer: "top" } }] }, { type: "rule/disable", id: "x" });
    state = run(state, { type: "window/create", id: "a" });
    assert.equal(state.windows.a.layer, "normal");
    assert.deepEqual(matchRules(state, state.windows.a), [0]);
    assert.deepEqual(effectiveRules(state, state.windows.a), []);
    const info = rulesFor(state, "a");
    assert.deepEqual([info.matching.map((r) => r.id), info.effective.map((r) => r.id)], [["x"], []]);
    assert.equal(info.matching[0].enabled, false);
  });

  test("creation-time rules are defaults: they never touch an existing window, and edits stay", () => {
    let state = run(createState(), { type: "window/create", id: "old" });
    state = run(state, { type: "rule/add", rule: { match: { idPrefix: "t-" }, set: { layer: "top", draggable: false } } });
    state = run(state, { type: "window/create", id: "t-1" }, { type: "window/set-layer", id: "t-1", layer: "background" }, { type: "window/set-draggable", id: "t-1", draggable: true });
    assert.equal(state.windows.old.layer, "normal");
    assert.equal(state.windows["t-1"].layer, "background", "the user's later edit is never reset");
    assert.equal(state.windows["t-1"].draggable, undefined);
    const again = run(state, { type: "rule/replace", id: "rule-1", rule: { set: { layer: "system" } } });
    assert.equal(again.windows["t-1"].layer, "background");
    assert.equal(again.windows["t-1"].policy, undefined);
  });

  test("duplicate selectors are two rules: both match, both are effective, priority and order decide, each has its own handle", () => {
    const wm = createWindowManager({ history: true });
    const a = wm.addRule({ match: { idPrefix: "t-" }, set: { layer: "top" } }).handle;
    const b = wm.addRule({ match: { idPrefix: "t-" }, set: { layer: "modal" } }).handle;
    assert.notEqual(a, b);
    wm.create({ id: "t-1" });
    assert.equal(wm.getState().windows["t-1"].layer, "modal", "equal priority: the later rule wins");
    assert.deepEqual(wm.rulesFor("t-1").effective.map((r) => r.id), [a.id, b.id]);
    a.replace({ match: { idPrefix: "t-" }, set: { layer: "top" }, priority: 1 });
    wm.create({ id: "t-2" });
    assert.equal(wm.getState().windows["t-2"].layer, "top", "the higher priority wins whatever its place");
    b.disable();
    assert.deepEqual(wm.rulesFor("t-2").matching.map((r) => r.id), [a.id, b.id]);
    assert.deepEqual(wm.rulesFor("t-2").effective.map((r) => r.id), [a.id]);
  });

  test("explicit create fields still beat every rule; created event lists the rule ids", () => {
    const state = run(createState(), { type: "rules/set", rules: [{ id: "r", set: { layer: "top" } }] });
    const out = update(state, { type: "window/create", id: "a", layer: "system" });
    assert.equal(out.state.windows.a.layer, "system");
    assert.deepEqual(out.events[0].ruleIds, ["r"]);
    assert.deepEqual(out.events[0].rules, [0]);
  });
});

describe("continuous policies (#27)", () => {
  const policy = (extra = {}) => ({ id: "pin", lifetime: "continuous", match: { app: "term" }, set: { draggable: false }, ...extra });
  const withWindows = (...rules) => run(createState(), { type: "window/create", id: "t", app: "term" }, { type: "window/create", id: "e", app: "editor" }, { type: "rules/set", rules });

  test("a continuous rule applies to existing windows that match, and only those", () => {
    const state = withWindows(policy());
    assert.equal(state.windows.t.draggable, false);
    assert.equal(state.windows.e.draggable, undefined);
    assert.deepEqual(state.windows.t.policy.draggable.rule, "pin");
    assert.deepEqual(rulesFor(state, "t").governed, { draggable: { state: "applied", rule: "pin", value: false } });
  });

  test("it also applies to a window created later", () => {
    const state = run(withWindows(policy()), { type: "window/create", id: "t2", app: "term" });
    assert.equal(state.windows.t2.draggable, false);
  });

  test("disabling or removing the rule gives the field back; enabling applies it again", () => {
    let state = withWindows(policy());
    state = run(state, { type: "rule/disable", id: "pin" });
    assert.equal(state.windows.t.draggable, undefined);
    assert.equal(state.windows.t.policy, undefined);
    state = run(state, { type: "rule/enable", id: "pin" });
    assert.equal(state.windows.t.draggable, false);
    state = run(state, { type: "rule/remove", id: "pin" });
    assert.equal(state.windows.t.draggable, undefined);
  });

  test("the match ending (the window stops matching) gives the field back; starting to match takes it", () => {
    let state = run(createState(), { type: "rule/add", rule: policy({ match: { title: "Terminal" }, set: { constraints: { minWidth: 300 } } }) }, { type: "window/create", id: "w", title: "Notes" }, { type: "window/set-mode", id: "w", mode: "floating" }, { type: "window/resize", id: "w", width: 100 });
    assert.equal(state.windows.w.constraints.minWidth, undefined);
    assert.equal(state.windows.w.placement.width, 100);
    state = run(state, { type: "window/set-title", id: "w", title: "Terminal" });
    assert.equal(state.windows.w.constraints.minWidth, 300);
    assert.equal(state.windows.w.placement.width, 300, "applying constraints clamps the size, as at creation");
    state = run(state, { type: "window/set-title", id: "w", title: "Notes" });
    assert.equal(state.windows.w.constraints.minWidth, undefined);
    assert.equal(state.windows.w.policy, undefined);
  });

  test("a manual edit overrides: the rule leaves the field alone, even after the rule is edited or re-prioritised", () => {
    let state = withWindows(policy());
    state = run(state, { type: "window/set-draggable", id: "t", draggable: true });
    assert.equal(state.windows.t.draggable, undefined);
    assert.deepEqual(state.windows.t.policy.draggable, { overridden: true });
    assert.deepEqual(rulesFor(state, "t").governed.draggable, { state: "overridden" });
    const events = update(run(state, { type: "rule/replace", id: "pin", rule: policy({ priority: 9 }) }), { type: "window/focus", id: "t" }).state;
    assert.equal(events.windows.t.draggable, undefined, "never silently re-applied");
    state = run(state, { type: "rule/toggle", id: "pin" });
    assert.equal(state.windows.t.draggable, undefined);
    assert.deepEqual(state.windows.t.policy, { draggable: { overridden: true } }, "the match ended: the override marker stays, as long as the window does");
    state = run(state, { type: "rule/toggle", id: "pin" });
    assert.equal(state.windows.t.draggable, undefined, "a new match does not take the user's edit back");
    state = run(state, { type: "window/release-override", id: "t", field: "draggable" });
    assert.equal(state.windows.t.draggable, false, "only an explicit release hands the field back to the rules");
  });

  test("when the match ends the user's own value is never reset", () => {
    let state = withWindows(policy({ set: { constraints: { minWidth: 300, minHeight: 100 } } }));
    state = run(state, { type: "window/set-constraints", id: "t", constraints: { minWidth: 250 } });
    assert.deepEqual(state.windows.t.constraints, { minWidth: 250, minHeight: 100 });
    state = run(state, { type: "rule/remove", id: "pin" });
    assert.deepEqual(state.windows.t.constraints, { minWidth: 250, minHeight: 100 });
    assert.deepEqual(state.windows.t.policy, { constraints: { overridden: true } });
  });

  test("a field the create command set itself is the user's, not the rule's", () => {
    const state = run(withWindows(policy()), { type: "window/create", id: "own", app: "term", draggable: true });
    assert.equal(state.windows.own.draggable, undefined);
    assert.deepEqual(state.windows.own.policy.draggable, { overridden: true });
    const gone = run(state, { type: "rule/remove", id: "pin" });
    assert.deepEqual(gone.windows.own.policy, { draggable: { overridden: true } }, "the creator's claim lasts as long as the window");
  });

  test("priority and list order decide between continuous rules; constraints merge", () => {
    let state = withWindows(
      { id: "lo", lifetime: "continuous", match: { app: "term" }, set: { constraints: { minWidth: 100, maxWidth: 900 } } },
      { id: "hi", lifetime: "continuous", priority: 1, match: { app: "term" }, set: { constraints: { minWidth: 400 } } },
      { id: "tie", lifetime: "continuous", match: { app: "term" }, set: { draggable: true } },
      { id: "tie2", lifetime: "continuous", match: { app: "term" }, set: { draggable: false } },
    );
    assert.deepEqual(state.windows.t.constraints, { minWidth: 400, maxWidth: 900 });
    assert.equal(state.windows.t.draggable, false, "later of two equals wins");
    assert.equal(state.windows.t.policy.draggable.rule, "tie2");
    state = run(state, { type: "rule/move", id: "tie2", index: 0 });
    assert.equal(state.windows.t.draggable, undefined, "reordered: the other one is now later");
    assert.equal(state.windows.t.policy.draggable.rule, "tie");
    state = run(state, { type: "rule/remove", id: "hi" });
    assert.deepEqual(state.windows.t.constraints, { minWidth: 100, maxWidth: 900 });
  });

  test("only the governed fields can be continuous", () => {
    assert.deepEqual(reason(createState(), { type: "rule/add", rule: { lifetime: "continuous", set: { data: 1 } } }), ["invalid-rule", "invalid"]);
    assert.deepEqual(reason(createState(), { type: "rule/add", rule: { lifetime: "continuous", set: { mode: "floating", sticky: true } } }), ["invalid-rule", "invalid"]);
  });

  test("bulk replacement: ids you give keep their policies; the rest are withdrawn (and handles go stale)", () => {
    let state = withWindows(policy(), policy({ id: "other", match: { app: "term" }, set: { constraints: { minWidth: 280 } } }));
    assert.equal(state.windows.t.draggable, false);
    state = run(state, { type: "rules/set", rules: [policy()] });
    assert.equal(state.windows.t.draggable, false, "same id: still in force");
    assert.equal(state.windows.t.constraints.minWidth, undefined, "the other one is gone and gave its field back");
    state = run(state, { type: "rules/set", rules: [{ ...policy(), id: undefined }] });
    assert.deepEqual(ids(state), ["rule-1"]);
    assert.equal(state.windows.t.draggable, false, "a new id, the same policy: taken over");
    assert.equal(state.windows.t.policy.draggable.rule, "rule-1");
  });

  test("it is plain data: JSON round trip, replay and undo all agree", () => {
    const log = [
      { type: "window/create", id: "t", app: "term" },
      { type: "rule/add", rule: policy() },
      { type: "window/set-draggable", id: "t", draggable: true },
      { type: "window/create", id: "t2", app: "term" },
      { type: "rule/disable", id: "pin" },
      { type: "rule/enable", id: "pin" },
    ];
    const state = replay(createState(), log);
    assert.deepEqual(JSON.parse(JSON.stringify(state)), JSON.parse(JSON.stringify(replay(createState(), log))));
    assert.deepEqual(replay(JSON.parse(JSON.stringify(createState())), log), state);
    const wm = createWindowManager({ history: true });
    for (const command of log) wm.dispatch(command);
    assert.deepEqual(wm.getState(), state);
    assert.deepEqual(replay(wm.origin, wm.log), wm.getState());
    wm.undo();
    assert.equal(wm.getState().windows.t2.draggable, undefined, "undoing the enable puts the disabled rule, and its withdrawn policy, back");
    wm.undo();
    assert.equal(wm.getState().windows.t2.draggable, false, "undoing the disable puts the policy back");
  });

  test("undo of a rule edit undoes its effect on windows", () => {
    const wm = createWindowManager({ history: true });
    wm.create({ id: "t", app: "term" });
    wm.addRule(policy());
    assert.equal(wm.getState().windows.t.draggable, false);
    wm.removeRule("pin");
    assert.equal(wm.getState().windows.t.draggable, undefined);
    wm.undo();
    assert.equal(wm.getState().windows.t.draggable, false);
    wm.undo();
    assert.equal(wm.getState().windows.t.draggable, undefined);
    assert.equal(wm.rules.length, 0);
    wm.redo();
    assert.equal(wm.getState().windows.t.draggable, false);
  });

  test("policy changes are events, and applying the same thing twice is a no-op", () => {
    const state = withWindows(policy());
    const out = update(state, { type: "rule/disable", id: "pin" });
    const note = out.events.find((e) => e.type === "window/policy-changed");
    assert.deepEqual(note, { type: "window/policy-changed", id: "t", field: "draggable", change: "withdrawn", rule: "pin" });
    assert.equal(update(state, { type: "rule/enable", id: "pin" }).outcome, "unchanged");
  });

  test("with no continuous rule nothing is reconciled: a plain command returns the very same record", () => {
    const state = run(createState(), { type: "rule/add", rule: { set: { layer: "top" } } }, { type: "window/create", id: "a" });
    const out = update(state, { type: "window/set-title", id: "a", title: "x" });
    assert.equal(out.events.some((e) => e.type === "window/policy-changed"), false);
    assert.equal(out.state.windows.a.policy, undefined);
  });
});

describe("state version 3 (#27)", () => {
  test("a version 2 state is migrated (STATE_VERSION is 4 now): rules get ids and ruleSeq starts after them", () => {
    assert.equal(STATE_VERSION, 4);
    const old = { ...createState(), version: 2, config: { ...createState().config, rules: [{ match: { role: "dialog" } }, { id: "keep", set: { layer: "top" } }, { set: { layer: "modal" } }] } };
    delete old.ruleSeq;
    const out = migrate(old);
    assert.equal(out.ok, true);
    assert.equal(out.state.version, 4);
    assert.deepEqual(out.state.config.rules.map((r) => r.id), ["rule-1", "keep", "rule-2"]);
    assert.equal(out.state.ruleSeq, 2);
    const next = reduce(out.state, { type: "rule/add", rule: {} });
    assert.equal(next.config.rules.at(-1).id, "rule-3");
    assert.deepEqual(migrate({ ...createState(), version: 0 }).state.ruleSeq, 0);
  });

  test("replay from an old origin lands on the same state a fresh one would", () => {
    const old = { ...createState(), version: 2 };
    delete old.ruleSeq;
    const log = [{ type: "rule/add", rule: {} }];
    assert.deepEqual(replay(old, log), replay(createState(), log));
  });
});

describe("rule handles on the manager (#27)", () => {
  test("wm.rule(id) is the same frozen object every time; wm.rules lists views", () => {
    const wm = createWindowManager();
    const out = wm.addRule({ id: "one", set: { layer: "top" } });
    assert.equal(out.ok, true);
    assert.equal(out.id, "one");
    assert.equal(out.handle, wm.rule("one"));
    assert.ok(Object.isFrozen(out.handle));
    assert.equal(String(out.handle), "one");
    assert.equal(JSON.stringify({ r: out.handle }), '{"r":"one"}');
    assert.deepEqual(wm.rules.map((r) => [r.id, r.index, r.enabled]), [["one", 0, true]]);
    assert.equal(out.handle.exists, true);
    assert.equal(out.handle.rule.set.layer, "top");
    assert.throws(() => wm.rule(""), TypeError);
    assert.throws(() => wm.rule(5), TypeError);
  });

  test("handle operations return the standard result, and manager methods take ids or handles", () => {
    const wm = createWindowManager({ history: true });
    const { handle } = wm.addRule({ set: { layer: "top" } });
    const second = wm.addRule({}).handle;
    for (const out of [handle.disable(), handle.enable(), handle.toggle(), handle.toggle(), handle.replace({ priority: 1 }), second.move(0), wm.moveRule(handle, 0), wm.disableRule(handle.id), wm.enableRule(handle)]) {
      assert.equal(typeof out.ok, "boolean");
      assert.ok(["applied", "unchanged", "adjusted"].includes(out.outcome), out.outcome);
    }
    assert.equal(handle.rule.priority, 1);
    assert.equal(handle.rule.index, 0);
    assert.equal(handle.remove().ok, true);
    assert.equal(handle.exists, false);
    assert.equal(handle.rule, undefined);
    const stale = handle.disable();
    assert.deepEqual([stale.ok, stale.outcome, stale.reason, stale.category], [false, "rejected", "unknown-rule", "missing"]);
    wm.addRule({ id: handle.id });
    assert.equal(handle.exists, true, "the handle is an identity: it names the id again");
  });

  test("a handle from another manager is a foreign-reference rejection", () => {
    const one = createWindowManager();
    const two = createWindowManager();
    const { handle } = one.addRule({});
    two.addRule({ id: handle.id });
    const out = two.removeRule(handle);
    assert.deepEqual([out.ok, out.reason], [false, "foreign-reference"]);
    assert.equal(two.rules.length, 1);
    assert.throws(() => two.rule(handle), TypeError);
    assert.equal(one.removeRule(handle).ok, true);
  });

  test("a window reference is not a rule handle", () => {
    const wm = createWindowManager();
    wm.create({ id: "a" });
    const out = wm.removeRule(wm.ref("a"));
    assert.deepEqual([out.ok, out.reason], [false, "invalid-id"]);
  });

  test("rulesFor(target) takes an id or ref; unknown windows are a missing rejection", () => {
    const wm = createWindowManager();
    wm.create({ id: "a", app: "x" });
    wm.addRule({ id: "m", match: { app: "x" } });
    wm.addRule({ id: "n", match: { app: "y" } });
    wm.addRule({ id: "off", enabled: false, match: { app: "x" } });
    const info = wm.rulesFor(wm.ref("a"));
    assert.equal(info.ok, true);
    assert.deepEqual(info.matching.map((r) => r.id), ["m", "off"]);
    assert.deepEqual(info.effective.map((r) => r.id), ["m"]);
    assert.deepEqual(wm.rulesFor("ghost"), { ok: false, outcome: "rejected", reason: "unknown-window", category: "missing" });
    assert.equal(wm.rulesFor(createWindowManager().ref("a")).reason, "foreign-reference");
  });

  test("rule methods work on a staged manager; handles dispatch on the real one only", () => {
    const wm = createWindowManager({ history: true });
    const out = wm.transaction((s) => {
      s.addRule({ id: "g1", match: { app: "t" }, lifetime: "continuous", set: { draggable: false } });
      s.addRule({ id: "g2", set: { layer: "top" } });
      assert.deepEqual(s.rules.map((r) => r.id), ["g1", "g2"]);
      assert.equal(s.rulesFor("nope").ok, false);
    }, { name: "Add policies" });
    assert.equal(out.ok, true);
    assert.deepEqual(wm.rules.map((r) => r.id), ["g1", "g2"]);
    assert.equal(wm.undoLabel, "Add policies");
    assert.equal(wm.rule("g1").exists, true);
  });

  test("recipe: apply and remove a group of policies atomically", () => {
    const wm = createWindowManager({ history: true });
    wm.create({ id: "t", app: "term" });
    wm.create({ id: "e", app: "editor" });
    const group = "focus-mode";
    const policies = [
      { id: `${group}:pin-terms`, lifetime: "continuous", match: { app: "term" }, set: { draggable: false } },
      { id: `${group}:min-editor`, lifetime: "continuous", match: { app: "editor" }, set: { constraints: { minWidth: 320 } } },
    ];
    const events = [];
    wm.subscribe(() => events.push(1));
    const on = wm.transaction((s) => policies.forEach((rule) => s.addRule(rule)), { name: "Enter focus mode" });
    assert.equal(on.ok, true);
    assert.equal(events.length, 1, "one notification for the whole group");
    assert.equal(wm.getState().windows.t.draggable, false);
    assert.equal(wm.getState().windows.e.constraints.minWidth, 320);
    const off = wm.transaction((s) => {
      for (const rule of s.rules) if (rule.id.startsWith(`${group}:`)) s.removeRule(rule.id);
    }, { name: "Leave focus mode" });
    assert.equal(off.ok, true);
    assert.deepEqual(wm.rules, []);
    assert.equal(wm.getState().windows.t.draggable, undefined);
    assert.equal(wm.getState().windows.e.constraints.minWidth, undefined);
    const clash = wm.batch([...policies.map((rule) => ({ type: "rule/add", rule })), { type: "rule/add", rule: policies[0] }]);
    assert.equal(clash.reason, "duplicate-rule-id");
    assert.deepEqual(wm.rules, [], "all or nothing");
  });
});
