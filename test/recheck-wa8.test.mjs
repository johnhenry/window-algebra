// Second review round for the extension-data slot and the joint proposal (#41, PR #42): the reviewer's v2 probes as tests.
//   R-limit  a size limit may not clamp a requirement's repair away; R-cancel  cancel/restore go back to the recorded start (the
//   caller's rects are ignored), and without a record the caller's rects are judged like any other edit; R-scope  checkAll runs
//   only when a floating window's rect changed, and `ctx.changed` says which; plus the `applies`-on-create nit.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createWindowManager, createGeometryPipeline, update, createState, replay } from "../src/index.mjs";

const I = (kind, phase, edge) => ({ kind, phase, source: "mouse", ...(edge ? { edge } : {}) });
const NOOP = { name: "noop", prefer: () => null };
const pick = (p) => ({ x: p.x, y: p.y, width: p.width, height: p.height });
const mk = (opts = {}) => {
  const wm = createWindowManager({ history: true, policies: [NOOP], ...opts });
  wm.dispatch({ type: "window/create", id: "a", mode: "floating", placement: { x: 100, y: 100, width: 300, height: 200 } });
  return wm;
};
const centred = (wm) => wm.dispatch({ type: "window/create", id: "c", mode: "floating", placement: { x: "center", y: "center", width: 300, height: 200 } });
const num = (s) => Object.fromEntries(["x", "y", "width", "height"].filter((f) => Number.isFinite(s[f])).map((f) => [f, s[f]]));

describe("R-limit: a window's size limit cannot clamp a requirement's repair away", () => {
  test("root: a constrain requirement wanting width 200 against maxWidth 150 is incompatible-requirements", () => {
    const minA = { name: "minA", kind: "requirement", constrain: (rect, ctx) => (ctx.id === "a" && rect.width < 200 ? { width: 200 } : null) };
    const wm = createWindowManager({ policies: [minA] });
    wm.dispatch({ type: "window/create", id: "a", mode: "floating", placement: { x: 0, y: 0, width: 300, height: 100 }, constraints: { maxWidth: 150 } });
    const out = wm.resize("a", { width: 120 });
    assert.equal(out.ok, false);
    assert.equal(out.reason, "incompatible-requirements");
    assert.equal(out.category, "conflict");
    assert.equal(wm.state.windows.a.placement.width, 300);
  });

  test("companion: the same, naming the companion", () => {
    const wf = { name: "wf", prefer: () => null, companions: (rect, ctx) => (ctx.id === "a" ? { b: { width: rect.width } } : null) };
    const minB = { name: "minB", kind: "requirement", constrain: (rect, ctx) => (ctx.id === "b" && rect.width < 200 ? { width: 200 } : null) };
    const wm = createWindowManager({ policies: [wf, minB] });
    for (const [id, x] of [["a", 0], ["b", 300]]) wm.dispatch({ type: "window/create", id, mode: "floating", placement: { x, y: 0, width: 100, height: 100 } });
    wm.dispatch({ type: "window/set-constraints", id: "b", constraints: { maxWidth: 150 } });
    const out = wm.resize("a", { width: 120 });
    assert.equal(out.ok, false);
    assert.equal(out.reason, "incompatible-requirements");
    assert.equal(out.detail.companion, "b");
    assert.equal(wm.state.windows.b.placement.width, 100);
  });

  test("a requirement the limit does not disturb still repairs, and check-only requirements stay rejected", () => {
    const minA = { name: "minA", kind: "requirement", constrain: (rect) => (rect.width < 200 ? { width: 200 } : null) };
    const wm = createWindowManager({ policies: [minA] });
    wm.dispatch({ type: "window/create", id: "a", mode: "floating", placement: { x: 0, y: 0, width: 300, height: 100 }, constraints: { maxWidth: 250 } });
    assert.equal(wm.resize("a", { width: 120 }).ok, true);
    assert.equal(wm.state.windows.a.placement.width, 200);
    const chk = { name: "wide", kind: "requirement", check: (rect) => rect.width >= 200 || { ok: false, reason: "narrow" } };
    const wm2 = createWindowManager({ policies: [chk] });
    wm2.dispatch({ type: "window/create", id: "a", mode: "floating", placement: { x: 0, y: 0, width: 300, height: 100 }, constraints: { maxWidth: 150 } });
    const out = wm2.resize("a", { width: 250 });
    assert.deepEqual([out.ok, out.reason], [false, "policy-violation"]);
  });
});

describe("R-cancel: go back to the recorded start", () => {
  const wall = { name: "wall", kind: "requirement", check: (rect) => !(rect.x > 400) || { ok: false, reason: "wall" } };

  test("a centred window's west resize, cancelled with the adapter's numbers, ends at 'center' (policies installed)", () => {
    const wm = mk();
    centred(wm);
    const start = { ...wm.state.windows.c.placement };
    wm.dispatch({ type: "window/resize", id: "c", x: 50, width: 400, gesture: "g1", intent: I("resize", "start", "w") });
    const cur = wm.state.windows.c.placement;
    const out = wm.dispatch({ type: "window/resize", id: "c", ...num(cur), ...num(start), gesture: "g1", intent: I("resize", "cancel", "w") });
    assert.equal(out.ok, true, JSON.stringify(out.detail));
    assert.deepEqual(pick(wm.state.windows.c.placement), { x: "center", y: "center", width: 300, height: 200 });
  });

  test("a pinch cancel on a centred window, with measured fallbacks, ends at the start", () => {
    const wm = mk();
    centred(wm);
    wm.dispatch({ type: "window/resize", id: "c", x: 240, y: 190, width: 320, height: 220, gesture: "p1", intent: I("resize", "start", "pinch") });
    const out = wm.dispatch({ type: "window/resize", id: "c", x: 250, y: 200, width: 300, height: 200, gesture: "p1", intent: I("resize", "cancel", "pinch") });
    assert.equal(out.ok, true, JSON.stringify(out.detail));
    assert.deepEqual(pick(wm.state.windows.c.placement), { x: "center", y: "center", width: 300, height: 200 });
  });

  test("the caller's numbers are ignored, never refused: the manager substitutes the recorded start", () => {
    const wm = mk({ policies: [wall] });
    wm.dispatch({ type: "window/move", id: "a", x: 300, gesture: "g", intent: I("move", "start") });
    const out = wm.dispatch({ type: "window/move", id: "a", x: 9999, gesture: "g", intent: I("move", "cancel") });
    assert.equal(out.ok, true);
    assert.equal(wm.state.windows.a.placement.x, 100);
    const logged = wm.log.at(-1);
    assert.equal(logged.x, 100);
    assert.equal(JSON.stringify(replay(wm.origin, wm.log, wm.extensions)), JSON.stringify(wm.getState()));
  });

  test("a restore entry is substituted too, and the log replays", () => {
    const follow = { name: "f", prefer: () => null, companions: (rect, ctx) => (ctx.id === "a" ? { b: { x: rect.x + 500 } } : null) };
    const wm = mk({ policies: [follow] });
    wm.dispatch({ type: "window/create", id: "b", mode: "floating", placement: { x: 600, y: 0, width: 100, height: 100 } });
    wm.dispatch({ type: "window/move", id: "a", x: 150, gesture: "g", intent: I("move", "start") });
    const out = wm.dispatch({ type: "window/move", id: "a", x: 0, restore: { b: { x: -5 } }, gesture: "g", intent: I("move", "cancel") });
    assert.equal(out.ok, true);
    assert.deepEqual([wm.state.windows.a.placement.x, wm.state.windows.b.placement.x], [100, 600]);
    assert.equal(JSON.stringify(replay(wm.origin, wm.log, wm.extensions)), JSON.stringify(wm.getState()));
  });

  test("load mid-gesture, then Escape: no record, the caller's rects are accepted when the requirements hold", () => {
    const wm = mk({ policies: [wall] });
    wm.dispatch({ type: "window/move", id: "a", x: 150, gesture: "g", intent: I("move", "start") });
    wm.load(JSON.parse(JSON.stringify(wm.getState())));
    wm.dispatch({ type: "window/move", id: "a", x: 200, gesture: "g", intent: I("move", "update") });
    const out = wm.dispatch({ type: "window/move", id: "a", x: 100, y: 100, gesture: "g", intent: I("move", "cancel") });
    assert.equal(out.ok, true, JSON.stringify(out.detail));
    assert.equal(wm.state.windows.a.placement.x, 100);
  });

  test("a refused commit after a mid-gesture load is put back", () => {
    const wm = mk({ policies: [wall] });
    wm.dispatch({ type: "window/move", id: "a", x: 300, gesture: "g", intent: I("move", "start") });
    wm.load(JSON.parse(JSON.stringify(wm.getState())));
    wm.dispatch({ type: "window/move", id: "a", x: 380, gesture: "g", intent: I("move", "update") });
    assert.equal(wm.dispatch({ type: "window/move", id: "a", x: 500, gesture: "g", intent: I("move", "commit") }).ok, false);
    const back = wm.dispatch({ type: "window/move", id: "a", x: 100, y: 100, gesture: "g", intent: I("move", "cancel") });
    assert.equal(back.ok, true, JSON.stringify(back.detail));
    assert.equal(wm.state.windows.a.placement.x, 100);
  });

  test("without a record a restore cannot bypass requirements (the normal policy reason)", () => {
    const wm = mk({ policies: [wall] });
    const out = wm.dispatch({ type: "window/move", id: "a", x: 9999, gesture: "never", intent: I("move", "cancel") });
    assert.equal(out.ok, false);
    assert.equal(out.reason, "policy-violation");
    assert.equal(wm.state.windows.a.placement.x, 100);
    const rest = wm.dispatch({ type: "window/move", id: "a", x: 100, restore: { b: { x: 9999 } }, gesture: "never", intent: I("move", "restore") });
    assert.equal(rest.ok, true);
    wm.dispatch({ type: "window/create", id: "b", mode: "floating", placement: { x: 0, y: 0, width: 50, height: 50 } });
    const bad = wm.dispatch({ type: "window/move", id: "a", x: 100, restore: { b: { x: 9999 } }, gesture: "never", intent: I("move", "restore") });
    assert.deepEqual([bad.ok, bad.reason], [false, "policy-violation"]);
    assert.equal(wm.state.windows.b.placement.x, 0);
  });

  test("a no-op put-back with no record is accepted even when nothing changes", () => {
    const wm = mk({ policies: [wall] });
    const out = wm.dispatch({ type: "window/move", id: "a", x: 100, y: 100, gesture: "none", intent: I("move", "cancel") });
    assert.equal(out.ok, true);
  });

  test("replay of a 0.2.0 log with a bare cancel ends at the start, with the pipeline installed", () => {
    const wm = mk({ policies: [wall] });
    const old = [
      { type: "window/move", id: "a", x: 300, y: 100, gesture: "g", intent: I("move", "update") },
      { type: "window/move", id: "a", x: 100, y: 100, gesture: "g2", intent: I("move", "cancel") },
    ];
    const state = replay(wm.origin, [...wm.log, ...old], wm.extensions);
    assert.equal(state.windows.a.placement.x, 100);
  });

  test("a bare pipeline's cancel runs the requirements on the caller's rects", () => {
    const state = update(createState({ layout: { type: "floating" } }), { type: "window/create", id: "a", mode: "floating", placement: { x: 100, y: 100, width: 300, height: 200 } }).state;
    const { extensions } = createGeometryPipeline([wall]);
    assert.equal(update(state, { type: "window/move", id: "a", x: 450, intent: I("move", "cancel") }, extensions).ok, false);
    assert.equal(update(state, { type: "window/move", id: "a", x: 120, intent: I("move", "cancel") }, extensions).ok, true);
  });

  test("simulate(fn) records no start into the live map", () => {
    const wm = mk({ policies: [wall] });
    wm.simulate((staged) => {
      staged.dispatch({ type: "window/move", id: "a", x: 300, gesture: "s", intent: I("move", "start") });
    });
    // Not recorded: the caller's number is judged (and refused), not replaced by a start.
    const out = wm.dispatch({ type: "window/move", id: "a", x: 450, gesture: "s", intent: I("move", "cancel") });
    assert.deepEqual([out.ok, out.reason], [false, "policy-violation"]);
  });

  test("a transaction that ran the gesture hands its record to the live map", () => {
    const wm = mk({ policies: [wall] });
    wm.transaction((tx) => {
      tx.dispatch({ type: "window/move", id: "a", x: 300, gesture: "t", intent: I("move", "start") });
    });
    const out = wm.dispatch({ type: "window/move", id: "a", x: 450, gesture: "t", intent: I("move", "cancel") });
    assert.equal(out.ok, true);
    assert.equal(wm.state.windows.a.placement.x, 100);
  });

  test("edit sessions cancel to the start, a centred west-resize included, and the log replays", () => {
    const wm = mk();
    centred(wm);
    const s = wm.beginEdit("c", { kind: "resize", edge: "w" });
    s.update({ dx: -40 });
    assert.equal(s.cancel().ok, true);
    assert.deepEqual(pick(wm.state.windows.c.placement), { x: "center", y: "center", width: 300, height: 200 });
    assert.equal(JSON.stringify(replay(wm.origin, wm.log, wm.extensions)), JSON.stringify(wm.getState()));
  });
});

describe("R-scope: checkAll runs only when a floating window's rect changed", () => {
  const NS = "@x/links";
  const links = (ctx) => ctx.state.extensions?.[NS]?.value?.links ?? [];
  let calls = [];
  const integrity = {
    name: "link-integrity",
    kind: "requirement",
    checkAll: (ctx) => {
      calls.push([ctx.command.type, ctx.kind, [...ctx.changed]]);
      for (const [p, q, dx] of links(ctx)) {
        const P = ctx.proposal[p] ?? ctx.state.windows[p]?.placement;
        const Q = ctx.proposal[q] ?? ctx.state.windows[q]?.placement;
        if (P && Q && Q.x - P.x !== dx) return { ok: false, reason: "link-broken" };
      }
      return true;
    },
  };
  const linked = () => {
    const wm = createWindowManager({ history: true, policies: [integrity] });
    for (const [id, x] of [["a", 0], ["b", 500]]) wm.dispatch({ type: "window/create", id, mode: "floating", placement: { x, y: 0, width: 100, height: 100 } });
    wm.setExtensionData(NS, { links: [["a", "b", 300]] });
    wm.dispatch({ type: "workspace/create", id: "two" });
    calls = [];
    return wm;
  };

  test("minimize, restore, maximize, unmaximize, move-to-workspace and toggle-floating change no rect: accepted, checkAll not run", () => {
    const wm = linked();
    const res = {};
    for (const [name, cmd] of [
      ["minimize", { type: "window/minimize", id: "a" }],
      ["restore", { type: "window/restore", id: "a" }],
      ["maximize", { type: "window/maximize", id: "b" }],
      ["unmaximize", { type: "window/restore", id: "b" }],
      ["move-to-workspace", { type: "window/move-to-workspace", id: "a", workspace: "two" }],
      ["activate", { type: "workspace/activate", id: "two" }],
    ]) res[name] = wm.dispatch(cmd).ok;
    assert.deepEqual(Object.values(res), [true, true, true, true, true, true], JSON.stringify(res));
    assert.deepEqual(calls, []);
  });

  test("a move changes a rect: checkAll runs and ctx.changed names the windows whose rect changed", () => {
    const wm = linked();
    const out = wm.move("b", { x: 400 });
    assert.equal(out.ok, false);
    assert.equal(out.reason, "policy-violation");
    const wm2 = createWindowManager({ policies: [integrity] });
    for (const [id, x] of [["a", 0], ["b", 300]]) wm2.dispatch({ type: "window/create", id, mode: "floating", placement: { x, y: 0, width: 100, height: 100 } });
    wm2.setExtensionData(NS, { links: [["a", "b", 300]] });
    calls = [];
    wm2.move("a", { x: 10 });
    assert.deepEqual(calls.at(-1)[2], ["a"]);
  });

  test("create runs it (the rect is new) and ctx.changed holds the created window", () => {
    const wm = linked();
    wm.move("b", { x: 300 });
    calls = [];
    assert.equal(wm.dispatch({ type: "window/create", id: "c", mode: "floating", placement: { x: 0, y: 0, width: 10, height: 10 } }).ok, true);
    assert.deepEqual(calls, [["window/create", "other", ["c"]]]);
  });
});

describe("applies on create sees the window", () => {
  test("kind 'other': ctx.window is the created window, so a 0.2.0-style applies does not throw", () => {
    const only = { name: "only-floating", kind: "requirement", applies: (ctx) => ctx.window.mode === "floating", check: () => true, checkAll: () => true };
    const wm = createWindowManager({ policies: [only] });
    const out = wm.dispatch({ type: "window/create", id: "z", mode: "floating", placement: { x: 1, y: 1, width: 10, height: 10 } });
    assert.equal(out.ok, true, JSON.stringify(out.detail));
  });
});
