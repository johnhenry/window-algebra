// Review fixes for edit sessions, inspect/explain and companion chains (#30/#28/#37; the reviewer's probes, as tests).
// Each describe names the finding it pins.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createWindowManager, createState, update, replay, createGeometryPipeline } from "../src/index.mjs";
import * as explain from "../src/explain.mjs";
import { proposeEdit } from "../src/interaction/edit.mjs";
import { createFakeDocument } from "./helpers/fake-dom.mjs";

const floating = (id, x, y, width = 200, height = 100, extra = {}) => ({ type: "window/create", id, mode: "floating", placement: { x, y, width, height }, ...extra });
const setup = ({ windows = [floating("a", 100, 100), floating("b", 400, 100, 100, 100)], state = createState({ layout: { type: "floating" } }), ...options } = {}) =>
  createWindowManager({ state: windows.reduce((s, w) => update(s, w).state, state), history: true, ...options });
const at = (wm, id = "a") => ({ ...wm.state.windows[id].placement });
const box = (x, y, width, height) => ({ x, y, width, height });
const ends = (wm, id = "a") => wm.state.windows[id].placement.x + wm.state.windows[id].placement.width;
/** The x of window `a` at every undo step, from now back to the start. */
const walkBack = (wm, id = "a") => {
  const seen = [at(wm, id).x];
  while (wm.canUndo) {
    wm.undo();
    seen.push(at(wm, id).x);
  }
  return seen;
};
/** The commands of gesture `token` sit side by side in the log (one step, however much happened in between). */
const contiguous = (wm, token) => {
  const mine = wm.log.map((command, index) => (command.gesture === token ? index : -1)).filter((index) => index !== -1);
  return mine.length > 0 && mine.at(-1) - mine[0] + 1 === mine.length;
};
const sameAsLog = (wm) => assert.deepEqual(replay(wm.origin, wm.log, wm.extensions), wm.state, "the log replays to the live state");

describe("B1: a displaced fullscreen lease is retried only on the output that was freed", () => {
  const twoScreens = () => {
    let s = createState({ layout: { type: "floating" } });
    s = update(s, { type: "output/create", id: "right", workspaces: ["r1"] }).state;
    const wm = createWindowManager({ state: s, history: true });
    wm.create({ id: "a", mode: "floating" });
    wm.create({ id: "d", mode: "floating", workspace: "r1" });
    wm.create({ id: "e", mode: "floating", workspace: "r1" });
    wm.create({ id: "x", mode: "floating" });
    wm.addRule({ id: "dfull", match: { id: "d" }, set: { status: "fullscreen" }, lifetime: "continuous" });
    return wm;
  };

  test("a fullscreen window ending on the left output does not give the right output's screen to a displaced lease", () => {
    const wm = twoScreens();
    wm.fullscreen("e");
    assert.deepEqual([wm.state.windows.d.status, wm.state.windows.e.status], ["normal", "fullscreen"]);
    wm.fullscreen("x");
    wm.restore("x");
    assert.deepEqual([wm.state.windows.d.status, wm.state.windows.e.status], ["normal", "fullscreen"], "e still owns the right screen");
    assert.equal(wm.rulesFor("d").governed.status.state, "displaced");
  });

  test("when the right output's own fullscreen window leaves, the lease is taken back", () => {
    const wm = twoScreens();
    wm.fullscreen("e");
    wm.restore("e");
    assert.deepEqual([wm.state.windows.d.status, wm.state.windows.e.status], ["fullscreen", "normal"]);
  });
});

describe("S1/N2: disposing while a session is open ends the manager fully disposed and the session 'disposed'", () => {
  test("dispose inside a transaction callback: no throw from the session, the manager is disposed, the window is back", () => {
    const wm = setup();
    const s = wm.beginEdit("a");
    s.update({ dx: 5, dy: 0 });
    assert.doesNotThrow(() => wm.transaction(() => wm.dispose()));
    assert.equal(wm.closed, true);
    assert.equal(s.status, "disposed");
    assert.deepEqual(at(wm), box(100, 100, 200, 100));
    assert.equal(wm.move("a", { x: 50 }).reason, "disposed", "nothing is half-alive");
    assert.deepEqual(at(wm), box(100, 100, 200, 100));
    assert.doesNotThrow(() => wm.dispose());
    assert.equal(s.status, "disposed");
  });

  test("dispose inside a transaction callback keeps whatever the callback staged out of the disposed manager", () => {
    const wm = setup();
    const out = wm.transaction((staged) => {
      staged.move("b", { x: 1 });
      wm.dispose();
    });
    assert.equal(out.ok, false);
    assert.equal(out.reason, "disposed");
    assert.equal(at(wm, "b").x, 400);
  });

  test("dispose from a subscriber ends the session as 'disposed', not 'cancelled'", () => {
    const wm = setup();
    const s = wm.beginEdit("a");
    s.update({ dx: 5, dy: 0 });
    wm.subscribe((_state, events) => {
      if (events.some((event) => event.type === "window/urgent-changed")) wm.dispose();
    });
    wm.setUrgent("b");
    assert.equal(wm.closed, true);
    assert.equal(s.status, "disposed");
    assert.deepEqual(at(wm), box(100, 100, 200, 100));
  });

  test("a plain dispose still ends an open session 'disposed' and puts the window back", () => {
    const wm = setup();
    const s = wm.beginEdit("a");
    s.update({ dx: 30, dy: 0 });
    wm.dispose();
    assert.equal(s.status, "disposed");
    assert.deepEqual(at(wm), box(100, 100, 200, 100));
  });
});

describe("S2: explainCommand runs the same checks as dispatch, so a disposed manager has nothing available", () => {
  test("available: false with reason 'disposed', and the same as dispatch says", () => {
    const wm = setup({ explain });
    const before = wm.explainCommand({ type: "window/move", id: "b", x: 10 });
    assert.equal(before.available, true);
    wm.dispose();
    const after = wm.explainCommand({ type: "window/move", id: "b", x: 10 });
    assert.deepEqual([after.ok, after.available, after.wouldBe.ok, after.wouldBe.reason, after.wouldBe.category], [true, false, false, "disposed", "conflict"]);
    assert.equal(wm.dispatch({ type: "window/move", id: "b", x: 10 }).reason, after.wouldBe.reason);
    assert.equal(after.because[0].reason, "disposed");
  });
});

describe("S3: cancel restores a companion only where the session left it", () => {
  const link = { name: "link", prefer: () => null, companions: (r, ctx) => (ctx.id === "a" ? { b: { x: r.x + 300 } } : null) };

  test("a companion moved by something else during the session stays there (unrelated change wins) and is reported", () => {
    const wm = setup({ policies: [link] });
    const s = wm.beginEdit("a");
    s.update({ dx: 10, dy: 0 });
    assert.equal(at(wm, "b").x, 410);
    wm.move("b", { x: 5, y: 300 });
    const out = s.cancel();
    assert.equal(out.ok, true);
    assert.deepEqual(at(wm), box(100, 100, 200, 100));
    assert.deepEqual(at(wm, "b"), box(5, 300, 100, 100));
    assert.deepEqual(out.unrestored, ["b"]);
    sameAsLog(wm);
  });

  test("a companion nobody else touched goes back, and nothing is reported", () => {
    const wm = setup({ policies: [link] });
    const s = wm.beginEdit("a");
    s.update({ dx: 10, dy: 0 });
    const out = s.cancel();
    assert.deepEqual(at(wm, "b"), box(400, 100, 100, 100));
    assert.deepEqual(out.unrestored, []);
    assert.equal(wm.log.length, 0);
  });
});

describe("S4: a session is one history step, whatever happened in between", () => {
  test("cancel after an unrelated change keeps that change as its own step and nothing of the session; undo never reaches a drag position", () => {
    const wm = setup();
    const s = wm.beginEdit("a", { label: "Drag" });
    s.update({ dx: 40, dy: 0 });
    wm.move("b", { x: 333 });
    s.update({ dx: 60, dy: 0 });
    assert.equal(s.cancel().ok, true);
    assert.deepEqual([at(wm).x, at(wm, "b").x], [100, 333]);
    assert.equal(wm.log.length, 1);
    assert.equal(wm.undoLabel, "Move window");
    sameAsLog(wm);
    assert.deepEqual(walkBack(wm), [100, 100], "a is only ever where it began");
    assert.equal(at(wm, "b").x, 400);
  });

  test("commit after an unrelated change is one labeled step for the session, and the unrelated one is its own", () => {
    const wm = setup();
    const s = wm.beginEdit("a", { label: "Drag" });
    s.update({ dx: 40, dy: 0 });
    wm.move("b", { x: 333 });
    s.update({ dx: 60, dy: 0 });
    assert.equal(s.commit().ok, true);
    assert.deepEqual([at(wm).x, at(wm, "b").x], [160, 333]);
    assert.equal(wm.undoLabel, "Drag");
    sameAsLog(wm);
    assert.deepEqual(contiguous(wm, s.id), true, "the session's commands sit together in the log");
    wm.undo();
    assert.deepEqual([at(wm).x, at(wm, "b").x], [100, 333], "one undo takes the whole session back");
    wm.undo();
    assert.deepEqual([at(wm).x, at(wm, "b").x], [100, 400]);
    wm.redo();
    wm.redo();
    assert.deepEqual([at(wm).x, at(wm, "b").x], [160, 333]);
  });

  test("several unrelated changes and a transaction in between: still one step for the session, and the log replays", () => {
    const wm = setup({ windows: [floating("a", 100, 100), floating("b", 400, 100, 100, 100), floating("c", 0, 300, 50, 50)] });
    const s = wm.beginEdit("a", { label: "Nudge" });
    s.update({ dx: 10, dy: 0 });
    wm.move("b", { x: 1 });
    s.update({ dx: 20, dy: 0 });
    wm.transaction((staged) => staged.move("c", { x: 77 }), { name: "Shuffle" });
    s.update({ dx: 30, dy: 0 });
    s.commit();
    assert.equal(wm.undoLabel, "Nudge");
    assert.equal(contiguous(wm, s.id), true);
    sameAsLog(wm);
    const labels = [];
    while (wm.canUndo) {
      labels.push(wm.undoLabel);
      wm.undo();
    }
    assert.deepEqual(labels, ["Nudge", "Shuffle", "Move window"]);
  });

  test("when the unrelated change cannot be told apart (a companion it overwrites), the log and history still hold no step that shows a drag position after a cancel", () => {
    const link = { name: "link", prefer: () => null, companions: (r, ctx) => (ctx.id === "a" ? { b: { x: r.x + 300 } } : null) };
    const wm = setup({ policies: [link] });
    const s = wm.beginEdit("a");
    s.update({ dx: 10, dy: 0 });
    wm.move("b", { x: 5, y: 300 });
    s.update({ dx: 20, dy: 0 });
    s.cancel();
    sameAsLog(wm);
    assert.deepEqual(walkBack(wm), [100, 100]);
  });

  test("a session that never moved, or ends where it began, leaves nothing", () => {
    const wm = setup();
    const s = wm.beginEdit("a");
    s.update({ dx: 10, dy: 0 });
    wm.move("b", { x: 1 });
    s.update({ dx: 0, dy: 0 });
    s.cancel();
    assert.equal(wm.log.length, 1);
    assert.equal(walkBack(wm).every((x) => x === 100), true);
  });

  test("with history off the log is still one entry per session and replays", () => {
    const wm = setup({ history: false });
    const s = wm.beginEdit("a");
    s.update({ dx: 10, dy: 0 });
    wm.move("b", { x: 1 });
    s.update({ dx: 20, dy: 0 });
    s.commit();
    assert.equal(contiguous(wm, s.id), true);
    sameAsLog(wm);
  });
});

describe("S5: a foreign geometry command on the session's window supersedes the session", () => {
  const pointer = (wm, x, phase) =>
    wm.dispatch({ type: "window/move", id: "a", x, gesture: "ptr-1", intent: { id: "ptr-1", kind: "move", phase, source: "mouse", origin: { x: 140, y: 100 } } });

  test("a pointer drag of the same window: the session is 'superseded' at once, the drag's result stands and nothing is put back", () => {
    const wm = setup();
    const s = wm.beginEdit("a");
    s.update({ dx: 40, dy: 0 });
    pointer(wm, 300, "start");
    assert.equal(s.status, "superseded");
    pointer(wm, 320, "commit");
    assert.equal(at(wm).x, 320);
    const length = wm.log.length;
    assert.equal(s.update({ dx: 50, dy: 0 }).reason, "edit-closed");
    assert.equal(s.commit().reason, "edit-closed");
    assert.equal(s.cancel().reason, "edit-closed");
    assert.equal(at(wm).x, 320, "the pointer's drag is not lost");
    assert.equal(wm.log.length, length);
    assert.equal(wm.beginEdit("a").ok, true, "the manager takes another session");
  });

  test("a plain command on the window (no gesture token) supersedes too, and so does a transaction", () => {
    for (const foreign of [(wm) => wm.move("a", { x: 7 }), (wm) => wm.resize("a", { width: 150 }), (wm) => wm.transaction((staged) => staged.move("a", { x: 9 }))]) {
      const wm = setup();
      const s = wm.beginEdit("a");
      s.update({ dx: 40, dy: 0 });
      foreign(wm);
      assert.equal(s.status, "superseded");
    }
  });

  test("a command on another window, or one that does not edit geometry, does not", () => {
    const wm = setup();
    const s = wm.beginEdit("a");
    s.update({ dx: 40, dy: 0 });
    wm.move("b", { x: 1 });
    wm.focus("b");
    assert.equal(s.status, "open");
    assert.equal(s.update({ dx: 50, dy: 0 }).ok, true);
    s.cancel();
  });

  test("a rejected or unchanged foreign command does not supersede", () => {
    const wm = setup();
    const s = wm.beginEdit("a");
    s.update({ dx: 40, dy: 0 });
    wm.move("a", { x: 140 });
    assert.equal(s.status, "open");
    s.cancel();
  });
});

describe("S7: the opposite edge stays put when a requirement changes the size", () => {
  const cap = { name: "cap", kind: "requirement", constrain: (r) => ({ width: Math.min(r.width, 250) }) };

  test("a west-edge resize session capped by a requirement keeps the east edge where it was", () => {
    const wm = setup({ policies: [cap] });
    const s = wm.beginEdit("a", { kind: "resize", edge: "w" });
    s.update({ dx: -100, dy: 0 });
    assert.deepEqual(at(wm), box(50, 100, 250, 100));
    assert.equal(ends(wm), 300);
    s.update({ dx: -150, dy: 0 });
    assert.equal(ends(wm), 300, "and it holds on the next update");
    s.cancel();
  });

  test("the same for a north edge and a requirement on the height", () => {
    const tall = { name: "tall", kind: "requirement", constrain: (r) => ({ height: Math.min(r.height, 150) }) };
    const wm = setup({ policies: [tall] });
    const s = wm.beginEdit("a", { kind: "resize", edge: "n" });
    s.update({ dx: 0, dy: -100 });
    assert.deepEqual([at(wm).y, at(wm).height], [50, 150]);
    s.cancel();
  });

  test("a pointer resize (a command with an intent and an edge) is anchored the same way", () => {
    const wm = setup({ policies: [cap] });
    const intent = (phase) => ({ id: "r1", kind: "resize", phase, edge: "w", source: "mouse", origin: { x: 100, y: 150 } });
    wm.dispatch({ type: "window/resize", id: "a", x: 0, y: 100, width: 300, height: 100, gesture: "r1", intent: intent("start") });
    assert.equal(ends(wm), 300);
    wm.dispatch({ type: "window/resize", id: "a", x: -50, y: 100, width: 350, height: 100, gesture: "r1", intent: intent("commit") });
    assert.equal(ends(wm), 300);
  });

  test("a centered resize is not re-anchored, and a requirement that moves the position itself wins", () => {
    const wm = setup({ policies: [cap] });
    const s = wm.beginEdit("a", { kind: "resize", edge: "e", center: true });
    s.update({ dx: 100, dy: 0 });
    assert.equal(at(wm).width, 250);
    assert.equal(at(wm).x + at(wm).width / 2, 200, "the center holds");
    s.cancel();
    const pinned = { name: "pin", kind: "requirement", constrain: (r) => ({ x: 0, width: Math.min(r.width, 250) }) };
    const wm2 = setup({ policies: [pinned] });
    const t = wm2.beginEdit("a", { kind: "resize", edge: "w" });
    t.update({ dx: -100, dy: 0 });
    assert.equal(at(wm2).x, 0);
    t.cancel();
  });
});

describe("N1: only a floating, normal window can be edited", () => {
  test("a maximized or fullscreen window is not-floating, as a tiled one is", () => {
    const wm = setup();
    wm.maximize("a");
    const s = wm.beginEdit("a");
    assert.deepEqual([s.ok, s.reason, s.category], [false, "not-floating", "conflict"]);
    wm.restore("a");
    wm.fullscreen("a");
    assert.equal(wm.beginEdit("a").reason, "not-floating");
    wm.restore("a");
    assert.equal(wm.beginEdit("a").ok, true);
  });

  test("a window that is maximized during a session refuses the next update", () => {
    const wm = setup();
    const s = wm.beginEdit("a");
    s.update({ dx: 5, dy: 0 });
    wm.maximize("a");
    assert.equal(s.update({ dx: 9, dy: 0 }).reason, "not-floating");
  });
});

describe("N3/N4: explain is lazy and uses the manager's handlers", () => {
  test("explain never asks the renderer to measure; inspect does", () => {
    let measures = 0;
    const wm = setup({ explain, renderer: { commit() {}, measure: () => (measures += 1, {}) } });
    wm.explain("a", { topic: "rules" });
    wm.explain("a", { topic: "focus" });
    wm.explain("a", { topic: "geometry" });
    wm.explain("a");
    assert.equal(measures, 0);
    wm.inspect("a");
    assert.equal(measures >= 1, true);
  });

  test("the focus dry run goes through the manager's own window/focus handler", () => {
    const wm = setup({ explain, extensions: { "window/focus": (state, command) => ({ state, events: [{ type: "command/rejected", command: command.type, id: command.id, reason: "not-now" }], effects: [] }) } });
    const out = wm.explain("a", { topic: "focus" });
    assert.equal(out.canFocus, false);
    assert.equal(out.reasons.some((r) => r.reason === "not-now"), true);
  });
});

describe("N5/N6: companion chains report the limit and record the depth in the log", () => {
  const next = { a: "b", b: "c", c: "d" };
  const chain = { name: "chain", prefer: () => null, companions: (r, ctx) => (next[ctx.id] ? { [next[ctx.id]]: { y: r.y } } : null) };
  const four = () => ["a", "b", "c", "d"].map((id, i) => floating(id, i * 100, 0, 100, 100)).reduce((s, w) => update(s, w).state, createState({ layout: { type: "floating" } }));

  test("depthLimitReached is set only when the last allowed hop was reached", () => {
    const at2 = createWindowManager({ state: four(), policies: [chain], companionDepth: 2 }).move("a", { y: 50 });
    assert.equal(at2.policies.depthLimitReached, true);
    const at5 = createWindowManager({ state: four(), policies: [chain], companionDepth: 5 }).move("a", { y: 50 });
    assert.equal(at5.policies.depthLimitReached, undefined);
    const one = createWindowManager({ state: four(), policies: [chain] }).move("a", { y: 50 });
    assert.equal(one.policies.depthLimitReached, undefined, "the default depth keeps its report shape");
  });

  test("the log carries the depth the command ran with, and a replay with another configured depth follows it", () => {
    const wm = createWindowManager({ state: four(), policies: [chain], companionDepth: 3, history: true });
    wm.move("a", { y: 50 });
    assert.equal(wm.log[0].companionDepth, 3);
    const depthOne = createGeometryPipeline([chain], { companionDepth: 1 }).extensions;
    assert.deepEqual(replay(wm.origin, wm.log, depthOne), wm.state, "the logged depth wins over the replayer's");
    assert.deepEqual(["a", "b", "c", "d"].map((id) => wm.state.windows[id].placement.y), [50, 50, 50, 50]);
  });

  test("a manager with no companion policy logs commands exactly as given", () => {
    const wm = createWindowManager({ state: four(), history: true });
    wm.move("a", { y: 50 });
    assert.equal("companionDepth" in wm.log[0], false);
  });
});

describe("N8: edit session tokens count per manager", () => {
  test("a fresh manager starts at edit-1 whatever other managers did", () => {
    const first = setup();
    first.beginEdit("a").cancel();
    first.beginEdit("a").cancel();
    const other = setup();
    assert.equal(other.beginEdit("a").id, "edit-1");
    assert.equal(first.beginEdit("a").id, "edit-3");
  });
});

describe("the explain entry: opt-in, data-only reasons, nested would-be result", () => {
  test("without the module, the explain methods say how to install it", () => {
    const wm = setup();
    for (const call of [() => wm.inspect("a"), () => wm.explain("a"), () => wm.explainCommand({ type: "window/focus", id: "a" })]) {
      assert.throws(call, (error) => error instanceof TypeError && /createWindowManager\(\{ explain \}\)/.test(error.message));
    }
    assert.throws(() => createWindowManager({ explain: {} }), TypeError);
    assert.throws(() => createWindowManager({ explain: true }), TypeError);
  });

  test("the main entry no longer carries it, and clone keeps it", async () => {
    const main = await import("../src/index.mjs");
    for (const name of ["inspectWindow", "explainWindow", "explainCommand", "explainResult", "REASON_CODES", "EXPLAIN_TOPICS", "describeReason"]) assert.equal(name in main, false, name);
    const wm = setup({ explain });
    assert.equal(wm.clone().inspect("a").ok, true);
  });

  test("the module has its own entry in both manifests and its own declaration file", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    const jsr = JSON.parse(readFileSync(new URL("../jsr.json", import.meta.url), "utf8"));
    assert.deepEqual(pkg.exports["./explain"], { types: "./src/explain.d.mts", default: "./src/explain.mjs" });
    assert.deepEqual(pkg.typesVersions["*"].explain, ["src/explain.d.mts"]);
    assert.equal(jsr.exports["./explain"], "./src/explain.mjs");
    assert.match(readFileSync(new URL("../src/explain.mjs", import.meta.url), "utf8"), /^\/\/ @ts-self-types="\.\/explain\.d\.mts"/);
    const budgets = JSON.parse(readFileSync(new URL("../size-budgets.json", import.meta.url), "utf8"));
    assert.equal(typeof budgets.entries["./explain"], "number");
  });

  test("no reason or explanation carries `code` or `message`; the words come from describeReason, and a table can replace them", () => {
    const wm = setup({ explain, policies: [{ name: "grid", prefer: (r) => ({ x: Math.round(r.x / 20) * 20 }) }] });
    wm.addRule({ id: "r", match: { id: "a" }, set: { constraints: { maxWidth: 240 } }, lifetime: "continuous" });
    wm.resize("a", { width: 900 });
    const out = [wm.inspect("a"), wm.explain("a"), wm.explainCommand({ type: "window/resize", id: "a", width: 10 }), wm.explainCommand({ type: "window/move", id: "ghost", x: 1 })];
    const keys = new Set();
    const walk = (value) => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === "object") {
        for (const key of Object.keys(value)) keys.add(key);
        Object.values(value).forEach(walk);
      }
    };
    walk(out);
    assert.equal(keys.has("code"), false);
    assert.equal(keys.has("message"), false);
    const limit = wm.explain("a", { topic: "geometry" }).reasons.find((r) => r.reason === "max-width");
    assert.equal(explain.describeReason(limit), "It cannot be wider than 240px.");
    assert.equal(explain.describeReason(limit, { "max-width": "Largeur maximale : {value}px" }), "Largeur maximale : 240px");
    assert.equal(explain.describeReason(limit, { visible: "x" }), "It cannot be wider than 240px.", "an entry the table lacks falls back to English");
    assert.equal(explain.describeReason({ reason: "something-new", effect: "info" }), "something-new");
    for (const name of explain.REASON_CODES) assert.equal(typeof explain.MESSAGES[name], name === "claimed-by-user" ? "function" : "string", name);
  });

  test("explainCommand says explained (ok) apart from what dispatch would do (wouldBe), with no code anywhere", () => {
    const wm = setup({ explain });
    const rejected = wm.explainCommand({ type: "window/move", id: "ghost", x: 1 });
    assert.deepEqual([rejected.ok, rejected.available, rejected.wouldBe], [true, false, { ok: false, outcome: "rejected", reason: "unknown-window", category: "missing" }]);
    assert.equal(rejected.reason, undefined);
    assert.equal(rejected.outcome, undefined);
    const accepted = wm.explainCommand({ type: "window/move", id: "a", x: 10 });
    assert.deepEqual([accepted.ok, accepted.available, accepted.wouldBe.ok, accepted.wouldBe.outcome], [true, true, true, "applied"]);
    assert.equal(accepted.wouldBe.edits.length > 0, true);
  });

  test("a dry run does not use a rule id, a token or a log entry", () => {
    const wm = setup({ explain });
    for (const command of [{ type: "rule/add", rule: { match: { id: "a" }, set: { layer: "top" } } }, { type: "window/create" }, { type: "window/move", id: "a", x: 1 }]) wm.explainCommand(command);
    assert.equal(wm.addRule({ match: { id: "b" }, set: { layer: "top" } }).id ?? wm.rules[0].id, wm.rules[0].id);
    assert.equal(wm.rules[0].id, "rule-1", "the first real rule is rule-1");
    assert.equal(wm.log.length, 1);
  });
});

describe("N7: overlay.update respects ownership and owner messages carry a unique session id", () => {
  const rig = async () => {
    const { createOverlay, immediateScheduler } = await import("../src/browser/index.mjs");
    const doc = createFakeDocument();
    doc.defaultView.ResizeObserver = class { observe() {} disconnect() {} };
    const root = doc.createElement("div");
    root.offsetWidth = 800;
    root.offsetHeight = 600;
    root.rect = { left: 0, top: 0, width: 800, height: 600 };
    doc.body.append(root);
    const wm = createWindowManager({ state: createState({ layout: { type: "floating" } }) });
    return createOverlay({ root, wm, document: doc, schedule: immediateScheduler });
  };
  const guide = (id, at = 10) => ({ id, kind: "guide", axis: "x", at });

  test("overlay.update cannot change a session's annotation; the session's own update can", async () => {
    const overlay = await rig();
    const session = overlay.session("drag");
    session.show(guide("s", 5));
    assert.throws(() => overlay.update("s", { at: 60 }), /belongs to drag/);
    session.update("s", { at: 60 });
    assert.equal(overlay.has("s"), true);
    assert.equal(overlay.annotations.find((a) => a.id === "s").session, "drag");
    overlay.show(guide("mine"));
    assert.throws(() => session.update("mine", { at: 1 }), /belongs to the overlay/);
    assert.equal(overlay.update("mine", { at: 2 })?.id, "mine");
    assert.equal(session.update("ghost", { at: 1 }), undefined);
  });

  test("a handle's own update still works for its owner", async () => {
    const overlay = await rig();
    const session = overlay.session("drag");
    const handle = session.show(guide("h", 1));
    assert.doesNotThrow(() => handle.update({ at: 7 }));
  });

  test("two sessions with the same name are told apart in the message", async () => {
    const overlay = await rig();
    const one = overlay.session("drag");
    const two = overlay.session("drag");
    one.show(guide("g"));
    let message = "";
    try {
      two.show(guide("g"));
    } catch (error) {
      message = error.message;
    }
    assert.match(message, /belongs to drag \(session \d+\)/);
    const id = /session (\d+)/.exec(message)[1];
    assert.equal(one.id, Number(id));
    assert.notEqual(one.id, two.id);
  });
});

describe("keyboard move and resize use the maths of an edit session", () => {
  const rig = ({ constraints, direction = "ltr" } = {}) => {
    const doc = createFakeDocument();
    const root = doc.createElement("div");
    root.rect = { left: 0, top: 0, width: 800, height: 600 };
    doc.body.append(root);
    const wm = createWindowManager({ state: createState({ layout: { type: "floating" }, config: { direction } }), history: true });
    wm.create({ id: "f", mode: "floating", placement: { x: 100, y: 50, width: 200, height: 100 }, ...(constraints ? { constraints } : {}) });
    return { root, wm, keys: (props) => root.dispatch("keydown", { target: root, type: "keydown", preventDefault() {}, altKey: true, shiftKey: true, ...props }), attach: async () => (await import("../src/browser/index.mjs")).attachInput({ root, wm, keyboard: true, floatStep: 10 }) };
  };
  test("a resize press sends what proposeEdit proposes for the grabbed edge, and one press is one undo step", async () => {
    const t = rig({ constraints: { aspectRatio: 2 } });
    const detach = await t.attach();
    const origin = { ...t.wm.state.windows.f.placement };
    t.keys({ key: "ArrowRight", ctrlKey: true });
    const sent = t.wm.log.at(-1);
    const expected = proposeEdit({ kind: "resize", edge: "e", origin, raw: { delta: { dx: 10, dy: 0 } }, constraints: { aspectRatio: 2 } }).patch;
    for (const field of ["width", "height"]) assert.equal(sent[field], expected[field], field);
    assert.equal(sent.intent.source, "keyboard");
    t.keys({ key: "ArrowRight", ctrlKey: true });
    t.wm.undo();
    t.wm.undo();
    assert.deepEqual(t.wm.state.windows.f.placement, origin, "two presses were two steps");
    detach.dispose?.();
  });

  test("under rtl the right arrow still moves the grabbed (west) edge right, so the width shrinks and x stays", async () => {
    const t = rig({ direction: "rtl" });
    const detach = await t.attach();
    t.keys({ key: "ArrowRight", ctrlKey: true });
    const placement = t.wm.state.windows.f.placement;
    assert.deepEqual([placement.x, placement.width], [100, 190]);
    assert.equal(t.wm.log.at(-1).intent.edge, "w");
    detach.dispose?.();
  });
});
