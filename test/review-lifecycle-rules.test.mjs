/**
 * Regression tests for the review of the lifecycle / observation / rules change (#26, #29, #27): user edits that
 * stay won, rule ids that are never reused, restored state that is consistent at once, categories, withdrawn
 * constraints, schedulers that belong to someone else, and the smaller observation and stage details.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createWindowManager, createState, update, replay } from "../src/index.mjs";
import { createFrameScheduler } from "../src/browser/index.mjs";
import { attachStage } from "../src/bindings/element.mjs";
import { immediateScheduler } from "../src/browser/scheduler.mjs";
import { createFakeDocument } from "./helpers/fake-dom.mjs";

const pick = ({ ok, outcome, reason, category }) => ({ ok, outcome, reason, category });
const draggable = (wm, id = "w") => wm.getState().windows[id].draggable;
const continuous = (set, match = { app: "x" }) => ({ match, set, lifetime: "continuous" });

describe("a user's edit always wins (review 1)", () => {
  test("toggling the rule off and on never resets a user's value", () => {
    const wm = createWindowManager();
    const r = wm.addRule(continuous({ draggable: false }));
    wm.create({ id: "w", app: "x" });
    assert.equal(draggable(wm), false);
    wm.setDraggable("w", true);
    assert.deepEqual(wm.getState().windows.w.policy, { draggable: { overridden: true } });
    wm.toggleRule(r.handle);
    wm.toggleRule(r.handle);
    assert.notEqual(draggable(wm), false, "the user's draggable stays");
    r.handle.remove();
    wm.addRule(continuous({ draggable: false }));
    assert.notEqual(draggable(wm), false, "even a new rule does not take it back");
  });

  test("the window stops matching and matches again: the edit survives", () => {
    const wm = createWindowManager();
    wm.addRule(continuous({ draggable: false }, { title: "T" }));
    wm.create({ id: "w", title: "T" });
    wm.setDraggable("w", true);
    wm.dispatch({ type: "window/set-title", id: "w", title: "U" });
    wm.dispatch({ type: "window/set-title", id: "w", title: "T" });
    assert.notEqual(draggable(wm), false);
  });

  test("an untouched field still goes back and comes again (nothing overridden)", () => {
    const wm = createWindowManager();
    const r = wm.addRule(continuous({ draggable: false }));
    wm.create({ id: "w", app: "x" });
    r.handle.disable();
    assert.notEqual(draggable(wm), false);
    r.handle.enable();
    assert.equal(draggable(wm), false);
  });

  test("setRules with the same rules (no ids) keeps the user's edit", () => {
    const wm = createWindowManager();
    const rules = [continuous({ draggable: false })];
    wm.setRules(rules);
    wm.create({ id: "w", app: "x" });
    wm.setDraggable("w", true);
    wm.setRules(rules);
    assert.notEqual(draggable(wm), false);
  });

  test("wm.clearOverride(id, field) hands the field back to the rules, and it is a command", () => {
    const wm = createWindowManager({ history: true });
    wm.addRule(continuous({ draggable: false }));
    wm.create({ id: "w", app: "x" });
    wm.setDraggable("w", true);
    const out = wm.clearOverride("w", "draggable");
    assert.equal(out.ok, true);
    assert.equal(draggable(wm), false, "the rule takes the field again");
    assert.deepEqual(out.events.map((e) => e.type), ["window/override-released", "window/policy-changed"]);
    assert.equal(wm.getState().windows.w.policy.draggable.applied, false);
    assert.equal(wm.log.at(-1).type, "window/release-override");
    assert.deepEqual(replay(wm.origin, wm.log), wm.getState());
    wm.undo();
    assert.notEqual(draggable(wm), false, "one undo step");
  });

  test("release-override: unchanged when nothing is overridden, and the rejections", () => {
    const wm = createWindowManager();
    wm.addRule(continuous({ draggable: false }));
    wm.create({ id: "w", app: "x" });
    assert.equal(wm.clearOverride("w", "draggable").outcome, "unchanged");
    assert.deepEqual(pick(wm.clearOverride("ghost", "draggable")), { ok: false, outcome: "rejected", reason: "unknown-window", category: "missing" });
    assert.deepEqual(pick(wm.clearOverride("w", "sticky")), { ok: false, outcome: "rejected", reason: "invalid-field", category: "invalid" });
    assert.equal(wm.clearOverride(wm.ref("w"), "draggable").ok, true, "a window reference works too");
  });

  test("an explicit create-time value is the creator's whether the rule came before or after (no order dependence)", () => {
    const wm = createWindowManager();
    wm.create({ id: "w", app: "x", draggable: false });
    wm.addRule(continuous({ draggable: true }));
    assert.equal(draggable(wm), false, "the explicit value was the creator's, so a rule added later leaves it");
    const wm2 = createWindowManager();
    wm2.addRule(continuous({ draggable: false }));
    wm2.create({ id: "w", app: "x", draggable: true });
    assert.notEqual(draggable(wm2), false, "a rule present at creation never beats the explicit value");
  });
});

describe("rule ids are never reused (review 2)", () => {
  test("addRule, undo, addRule: a different id, and the old handle stays stale", () => {
    const wm = createWindowManager({ history: true });
    const a = wm.addRule({ match: { app: "a" } });
    wm.undo();
    assert.equal(a.handle.exists, false);
    const b = wm.addRule({ match: { app: "b" } });
    assert.notEqual(a.id, b.id);
    assert.equal(a.handle.exists, false);
    const stale = a.handle.remove();
    assert.deepEqual(pick(stale), { ok: false, outcome: "rejected", reason: "unknown-rule", category: "missing" });
    assert.equal(wm.rules.length, 1, "B is still there");
    assert.equal(b.handle.exists, true);
  });

  test("the chosen id is in the dispatched command, so the log replays deterministically", () => {
    const wm = createWindowManager({ history: true });
    const a = wm.addRule({});
    wm.undo();
    const b = wm.addRule({});
    const logged = wm.log.at(-1);
    assert.equal(logged.type, "rule/add");
    assert.ok(Number.isInteger(logged.ruleSeq) && logged.ruleSeq >= 1, "the high-water mark travels with the command");
    assert.deepEqual(replay(wm.origin, wm.log), wm.getState());
    assert.notEqual(a.id, b.id);
  });

  test("reset, restoreState and load do not bring a generated id back", () => {
    const wm = createWindowManager();
    const snap = wm.snapshot();
    const a = wm.addRule({});
    wm.reset();
    assert.notEqual(wm.addRule({}).id, a.id);
    const b = wm.addRule({});
    wm.restoreState(snap);
    const c = wm.addRule({});
    assert.ok(![a.id, b.id].includes(c.id), c.id);
    wm.load(JSON.stringify(snap));
    const d = wm.addRule({});
    assert.ok(![a.id, b.id, c.id].includes(d.id));
  });

  test("a removed user-chosen rule-<n> is not handed out by the generator", () => {
    const wm = createWindowManager();
    const a = wm.addRule({ id: "rule-1" });
    a.handle.remove();
    const b = wm.addRule({});
    assert.equal(b.id, "rule-2");
    assert.equal(a.handle.exists, false);
    // the pure core agrees
    let s = update(createState(), { type: "rule/add", rule: { id: "rule-5" } }).state;
    s = update(s, { type: "rule/remove", id: "rule-5" }).state;
    assert.equal(update(s, { type: "rule/add", rule: {} }).state.config.rules[0].id, "rule-6");
  });

  test("bulk and config rules draw from the same mark, in a transaction too", () => {
    const wm = createWindowManager({ history: true });
    const a = wm.addRule({});
    wm.undo();
    wm.setRules([{}]);
    assert.notEqual(wm.rules[0].id, a.id);
    wm.undo();
    wm.dispatch({ type: "config/set", rules: [{}] });
    assert.notEqual(wm.rules[0].id, a.id);
    wm.undo();
    const ids = [];
    wm.transaction((s) => {
      ids.push(s.addRule({}).id, s.addRule({}).id);
    });
    assert.equal(new Set([a.id, ...ids]).size, 3);
    assert.deepEqual(replay(wm.origin, wm.log), wm.getState());
  });

  test("simulate does not spend ids", () => {
    const wm = createWindowManager();
    wm.simulate({ type: "rule/add", rule: {} });
    assert.equal(wm.addRule({}).id, "rule-1");
  });
});

describe("restored state is consistent at once (review 3)", () => {
  const withRule = () => {
    const wm = createWindowManager();
    wm.create({ id: "w", app: "x" });
    const snap = wm.snapshot();
    snap.config.rules = [{ id: "r", match: { app: "x" }, set: { draggable: false }, lifetime: "continuous" }];
    return { wm, snap };
  };

  test("restoreState and load apply continuous rules immediately", () => {
    const { wm, snap } = withRule();
    const out = wm.restoreState(snap);
    assert.equal(out.ok, true);
    assert.equal(draggable(wm), false);
    assert.equal(out.state, wm.getState());
    assert.ok(out.events.some((e) => e.type === "window/policy-changed" && e.change === "applied"));
    wm.reset();
    wm.load(JSON.stringify(snap));
    assert.equal(draggable(wm), false);
    assert.deepEqual(replay(wm.origin, wm.log), wm.getState());
  });

  test("createWindowManager({ state }) settles the state it is given, and origin is that state", () => {
    const { snap } = withRule();
    const wm = createWindowManager({ state: snap });
    assert.equal(draggable(wm), false);
    assert.equal(wm.origin, wm.getState());
  });
});

describe("categories (review 4)", () => {
  test("a foreign reference in rulesFor is `missing`, as everywhere else", () => {
    const wm = createWindowManager();
    const foreign = createWindowManager().ref("a");
    assert.equal(wm.rulesFor(foreign).category, "missing");
    wm.transaction((s) => {
      assert.equal(s.rulesFor(foreign).category, "missing");
    });
  });
});

describe("constraints given back (review 5)", () => {
  const floating = (width, height = 600) => ({ id: "w", app: "x", mode: "floating", placement: { x: 0, y: 0, width, height } });

  test("remove after a clamp restores the pre-clamp size when the user has not resized", () => {
    const wm = createWindowManager();
    wm.create(floating(800));
    const before = JSON.stringify(wm.getState().windows.w);
    const r = wm.addRule(continuous({ constraints: { maxWidth: 300 } }));
    assert.equal(wm.getState().windows.w.placement.width, 300);
    r.handle.remove();
    assert.equal(JSON.stringify(wm.getState().windows.w), before);
  });

  test("disable/enable cycles and a rule change recompute from the original size", () => {
    const wm = createWindowManager();
    wm.create(floating(800));
    const r = wm.addRule(continuous({ constraints: { maxWidth: 300 } }));
    r.handle.replace(continuous({ constraints: { maxWidth: 500 } }));
    assert.equal(wm.getState().windows.w.placement.width, 500, "the larger limit grows it back toward the original");
    r.handle.disable();
    assert.equal(wm.getState().windows.w.placement.width, 800);
    r.handle.enable();
    assert.equal(wm.getState().windows.w.placement.width, 500);
  });

  test("a size the user changed is left alone", () => {
    const wm = createWindowManager();
    wm.create(floating(800));
    const r = wm.addRule(continuous({ constraints: { maxWidth: 300 } }));
    wm.resize("w", { width: 250 });
    r.handle.remove();
    assert.equal(wm.getState().windows.w.placement.width, 250);
    assert.deepEqual(wm.getState().windows.w.constraints, {});
  });

  test("a rule that did not clamp anything leaves no size record", () => {
    const wm = createWindowManager();
    wm.create(floating(200));
    wm.addRule(continuous({ constraints: { maxWidth: 300 } }));
    assert.equal(wm.getState().windows.w.policy.constraints.size, undefined);
  });
});

describe("a scheduler that belongs to someone else (review 6 and nits)", () => {
  test("createFrameScheduler: a custom requestFrame without cancelFrame never calls a foreign cancel", () => {
    const realCancel = globalThis.clearTimeout;
    const foreign = [];
    globalThis.clearTimeout = (...args) => (foreign.push(args), realCancel(...args));
    try {
      const timers = [];
      const ran = [];
      const schedule = createFrameScheduler((fn) => { const t = setTimeout(fn, 5); timers.push(t); return t; });
      schedule(() => ran.push(1));
      schedule.cancel();
      assert.deepEqual(foreign, [], "no clearTimeout, no cancelAnimationFrame on a handle it did not make");
      return new Promise((resolve) => setTimeout(() => {
        assert.deepEqual(ran, [], "cancel marks the task cancelled, so nothing runs");
        schedule(() => ran.push(2));
        setTimeout(() => {
          assert.deepEqual(ran, [2], "and the scheduler still works afterwards");
          resolve();
        }, 20);
      }, 20));
    } finally {
      globalThis.clearTimeout = realCancel;
    }
  });

  test("a task returns a token; cancelling it drops only that task", () => {
    const frames = [];
    const schedule = createFrameScheduler((fn) => frames.push(fn), () => {});
    const ran = [];
    const first = schedule(() => ran.push("first"));
    assert.equal(typeof first.cancel, "function");
    const second = schedule(() => ran.push("second"));
    first.cancel();
    frames.forEach((f) => f());
    assert.deepEqual(ran, ["second"], "the replaced task's token cancels nothing");
    second.cancel();
  });

  test("dispose cancels only the manager's own queued tasks, not a shared scheduler's", () => {
    const frames = [];
    const sched = createFrameScheduler((f) => (frames.push(f), frames.length), () => {});
    let other = 0;
    sched(() => other++);
    const wm = createWindowManager({ schedule: sched });
    wm.dispose();
    frames.forEach((f) => f());
    assert.equal(other, 1, "someone else's task still ran");
    // the manager's own queued render does not run after dispose
    const frames2 = [];
    const own = createFrameScheduler((f) => frames2.push(f), () => {});
    const commits = [];
    const wm2 = createWindowManager({ schedule: own, renderer: { commit: () => commits.push(1) } });
    wm2.create({ id: "a" });
    wm2.dispose();
    frames2.forEach((f) => f());
    assert.deepEqual(commits, []);
  });

  test("a plain scheduler function still works and its queued tasks are no-ops after dispose", () => {
    const tasks = [];
    const commits = [];
    const wm = createWindowManager({ renderer: { commit: () => commits.push(1) }, schedule: (task) => tasks.push(task) });
    wm.create({ id: "a" });
    wm.dispose();
    tasks.forEach((t) => t());
    assert.deepEqual(commits, []);
  });
});

describe("observation details (nits)", () => {
  test("a coalesced observation asks for one task per pending delivery", () => {
    const wm = createWindowManager();
    let scheduled = 0;
    const queue = [];
    const got = [];
    wm.observeSelector((s) => Object.keys(s.windows).length, (v) => got.push(v), { schedule: (f) => { scheduled += 1; queue.push(f); } });
    wm.create({ id: "a" });
    wm.create({ id: "b" });
    wm.create({ id: "c" });
    assert.equal(scheduled, 1);
    queue.forEach((f) => f());
    assert.deepEqual(got, [3]);
    wm.create({ id: "d" });
    assert.equal(scheduled, 2, "a new delivery after the last one asks again");
    const observed = wm.observe(() => {}, { schedule: (f) => { scheduled += 1; queue.push(f); } });
    scheduled = 0;
    wm.create({ id: "e" });
    wm.create({ id: "f" });
    assert.equal(scheduled, 1, "the selector observation is still pending (no new task); the new one asked once");
    observed.cancel();
    wm.create({ id: "g" });
    assert.equal(scheduled, 2, "after a cancel the next notification asks again");
  });

  test("observeWindow says `reused` when an id is closed and made again in one transaction", () => {
    const wm = createWindowManager();
    wm.create({ id: "w", title: "one" });
    const seen = [];
    wm.observeWindow("w", (e) => seen.push({ kind: e.kind, reused: e.reused, title: e.window?.title, was: e.previous?.title }));
    wm.transaction((s) => {
      s.close("w");
      s.create({ id: "w", title: "two" });
    });
    assert.deepEqual(seen, [{ kind: "changed", reused: true, title: "two", was: "one" }]);
    wm.dispatch({ type: "window/set-title", id: "w", title: "three" });
    assert.equal(seen.at(-1).reused, undefined, "an ordinary change is not a reuse");
  });

  test("a reused id with an identical record is still delivered", () => {
    const wm = createWindowManager();
    wm.create({ id: "w", focus: false });
    wm.create({ id: "v", focus: false });
    const seen = [];
    wm.observeWindow("w", (e) => seen.push(e.reused));
    wm.transaction((s) => {
      s.close("w");
      s.create({ id: "w", focus: false });
    });
    assert.notDeepEqual(Object.keys(wm.getState().windows), ["w", "v"], "the window order moved, so the transaction was real");
    assert.deepEqual(seen, [true]);
  });
});

describe("rule handles inside a transaction (nit)", () => {
  test("a handle operation inside the callback routes to the staged manager", () => {
    const wm = createWindowManager({ history: true });
    const { handle } = wm.addRule({ set: { layer: "top" } });
    const out = wm.transaction((s) => {
      handle.disable();
      assert.equal(handle.rule.enabled, false, "reads see the staged state");
      assert.equal(wm.getState === undefined, false);
    });
    assert.equal(out.ok, true);
    assert.equal(handle.rule.enabled, false);
    wm.undo();
    assert.equal(handle.rule.enabled, true, "one undo step undoes it");
  });

  test("a failed transaction leaves a handle operation unapplied", () => {
    const wm = createWindowManager();
    const { handle } = wm.addRule({});
    const out = wm.transaction((s) => {
      handle.disable();
      s.focus("ghost");
    });
    assert.equal(out.ok, false);
    assert.equal(handle.rule.enabled, true);
  });

  test("outside a callback a handle still throws nothing and acts on the manager", () => {
    const wm = createWindowManager();
    const { handle } = wm.addRule({});
    assert.equal(handle.toggle().ok, true);
    assert.equal(handle.rule.enabled, false);
  });
});

describe("createState validates and canonicalizes config.rules (nit)", () => {
  test("unknown keys, malformed rules and continuous fields that cannot be governed throw", () => {
    assert.throws(() => createState({ config: { rules: [{ bogus: 1 }] } }), TypeError);
    assert.throws(() => createState({ config: { rules: [{ lifetime: "continuous", set: { mode: "floating", sticky: true } }] } }), TypeError);
    assert.throws(() => createState({ config: { rules: [{ set: { layer: "nope" } }] } }), TypeError);
    assert.throws(() => createState({ config: { rules: "x" } }), TypeError);
  });

  test("stored rules are in canonical form, like the commands store them", () => {
    const state = createState({ config: { rules: [{ enabled: true, priority: 0, lifetime: "creation", set: { layer: "top" } }, { id: "k", enabled: false }] } });
    assert.deepEqual(state.config.rules, [{ id: "rule-1", set: { layer: "top" } }, { id: "k", enabled: false }]);
    assert.equal(state.ruleSeq, 1);
  });
});

describe("config/set with rules (nit)", () => {
  test("emits rules/changed with the stored list, after config/changed", () => {
    const out = update(createState(), { type: "config/set", rules: [{ set: { layer: "top" } }] });
    assert.deepEqual(out.events.map((e) => e.type), ["config/changed", "rules/changed"]);
    assert.deepEqual(out.events[1].rules, out.state.config.rules);
    assert.equal(out.events[1].rules[0].id, "rule-1");
    assert.equal(update(createState(), { type: "config/set", gap: 4 }).events.some((e) => e.type === "rules/changed"), false);
  });
});

describe("stage releases in reverse creation order (nit)", () => {
  test("the bindings are released last in, first out", () => {
    const doc = createFakeDocument();
    const host = doc.createElement("div");
    doc.body.append(host);
    const wm = createWindowManager();
    const order = [];
    const subscribe = wm.subscribe;
    let first = true;
    wm.subscribe = (listener) => {
      const off = subscribe(listener);
      if (!first) return off;
      first = false;
      return () => (order.push("subscription"), off());
    };
    const stage = attachStage(host, { wm, schedule: immediateScheduler, palette: true, surfaceFor: () => undefined });
    for (const name of ["renderer", "palette"]) {
      const handle = stage[name];
      const dispose = handle.dispose.bind(handle);
      handle.dispose = () => (order.push(name), dispose());
    }
    stage.dispose();
    // created: renderer, subscription, ..., palette; released the other way round
    assert.deepEqual(order, ["palette", "subscription", "renderer"]);
  });
});
