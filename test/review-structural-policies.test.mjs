import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createState, update, createWindowManager } from "../src/index.mjs";

// Regression tests for the review of the structural-policies change (probes P1..P14 of the review).
const run = (state, ...commands) =>
  commands.reduce((s, c) => {
    const out = update(s, c);
    assert.equal(out.ok, true, `${c.type}: ${out.reason}`);
    return out.state;
  }, state);
const R = (id, set, extra = {}) => ({ id, lifetime: "continuous", match: { app: "t" }, set, ...extra });
const changes = (out) => out.events.filter((e) => e.type === "window/policy-changed").map((e) => `${e.id}.${e.field}:${e.change}${e.reason ? `(${e.reason})` : ""}`);
const lease = (state, field, id = "a") => state.windows[id].policy?.[field];

describe("review: continuous policies run the handler chain the command would (B1)", () => {
  test("a host extension that overrides window/set-layer is respected (P11)", () => {
    const ext = { "window/set-layer": (state) => ({ state, events: [{ type: "ext/denied" }], effects: [] }) };
    let s = createState();
    for (const c of [{ type: "window/create", id: "a", app: "t" }, { type: "rule/add", rule: R("l", { layer: "top" }) }]) s = update(s, c, ext).state;
    assert.equal(s.windows.a.layer, "normal");
    assert.equal(s.windows.a.policy.layer.applied, "normal", "the lease holds what was stored, not what was asked");
    assert.equal(s.windows.a.policy.layer.requested, "top");
  });

  test("a throwing extension is a skipped policy, never a thrown error", () => {
    const ext = { "window/set-layer": () => { throw new Error("boom"); } };
    let s = update(createState(), { type: "window/create", id: "a", app: "t" }, ext).state;
    const out = update(s, { type: "rule/add", rule: R("l", { layer: "top" }) }, ext);
    assert.equal(out.ok, true);
    assert.equal(out.state.windows.a.layer, "normal");
    assert.deepEqual(changes(out), ["a.layer:skipped(handler-threw)"]);
  });

  test("a placement policy goes through the geometry pipeline exactly like a user move (probe p2)", () => {
    const STAGE = { width: 600, height: 400 };
    const policies = [{
      name: "stage-bounds",
      kind: "requirement",
      constrain: (r) => ({ x: Math.min(Math.max(r.x, 0), STAGE.width - r.width), y: Math.min(Math.max(r.y, 0), STAGE.height - r.height) }),
      check: (r) => r.x >= 0 && r.x + r.width <= STAGE.width,
    }];
    const wm = createWindowManager({ policies, state: createState({ layout: { type: "floating" } }) });
    wm.create({ id: "a", app: "t", mode: "floating", placement: { x: 100, y: 100, width: 120, height: 80 } });
    wm.dispatch({ type: "rule/add", rule: R("p", { placement: { x: 5000, width: 900 } }) });
    const p = wm.getState().windows.a.placement;
    const held = p.x >= 0 && p.x + p.width <= STAGE.width;
    const untouched = p.x === 100 && p.width === 120;
    assert.ok(held || untouched, `the requirement holds or the policy is skipped: ${JSON.stringify(p)}`);
    assert.notEqual(p.x, 5000);
  });
});

describe("review: what the handler stored is what the lease holds (S1)", () => {
  test("a clamped placement is `adjusted` once and then quiet: no events, no render on unrelated commands (P1)", () => {
    let s = run(createState(), { type: "window/create", id: "a", app: "t" }, { type: "window/create", id: "b" }, { type: "rule/add", rule: R("c", { constraints: { maxWidth: 200 } }) });
    const out = update(s, { type: "rule/add", rule: R("w", { placement: { width: 900 } }) });
    assert.deepEqual(changes(out), ["a.placement:adjusted"]);
    s = out.state;
    assert.equal(s.windows.a.placement.width, 200);
    assert.equal(lease(s, "placement").applied.width, 200);
    for (const title of ["x", "y", "z"]) {
      const o = update(s, { type: "window/set-title", id: "a", title });
      assert.deepEqual(o.events.map((e) => e.type), ["window/retitled"]);
      assert.deepEqual(o.effects.map((e) => e.type), ["render"]);
      s = o.state;
    }
    assert.equal(s.windows.a.placement.width, 200);
  });

  test("a rule whose value the handler cannot store is not reported as applied", () => {
    const s = run(createState(), { type: "window/create", id: "a", app: "t" }, { type: "rule/add", rule: R("c", { constraints: { maxWidth: 200 } }) });
    const out = update(s, { type: "rule/add", rule: R("w", { placement: { width: 900 } }) });
    assert.ok(!changes(out).includes("a.placement:applied"));
  });
});

describe("review: only a user's own edit is an override (S2)", () => {
  test("a workspace policy survives the workspace being removed and applies again when it reappears (P7)", () => {
    let s = run(createState(), { type: "workspace/create", id: "two" }, { type: "window/create", id: "a", app: "t" }, { type: "rule/add", rule: R("ws", { workspace: "two" }) });
    assert.equal(s.windows.a.workspace, "two");
    const out = update(s, { type: "workspace/remove", id: "two" });
    s = out.state;
    assert.notEqual(s.windows.a.workspace, "two");
    assert.ok(!lease(s, "workspace")?.overridden, "the fallback is the system's doing");
    assert.ok(!changes(out).some((c) => c.includes("overridden")));
    s = run(s, { type: "workspace/create", id: "two" });
    assert.equal(s.windows.a.workspace, "two");
    assert.equal(lease(s, "workspace").applied, "two");
  });

  test("a policy displacing another window's governed field does not make that an override (P2, P13)", () => {
    let s = run(createState(), { type: "window/create", id: "a", app: "t" }, { type: "window/create", id: "b", app: "t" });
    s = run(s, { type: "rule/add", rule: R("fs", { status: "fullscreen" }) });
    const fullscreen = ["a", "b"].filter((id) => s.windows[id].status === "fullscreen");
    assert.equal(fullscreen.length, 1, "one screen, one fullscreen window");
    const displaced = fullscreen[0] === "a" ? "b" : "a";
    assert.ok(!lease(s, "status", displaced)?.overridden);
    // Quiet afterwards: touching the displaced window neither flaps nor reports.
    const o = update(s, { type: "window/set-title", id: displaced, title: "q" });
    assert.deepEqual(changes(o), []);
    assert.equal(o.state.windows[displaced].status, "normal");
    assert.equal(o.state.windows[fullscreen[0]].status, "fullscreen");
  });

  test("a user's command on another window displaces a governed one without overriding it", () => {
    let s = run(createState(), { type: "window/create", id: "a", app: "t" }, { type: "window/create", id: "b" }, { type: "rule/add", rule: R("fs", { status: "fullscreen" }) });
    const o = update(s, { type: "window/fullscreen", id: "b" });
    assert.equal(o.state.windows.a.status, "normal");
    assert.ok(!lease(o.state, "status")?.overridden);
    assert.ok(!changes(o).some((c) => c.includes("overridden")));
  });

  test("a child carried by its parent's layer change is not an override (P8)", () => {
    let s = run(createState(), { type: "window/create", id: "p", app: "p" }, { type: "window/create", id: "k", app: "t", parent: "p" }, { type: "rule/add", rule: R("kl", { layer: "top" }) });
    const o = update(s, { type: "rule/add", rule: { id: "pl", lifetime: "continuous", match: { app: "p" }, set: { layer: "background" } } });
    assert.ok(!o.state.windows.k.policy?.layer?.overridden);
  });

  test("the user's own command on the window still overrides", () => {
    let s = run(createState(), { type: "window/create", id: "a", app: "t" }, { type: "rule/add", rule: R("l", { layer: "top" }) });
    s = run(s, { type: "window/set-layer", id: "a", layer: "background" });
    assert.deepEqual(lease(s, "layer"), { overridden: true });
  });
});

describe("review: a create command's explicit values are the user's, per sub-field (S3)", () => {
  test("no order dependence: the same result with or without a continuous rule present at creation (P12)", () => {
    const create = { type: "window/create", id: "a", app: "t", mode: "tiled" };
    const first = run(createState(), create, { type: "rule/add", rule: R("m", { mode: "floating" }) });
    const second = run(createState(), { type: "rule/add", rule: R("dummy", { draggable: false }, { match: { app: "zz" } }) }, create, { type: "rule/add", rule: R("m", { mode: "floating" }) });
    assert.equal(first.windows.a.mode, "tiled");
    assert.equal(second.windows.a.mode, "tiled");
  });

  test("placement is claimed key by key; undefined claims nothing (P9)", () => {
    let s = run(createState(), { type: "rule/add", rule: R("m", { mode: "floating", placement: { width: 333, x: 7 } }) });
    s = run(s, { type: "window/create", id: "a", app: "t", placement: { x: 5 } }, { type: "window/create", id: "c", app: "t", placement: undefined, mode: undefined });
    assert.equal(s.windows.a.placement.x, 5, "the explicit x is the user's");
    assert.equal(s.windows.a.placement.width, 333, "the rest is still governed");
    assert.equal(s.windows.a.mode, "floating");
    assert.equal(s.windows.c.placement.x, 7);
    assert.equal(s.windows.c.mode, "floating", "an undefined value claims nothing");
  });

  test("draggable and constraints given at creation are claimed too", () => {
    let s = run(createState(), { type: "rule/add", rule: R("d", { draggable: false, constraints: { maxWidth: 100 } }) });
    s = run(s, { type: "window/create", id: "a", app: "t", draggable: true, constraints: { maxWidth: 900 } });
    assert.notEqual(s.windows.a.draggable, false);
    assert.equal(s.windows.a.constraints.maxWidth, 900);
  });
});

describe("review: anchor policies follow their target (S4)", () => {
  test("a target that appears later is anchored to then (P5)", () => {
    let s = run(createState(), { type: "window/create", id: "a", app: "t" }, { type: "rule/add", rule: R("an", { anchor: { to: "later", side: "right" } }) });
    assert.equal(s.windows.a.anchor, null);
    s = run(s, { type: "window/create", id: "later" });
    assert.equal(s.windows.a.anchor?.to, "later");
    assert.equal(lease(s, "anchor").applied.to, "later");
  });

  test("a target that closes gives the field back, and a new window with that id is not silently anchored to (P6)", () => {
    let s = run(createState(), { type: "window/create", id: "b" }, { type: "window/create", id: "a", app: "t" }, { type: "rule/add", rule: R("an", { anchor: { to: "b", side: "right" } }) });
    assert.equal(s.windows.a.anchor?.to, "b");
    const out = update(s, { type: "window/close", id: "b" });
    s = out.state;
    assert.equal(s.windows.a.anchor, null);
    assert.deepEqual(changes(out), ["a.anchor:withdrawn(target-closed)"]);
    s = run(s, { type: "window/create", id: "b" });
    assert.equal(s.windows.a.anchor, null);
    // The owner can hand it back on purpose.
    s = run(s, { type: "window/release-override", id: "a", field: "anchor" });
    assert.equal(s.windows.a.anchor?.to, "b");
  });
});

describe("review: hidden scratchpad windows take no structural policy (S5)", () => {
  for (const set of [{ status: "maximized" }, { status: "fullscreen" }, { mode: "tiled" }, { layer: "top" }, { placement: { width: 300 } }, { workspace: "two" }]) {
    test(`${JSON.stringify(set)} is skipped with reason hidden (P10)`, () => {
      let s = run(createState(), { type: "workspace/create", id: "two" }, { type: "window/create", id: "a", app: "t" }, { type: "window/to-scratchpad", id: "a" });
      const before = s.windows.a;
      const out = update(s, { type: "rule/add", rule: R("h", set) });
      assert.equal(out.ok, true);
      assert.deepEqual(out.state.windows.a, before);
      assert.equal(out.state.windows.a.workspace, null);
      assert.deepEqual(changes(out), [`a.${Object.keys(set)[0]}:skipped(hidden)`]);
    });
  }

  test("a fullscreen status on a hidden window is refused by the handler, so there is never a second fullscreen window", () => {
    let s = run(createState(), { type: "window/create", id: "b" }, { type: "window/fullscreen", id: "b" }, { type: "window/create", id: "a" }, { type: "window/to-scratchpad", id: "a" });
    const out = update(s, { type: "window/fullscreen", id: "a" });
    assert.equal(out.ok, false);
    assert.equal(out.reason, "not-on-workspace");
    assert.equal(out.category, "conflict");
    assert.equal(s.windows.b.status, "fullscreen");
    const p = update(s, { type: "rule/add", rule: R("fs", { status: "fullscreen" }, { match: { app: undefined, id: "a" } }) });
    assert.equal(Object.values(p.state.windows).filter((w) => w.status === "fullscreen").length, 1);
  });

  test("the plain fields still apply to a hidden window", () => {
    let s = run(createState(), { type: "window/create", id: "a", app: "t" }, { type: "window/to-scratchpad", id: "a" });
    s = run(s, { type: "rule/add", rule: R("d", { draggable: false }) });
    assert.equal(s.windows.a.draggable, false);
  });
});

describe("review: settling keeps the handlers' effects (nit)", () => {
  const stateWith = () =>
    run(createState(), { type: "window/create", id: "a", app: "t" }, { type: "window/create", id: "b" }, { type: "rule/add", rule: R("fs", { status: "fullscreen" }) });
  test("a manager created over, or loading, a state whose policy takes the screen hears the focus effect", () => {
    const plain = update(createState(), { type: "window/create", id: "a", app: "t" }).state;
    const withRule = { ...plain, config: { ...plain.config, rules: [{ ...R("fs", { status: "fullscreen" }), enabled: true }] } };
    const heard = [];
    const wm = createWindowManager({ state: withRule, onEffect: (effect) => heard.push(effect.type) });
    assert.equal(wm.getState().windows.a.status, "fullscreen");
    assert.ok(heard.includes("focus"), `effects: ${heard}`);
    heard.length = 0;
    const loaded = createWindowManager({ onEffect: (effect) => heard.push(effect.type) });
    loaded.load(JSON.stringify(stateWith()));
    assert.ok(heard.includes("focus"));
  });
});
