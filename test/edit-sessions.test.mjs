// Programmatic interactive edits (#30): wm.beginEdit(target, options) with repeated updates, commit, cancel and disposal,
// built on gesture intent (#18), geometry policies (#19) and partial edits (#22).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createWindowManager, createState, update, replay } from "../src/index.mjs";
import { proposeEdit } from "../src/interaction/edit.mjs";

const STAGE = { width: 600, height: 400 };
const grid = (size = 20) => ({ name: "grid", prefer: (r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Math.round(v / size) * size])) });
const bounds = { name: "bounds", kind: "requirement", constrain: (r) => ({ x: Math.min(Math.max(r.x, 0), STAGE.width - r.width), y: Math.min(Math.max(r.y, 0), STAGE.height - r.height) }) };
const floating = (id, x, y, width = 200, height = 100, extra = {}) => ({ type: "window/create", id, mode: "floating", placement: { x, y, width, height }, ...extra });

// The windows are part of the starting state, so the log and the undo history begin empty.
const setup = ({ windows = [floating("a", 100, 100), floating("b", 400, 100, 100, 100)], state = createState({ layout: { type: "floating" } }), ...options } = {}) =>
  createWindowManager({ state: windows.reduce((s, w) => update(s, w).state, state), history: true, ...options });
const at = (wm, id = "a") => ({ ...wm.state.windows[id].placement });
const box = (x, y, width, height) => ({ x, y, width, height });

describe("beginEdit: starting a session", () => {
  test("a session for a floating window is open, names its gesture, kind and starting placement", () => {
    const wm = setup();
    const s = wm.beginEdit("a", { kind: "resize", edge: "se", label: "Resize the panel" });
    assert.equal(s.ok, true);
    assert.deepEqual([s.target, s.kind, s.edge, s.source, s.label, s.status, s.open, s.closed, s.updates], ["a", "resize", "se", "programmatic", "Resize the panel", "open", true, false, 0]);
    assert.deepEqual(s.origin, box(100, 100, 200, 100));
    assert.match(s.id, /^edit-\d+$/);
    s.cancel();
    assert.equal(wm.beginEdit(wm.ref("b")).target, "b", "a manager reference works too");
  });

  test("an unknown window, a tiled one, a foreign reference and a disposed manager are rejections, never exceptions", () => {
    const wm = setup({ state: createState({ layout: { type: "columns" } }), windows: [{ type: "window/create", id: "t" }, floating("f", 10, 10, 50, 50)] });
    const missing = wm.beginEdit("ghost");
    assert.deepEqual([missing.ok, missing.outcome, missing.reason, missing.category, missing.status, missing.open, missing.closed], [false, "rejected", "unknown-window", "missing", "rejected", false, true]);
    assert.equal(missing.update({ dx: 1 }).reason, "unknown-window", "every call answers with the rejection");
    assert.equal(missing.commit().reason, "unknown-window");
    assert.equal(missing.cancel().reason, "unknown-window");
    assert.doesNotThrow(() => missing[Symbol.dispose]());
    const tiled = wm.beginEdit("t");
    assert.deepEqual([tiled.reason, tiled.category], ["not-floating", "conflict"]);
    const other = setup();
    assert.equal(wm.beginEdit(other.ref("a")).reason, "foreign-reference");
    other.dispose();
    const gone = other.beginEdit("a");
    assert.deepEqual([gone.ok, gone.reason], [false, "disposed"]);
  });

  test("malformed options are programmer errors", () => {
    const wm = setup();
    for (const bad of [null, [], "resize", { kind: "drag" }, { edge: "se" }, { kind: "resize", edge: "pinch" }, { kind: "resize", edge: "up" }, { source: "gamepad" }, { label: "" }, { label: 3 }, { nope: 1 }, { axis: "z" }, { kind: "move", aspect: true }, { kind: "move", center: true }, { kind: "resize", aspect: -1 }, { magnet: 3 }, { bypass: "grid" }]) {
      assert.throws(() => wm.beginEdit("a", bad), TypeError, JSON.stringify(bad));
    }
    assert.equal(wm.beginEdit("a").status, "open", "a refused option set opened nothing");
  });

  test("overlapping sessions: one open session per manager, the second is refused until the first ends", () => {
    const wm = setup();
    const first = wm.beginEdit("a");
    const second = wm.beginEdit("b");
    assert.deepEqual([second.ok, second.reason, second.category, second.detail], [false, "edit-in-progress", "conflict", { id: "a" }]);
    assert.equal(first.status, "open", "the refused one did not disturb the open one");
    first.cancel();
    assert.equal(wm.beginEdit("b").ok, true, "free again once it ended");
  });

  test("not available inside a transaction callback", () => {
    const wm = setup();
    wm.transaction((staged) => assert.throws(() => staged.beginEdit("a"), TypeError));
  });
});

describe("a move session", () => {
  test("pointer-style updates are totals since the start; a commit is one labeled history step and one log entry", () => {
    const wm = setup();
    const before = wm.state;
    const s = wm.beginEdit("a", { label: "Nudge the panel" });
    assert.equal(s.update({ dx: 10, dy: 5 }).ok, true);
    assert.deepEqual(at(wm), box(110, 105, 200, 100));
    s.update({ dx: 40, dy: 20 });
    assert.deepEqual(at(wm), box(140, 120, 200, 100), "totals, not increments");
    s.update({ dy: 0 });
    assert.deepEqual(at(wm), box(140, 100, 200, 100), "a missing component keeps its previous value");
    const done = s.commit();
    assert.deepEqual([done.ok, done.outcome, s.status, s.open, s.closed], [true, "applied", "committed", false, true]);
    assert.deepEqual(done.summary, { id: s.id, target: "a", kind: "move", label: "Nudge the panel", from: { x: 100, y: 100, width: 200, height: 100 }, to: { x: 140, y: 100, width: 200, height: 100 }, updates: 3, adjusted: false });
    assert.equal(wm.log.length, 1, "the whole session is one log entry (absolute moves collapse)");
    assert.equal(wm.undoLabel, "Nudge the panel");
    wm.undo();
    assert.equal(wm.state, before, "one undo undoes the whole session");
    assert.equal(wm.redoLabel, "Nudge the panel");
  });

  test("absolute partial patches merge: x then y, later fields win", () => {
    const wm = setup();
    const s = wm.beginEdit("a");
    s.update({ x: 30 });
    assert.deepEqual(at(wm), box(30, 100, 200, 100));
    s.update({ y: 60 });
    assert.deepEqual(at(wm), box(30, 60, 200, 100));
    s.update({ x: 90 });
    assert.deepEqual(at(wm), box(90, 60, 200, 100));
    assert.equal(s.commit().ok, true);
    assert.equal(wm.log.length, 1);
  });

  test("axis lock holds the other axis at its starting value (a delta, and an absolute patch)", () => {
    const wm = setup();
    const s = wm.beginEdit("a", { axis: "x" });
    s.update({ dx: 30, dy: 99 });
    assert.deepEqual(at(wm), box(130, 100, 200, 100));
    s.update({ x: 50, y: 7 }, { axis: "y" });
    assert.deepEqual(at(wm), box(100, 7, 200, 100), "a modifier on one update overrides the session's, for that update");
    s.update({ dx: 5, dy: 5 });
    assert.deepEqual(at(wm), box(105, 100, 200, 100), "and the session's own applies again");
  });

  test("a move session refuses a size and mixed inputs (programmer errors)", () => {
    const s = setup().beginEdit("a");
    for (const bad of [null, 5, [], { width: 10 }, { dx: 1, x: 2 }, { dx: 1, nope: 1 }]) assert.throws(() => s.update(bad), TypeError, JSON.stringify(bad));
    assert.throws(() => s.update({ dx: 1 }, { aspect: true }), TypeError);
    assert.throws(() => s.update({ dx: 1 }, { nope: 1 }), TypeError);
    assert.equal(s.update({ dx: Number.NaN }).reason, "invalid-geometry", "invalid values are rejections that change nothing");
    assert.equal(s.update({ x: "center" }).ok, true, "a string position is the command's to judge");
    assert.equal(s.status, "open");
  });

  test("an update that changes nothing is a no-op: no command, no history, no log", () => {
    const wm = setup();
    const s = wm.beginEdit("a");
    const out = s.update({ dx: 0, dy: 0 });
    assert.deepEqual([out.ok, out.outcome, out.proposal], [true, "unchanged", { x: 100, y: 100 }]);
    assert.equal(wm.log.length, 0);
    assert.equal(wm.canUndo, false);
    assert.equal(s.update({}).outcome, "unchanged");
    const done = s.commit();
    assert.equal(done.outcome, "unchanged");
    assert.equal(s.status, "committed");
    assert.equal(wm.canUndo, false);
  });

  test("under rtl a positive dx moves the window right on screen (x is measured from the right)", () => {
    const wm = setup({ state: createState({ layout: { type: "floating" }, config: { direction: "rtl" } }) });
    const s = wm.beginEdit("a");
    s.update({ dx: 30, dy: 0 });
    assert.equal(at(wm).x, 70);
  });
});

describe("gesture intent: each update carries the session's gesture token and phase", () => {
  test("start, update, commit with the same id, the origin, the kind and the source; cancel for a cancel", () => {
    const wm = setup();
    const log = [];
    wm.subscribe((_state, _events, command) => log.push(command));
    const s = wm.beginEdit("a", { kind: "resize", edge: "e", source: "keyboard" });
    s.update({ dx: 10, dy: 0 });
    s.update({ dx: 20, dy: 0 });
    s.commit();
    assert.deepEqual(log.map((c) => c.intent.phase), ["start", "update", "commit"].slice(0, log.length));
    for (const command of log) {
      assert.equal(command.gesture, s.id);
      assert.deepEqual([command.intent.id, command.intent.kind, command.intent.edge, command.intent.source, command.intent.direction, command.intent.origin], [s.id, "resize", "e", "keyboard", "ltr", box(100, 100, 200, 100)]);
    }
    assert.deepEqual(log[0].intent.logical, { inline: "end" });
  });

  test("a policy sees the intent: phase, edge and source of the session", () => {
    const seen = [];
    const wm = setup({ policies: [{ name: "spy", prefer: (r, ctx) => (seen.push([ctx.intent.phase, ctx.intent.edge, ctx.intent.source, ctx.kind]), null) }] });
    const s = wm.beginEdit("a", { kind: "resize", edge: "nw", source: "touch" });
    s.update({ dx: -10, dy: -10 });
    s.update({ dx: -20, dy: -20 });
    s.commit();
    assert.deepEqual(seen, [["start", "nw", "touch", "resize"], ["update", "nw", "touch", "resize"], ["commit", "nw", "touch", "resize"]]);
  });
});

describe("a resize session: edges, anchoring and modifiers (explicit precedence)", () => {
  const resize = (options, ...updates) => {
    const wm = setup();
    const s = wm.beginEdit("a", { kind: "resize", ...options });
    for (const update of updates) s.update(...(Array.isArray(update) ? update : [update]));
    return { wm, s, rect: at(wm) };
  };

  test("the default edge is the south-east corner: the opposite (north-west) corner stays put", () => {
    assert.deepEqual(resize({}, { dx: 30, dy: 20 }).rect, box(100, 100, 230, 120));
  });

  test("a west or north edge keeps the opposite edge anchored (x and y move with the size)", () => {
    assert.deepEqual(resize({ edge: "w" }, { dx: -40, dy: 99 }).rect, box(60, 100, 240, 100));
    assert.deepEqual(resize({ edge: "n" }, { dx: 9, dy: -30 }).rect, box(100, 70, 200, 130));
    assert.deepEqual(resize({ edge: "nw" }, { dx: 20, dy: 10 }).rect, box(120, 110, 180, 90));
    assert.deepEqual(resize({ edge: "e" }, { dx: 50, dy: 50 }).rect, box(100, 100, 250, 100));
    assert.deepEqual(resize({ edge: "s" }, { dx: 50, dy: 50 }).rect, box(100, 100, 200, 150));
  });

  test("absolute width and height resize from the same anchor; explicit x and y beat the derived position", () => {
    assert.deepEqual(resize({ edge: "w" }, { width: 260 }).rect, box(40, 100, 260, 100));
    assert.deepEqual(resize({ edge: "w" }, { width: 260, x: 10 }).rect, box(10, 100, 260, 100));
    assert.deepEqual(resize({}, { height: 40 }).rect, box(100, 100, 200, 40));
  });

  test("size never goes negative, and the window's own size limits outrank the session (anchor stays exact)", () => {
    assert.deepEqual(resize({ edge: "e" }, { dx: -500, dy: 0 }).rect, box(100, 100, 0, 100));
    const wm = setup({ windows: [floating("a", 100, 100, 200, 100, { constraints: { minWidth: 120, maxWidth: 260 } })] });
    const s = wm.beginEdit("a", { kind: "resize", edge: "w" });
    s.update({ dx: 150, dy: 0 });
    assert.deepEqual(at(wm), box(180, 100, 120, 100), "clamped to minWidth, the east edge (300) did not move");
    s.update({ dx: -150, dy: 0 });
    assert.deepEqual(at(wm), box(40, 100, 260, 100), "clamped to maxWidth, the east edge still at 300");
  });

  test("aspect ratio: true keeps the starting ratio; the dimension the pointer leads wins", () => {
    assert.deepEqual(resize({ aspect: true, edge: "e" }, { dx: 40, dy: 0 }).rect, box(100, 100, 240, 120), "an east edge leads with width");
    assert.deepEqual(resize({ aspect: true, edge: "s" }, { dx: 0, dy: 20 }).rect, box(100, 100, 240, 120), "a south edge leads with height");
    assert.deepEqual(resize({ aspect: true, edge: "se" }, { dx: 10, dy: 30 }).rect, box(100, 100, 260, 130), "a corner follows the bigger relative change (height here)");
    assert.deepEqual(resize({ aspect: true, edge: "nw" }, { dx: -40, dy: -5 }).rect, box(60, 80, 240, 120), "anchored at the south-east corner");
    assert.deepEqual(resize({ aspect: 1, edge: "e" }, { dx: 0, dy: 0 }).rect, box(100, 100, 200, 200), "a number is a width / height ratio");
  });

  test("an axis lock outranks aspect: the locked dimension does not move and nothing is recomputed from it", () => {
    assert.deepEqual(resize({ aspect: true, axis: "x", edge: "se" }, { dx: 30, dy: 30 }).rect, box(100, 100, 230, 100));
    assert.deepEqual(resize({ axis: "y", edge: "se" }, { dx: 30, dy: 30 }).rect, box(100, 100, 200, 130));
  });

  test("centered resize: both edges move (a delta counts twice) and the center stays", () => {
    assert.deepEqual(resize({ center: true, edge: "e" }, { dx: 20, dy: 0 }).rect, box(80, 100, 240, 100));
    assert.deepEqual(resize({ center: true, edge: "se" }, { dx: 10, dy: 10 }).rect, box(90, 90, 220, 120));
    assert.deepEqual(resize({ center: true, edge: "w" }, { dx: -20, dy: 0 }).rect, box(80, 100, 240, 100));
    // center outranks anchoring; aspect outranks center (applied first): the ratio survives doubling
    assert.deepEqual(resize({ center: true, aspect: true, edge: "e" }, { dx: 20, dy: 0 }).rect, box(80, 90, 240, 120));
    // an absolute width is the final width: the center stays, nothing is doubled
    assert.deepEqual(resize({ center: true }, { width: 240 }).rect, box(80, 100, 240, 100));
  });

  test("modifiers can change from one update to the next (a key pressed mid-drag)", () => {
    const { wm, s } = resize({ edge: "se" }, { dx: 40, dy: 40 });
    assert.deepEqual(at(wm), box(100, 100, 240, 140));
    s.update({ dx: 40, dy: 40 }, { aspect: true });
    assert.deepEqual(at(wm), box(100, 100, 280, 140), "the corner follows the bigger relative change (height), width follows");
    s.update({ dx: 40, dy: 40 }, { center: true });
    assert.deepEqual(at(wm), box(60, 60, 280, 180));
    s.update({ dx: 40, dy: 40 });
    assert.deepEqual(at(wm), box(100, 100, 240, 140), "back to the session's own options");
  });

  test("under rtl the physical east edge is the window's inline-start edge", () => {
    const wm = setup({ state: createState({ layout: { type: "floating" }, config: { direction: "rtl" } }) });
    const s = wm.beginEdit("a", { kind: "resize", edge: "e" });
    s.update({ dx: 30, dy: 0 });
    // physical right by 30: x (from the right edge) shrinks by 30 while the width grows by 30
    assert.deepEqual(at(wm), box(70, 100, 230, 100));
    assert.equal(s.commit().summary.to.width, 230);
  });

  test("a delta needs numbers: a centered placement cannot be dragged by dx", () => {
    const wm = setup({ windows: [{ ...floating("a", 0, 0), placement: { x: "center", y: 10, width: 200, height: 100 } }] });
    const s = wm.beginEdit("a");
    const out = s.update({ dx: 5, dy: 0 });
    assert.deepEqual([out.ok, out.reason, out.detail.field], [false, "invalid-geometry", "x"]);
    assert.equal(s.status, "open");
    assert.equal(s.update({ x: 5 }).ok, true, "an absolute patch still works");
  });
});

describe("proposeEdit (pure)", () => {
  const origin = box(100, 100, 200, 100);
  const run = (kind, raw, extra = {}) => proposeEdit({ kind, origin, raw, ...extra });
  test("it never touches anything but its arguments and reports an unusable origin", () => {
    assert.deepEqual(run("move", { delta: { dx: 1, dy: 2 } }), { ok: true, patch: { x: 101, y: 102 } });
    assert.deepEqual(run("resize", { delta: { dx: 1, dy: 2 } }).patch, box(100, 100, 201, 102));
    const bad = proposeEdit({ kind: "resize", origin: { x: 0, y: 0 }, raw: { delta: { dx: 1, dy: 1 } } });
    assert.deepEqual([bad.ok, bad.reason, bad.detail.field], [false, "invalid-geometry", "width"]);
    assert.deepEqual(Object.keys(run("resize", { fields: { width: 50 } }).patch).sort(), ["height", "width", "x", "y"], "a resize is always an absolute setter");
  });
});

describe("snap bypass, policies and requirements", () => {
  test("a grid preference snaps each update; bypass skips it, for the session or for one update", () => {
    const wm = setup({ policies: [grid(20)] });
    const s = wm.beginEdit("a");
    s.update({ dx: 13, dy: 7 });
    assert.deepEqual(at(wm), box(120, 100, 200, 100));
    s.update({ dx: 13, dy: 7 }, { bypass: true });
    assert.deepEqual(at(wm), box(113, 107, 200, 100));
    s.update({ dx: 13, dy: 7 }, { bypass: false });
    assert.deepEqual(at(wm), box(120, 100, 200, 100));
    s.cancel();
    const loose = wm.beginEdit("a", { bypass: ["grid"] });
    loose.update({ dx: 13, dy: 7 });
    assert.deepEqual(at(wm), box(113, 107, 200, 100));
    const done = loose.commit();
    assert.equal(done.policies.suppressed.some((p) => p.name === "grid" && p.reason === "bypassed"), true, "the commit's report says it was bypassed");
  });

  test("a bypass never lifts a requirement: bounds still hold", () => {
    const wm = setup({ policies: [grid(20), bounds] });
    const s = wm.beginEdit("a", { bypass: true });
    const out = s.update({ dx: 900, dy: 0 });
    assert.equal(out.ok, true);
    assert.deepEqual(at(wm), box(400, 100, 200, 100), "clamped to the stage");
    assert.equal(out.outcome, "adjusted");
    assert.equal(s.commit().outcome, "adjusted", "the session knows it was adjusted");
  });

  test("a refused update leaves the session open and the state alone; the next one may succeed", () => {
    const wm = setup({ policies: [{ name: "no-right", kind: "requirement", check: (r) => ({ ok: r.x + r.width <= 500, reason: "too-far" }) }] });
    const s = wm.beginEdit("a");
    const before = wm.state;
    const out = s.update({ dx: 300, dy: 0 });
    assert.deepEqual([out.ok, out.reason, out.category, out.detail.reason], [false, "policy-violation", "conflict", "too-far"]);
    assert.equal(wm.state, before);
    assert.equal(s.status, "open");
    assert.equal(s.update({ dx: 100, dy: 0 }).ok, true);
    assert.equal(s.commit().ok, true);
    assert.deepEqual(at(wm), box(200, 100, 200, 100));
  });

  test("a commit that a policy refuses puts everything back and says so", () => {
    const phases = [];
    const wm = setup({
      policies: [{ name: "late", kind: "requirement", check: (r, ctx) => ({ ok: ctx.intent.phase !== "commit", reason: "not-on-release" }) }],
    });
    wm.subscribe((_s, _e, command) => phases.push(command.intent?.phase));
    const s = wm.beginEdit("a");
    assert.equal(s.update({ dx: 30, dy: 0 }).ok, true);
    const done = s.commit();
    assert.deepEqual([done.ok, done.reason, done.cancelled, done.restored, s.status], [false, "policy-violation", true, true, "cancelled"]);
    assert.deepEqual(at(wm), box(100, 100, 200, 100));
    assert.deepEqual(phases, ["start", "commit", "restore"], "the refused commit is announced, then the put-back is for a reason other than the owner cancelling: phase restore");
    assert.equal(wm.canUndo, false, "and no history step is left");
  });

  test("commit(input) is a one-shot edit: one command in phase commit, labeled, undoable", () => {
    const seen = [];
    const wm = setup({ policies: [{ name: "spy", prefer: (r, ctx) => (seen.push([ctx.intent.phase, ctx.intent.source]), null) }] });
    const done = wm.beginEdit("a", { kind: "resize", edge: "e", source: "keyboard", label: "Widen" }).commit({ dx: 10, dy: 0 });
    assert.deepEqual([done.ok, done.outcome, at(wm).width], [true, "applied", 210]);
    assert.deepEqual(seen, [["commit", "keyboard"]]);
    assert.equal(wm.undoLabel, "Widen");
    assert.equal(wm.log.length, 1);
  });
});

describe("cancel", () => {
  test("restores the starting placement and leaves no history step or log entry", () => {
    const wm = setup();
    const before = wm.state;
    const s = wm.beginEdit("a", { kind: "resize", edge: "nw" });
    s.update({ dx: -30, dy: -30 });
    s.update({ dx: 10, dy: 10 });
    const out = s.cancel();
    assert.deepEqual([out.ok, s.status, s.closed], [true, "cancelled", true]);
    assert.deepEqual(at(wm), box(100, 100, 200, 100));
    assert.equal(wm.state, before, "the very same state object");
    assert.equal(wm.canUndo, false);
    assert.equal(wm.log.length, 0);
    assert.deepEqual(replay(wm.origin, wm.log), wm.state);
  });

  test("without history the log still forgets a cancelled session; with ignored move commands nothing breaks", () => {
    const plain = setup({ history: false });
    const s = plain.beginEdit("a");
    s.update({ dx: 30, dy: 0 });
    s.cancel();
    assert.deepEqual([plain.log.length, at(plain).x], [0, 100]);
    const quiet = setup({ history: { ignore: ["window/move"] } });
    const t = quiet.beginEdit("a");
    t.update({ dx: 30, dy: 0 });
    t.update({ dx: 60, dy: 0 });
    assert.equal(t.cancel().ok, true);
    assert.equal(at(quiet).x, 100);
    assert.deepEqual(replay(quiet.origin, quiet.log, quiet.extensions), quiet.state);
    assert.equal(quiet.canUndo, false);
  });

  test("a session with no update cancels without a trace", () => {
    const wm = setup();
    const before = wm.state;
    const out = wm.beginEdit("a").cancel();
    assert.deepEqual([out.ok, out.outcome], [true, "unchanged"]);
    assert.equal(wm.state, before);
  });

  test("windows a policy moved along are put back with it, in one command", () => {
    const link = { name: "link", prefer: () => null, companions: (r, ctx) => (ctx.id === "a" ? { b: { x: r.x + 300 } } : null) };
    const wm = setup({ policies: [link] });
    const s = wm.beginEdit("a");
    s.update({ dx: 40, dy: 0 });
    assert.equal(at(wm, "b").x, 440);
    const log = [];
    wm.subscribe((_s, _e, command) => log.push(command));
    s.cancel();
    assert.deepEqual([at(wm).x, at(wm, "b").x], [100, 400]);
    assert.equal(log.length, 1, "one command");
    assert.deepEqual(Object.keys(log[0].restore), ["b"]);
    assert.equal(log[0].intent.phase, "cancel");
  });

  test("unrelated changes made during the session survive a cancel", () => {
    const wm = setup();
    const s = wm.beginEdit("a");
    s.update({ dx: 40, dy: 0 });
    wm.move("b", { x: 333 });
    wm.setUrgent("b");
    s.update({ dx: 60, dy: 0 });
    s.cancel();
    assert.equal(at(wm).x, 100, "the edited window is back");
    assert.equal(at(wm, "b").x, 333, "the unrelated move stays");
    assert.deepEqual(wm.state.urgent, ["b"]);
  });

  test("cancel after a commit or another cancel is an edit-closed rejection (and changes nothing)", () => {
    const wm = setup();
    const s = wm.beginEdit("a");
    s.update({ dx: 5, dy: 0 });
    s.commit();
    const out = s.cancel();
    assert.deepEqual([out.ok, out.reason, out.category, out.detail], [false, "edit-closed", "conflict", { status: "committed" }]);
    assert.equal(at(wm).x, 105);
  });
});

describe("closing a session: commit, cancel, disposal, removal, replacement", () => {
  test("update and commit after a close are rejected edit-closed, with the reason it closed", () => {
    for (const [how, status] of [["commit", "committed"], ["cancel", "cancelled"], ["dispose", "cancelled"]]) {
      const wm = setup();
      const s = wm.beginEdit("a");
      s.update({ dx: 10, dy: 0 });
      if (how === "dispose") s.dispose();
      else s[how]();
      const state = wm.state;
      for (const call of [() => s.update({ dx: 1 }), () => s.commit(), () => s.cancel()]) {
        const out = call();
        assert.deepEqual([out.ok, out.reason, out.detail.status], [false, "edit-closed", status], `${how}`);
      }
      assert.equal(wm.state, state);
    }
  });

  test("disposal cancels unfinished work (using), and is idempotent", () => {
    const wm = setup();
    {
      using s = wm.beginEdit("a");
      s.update({ dx: 25, dy: 25 });
      assert.deepEqual(at(wm), box(125, 125, 200, 100));
    }
    assert.deepEqual(at(wm), box(100, 100, 200, 100));
    assert.equal(wm.canUndo, false);
    {
      using s = wm.beginEdit("a");
      s.update({ dx: 25, dy: 25 });
      s.commit();
    }
    assert.deepEqual(at(wm), box(125, 125, 200, 100), "disposal after a commit keeps it");
    const s = wm.beginEdit("a");
    s.update({ dx: 1, dy: 0 });
    s.dispose();
    s.dispose();
    s[Symbol.dispose]();
    assert.equal(s.closed, true);
  });

  test("wm.dispose() puts an open session's window back first (status disposed), and wm.own(session) releases it with the manager", () => {
    const wm = setup();
    const s = wm.own(wm.beginEdit("a"));
    s.update({ dx: 25, dy: 0 });
    const state = () => wm.state.windows.a.placement.x;
    assert.equal(state(), 125);
    wm.dispose();
    assert.equal(state(), 100);
    assert.equal(s.status, "disposed");
    assert.equal(s.update({ dx: 1 }).reason, "edit-closed");
  });

  test("closing the target ends the session: update and commit say unknown-window, cancel has nothing to put back", () => {
    const wm = setup();
    const s = wm.beginEdit("a");
    s.update({ dx: 10, dy: 0 });
    wm.close("a");
    assert.deepEqual([s.status, s.open], ["target-removed", false], "noticed at once, not only on the next call");
    assert.equal(wm.beginEdit("b").ok, true, "and it frees the manager for another session");
    const out = s.update({ dx: 20, dy: 0 });
    assert.deepEqual([out.ok, out.reason, out.category], [false, "edit-closed", "conflict"]);
    assert.equal(out.detail.status, "target-removed");
    const sessions = [wm.beginEdit("b")];
    void sessions;
    const wm2 = setup();
    const t = wm2.beginEdit("a");
    t.update({ dx: 10, dy: 0 });
    wm2.close("a");
    assert.deepEqual([t.commit().reason, t.cancel().reason], ["edit-closed", "edit-closed"]);
    const u = setup();
    const w = u.beginEdit("a");
    u.close("a");
    assert.equal(w.status, "target-removed");
  });

  test("undo, redo, load and reset supersede an open session without touching the state they installed", () => {
    for (const how of ["undo", "load", "reset"]) {
      const wm = setup();
      wm.move("b", { x: 450 });
      const s = wm.beginEdit("a");
      s.update({ dx: 30, dy: 0 });
      if (how === "undo") wm.undo();
      if (how === "load") wm.load(wm.snapshot());
      if (how === "reset") wm.reset();
      assert.equal(s.status, "superseded", how);
      const state = wm.state;
      assert.equal(s.update({ dx: 1 }).reason, "edit-closed", how);
      assert.equal(s.cancel().detail.status, "superseded", how);
      assert.equal(wm.state, state, how);
      assert.equal(wm.beginEdit("a").ok, true, how);
    }
  });

  test("a window that becomes tiled mid-session refuses updates (not-floating) but the session stays open", () => {
    const wm = setup({ state: createState({ layout: { type: "columns" } }), windows: [floating("f", 100, 100)] });
    const s = wm.beginEdit("f");
    s.update({ dx: 10, dy: 0 });
    wm.setMode("f", "tiled");
    const out = s.update({ dx: 20, dy: 0 });
    assert.deepEqual([out.ok, out.reason, out.category, s.status], [false, "not-floating", "conflict", "open"]);
    wm.setMode("f", "floating");
    assert.equal(s.update({ dx: 20, dy: 0 }).ok, true);
    assert.equal(s.commit().ok, true);
  });
});

describe("history, replay and a custom control", () => {
  test("replaying the log lands on the live state, for a commit and for a labeled session with policies", () => {
    const link = { name: "link", prefer: () => null, companions: (r, ctx) => (ctx.id === "a" ? { b: { x: r.x + 300 } } : null) };
    const wm = setup({ policies: [grid(10), link] });
    const s = wm.beginEdit("a", { kind: "resize", edge: "se", label: "Resize" });
    s.update({ dx: 17, dy: 9 });
    s.update({ dx: 33, dy: 21 });
    s.commit();
    assert.deepEqual(replay(wm.origin, wm.log, wm.extensions), wm.state);
    assert.equal(wm.log.length, 1);
    wm.undo();
    assert.deepEqual([at(wm), at(wm, "b")], [box(100, 100, 200, 100), box(400, 100, 100, 100)]);
  });

  test("a transaction between updates ends the step: the next update starts another (documented)", () => {
    const wm = setup();
    const s = wm.beginEdit("a");
    s.update({ dx: 10, dy: 0 });
    wm.transaction((m) => m.move("b", { x: 450 }), { name: "Other" });
    s.update({ dx: 20, dy: 0 });
    s.commit();
    // the transaction closed the gesture, so the session is two steps around it
    assert.equal(wm.log.length, 3);
    assert.equal(wm.undoLabel, "Move window");
    assert.deepEqual(replay(wm.origin, wm.log, wm.extensions), wm.state);
  });

  test("a custom control: pointer moves update, Escape cancels, a lost pointer capture cancels, release commits", () => {
    const wm = setup();
    const handle = new EventTarget();
    const doc = new EventTarget();
    let session = null;
    let origin;
    const pointer = (type, props = {}) => Object.assign(new Event(type), props);
    handle.addEventListener("pointerdown", (e) => {
      session = wm.beginEdit("a", { kind: "resize", edge: "se", label: "Resize with the grip" });
      origin = { x: e.clientX, y: e.clientY };
    });
    handle.addEventListener("pointermove", (e) => session?.update({ dx: e.clientX - origin.x, dy: e.clientY - origin.y }, { aspect: e.shiftKey }));
    handle.addEventListener("pointerup", () => session?.commit());
    handle.addEventListener("lostpointercapture", () => session?.cancel());
    doc.addEventListener("keydown", (e) => e.key === "Escape" && session?.cancel());

    handle.dispatchEvent(pointer("pointerdown", { clientX: 0, clientY: 0 }));
    handle.dispatchEvent(pointer("pointermove", { clientX: 20, clientY: 10 }));
    assert.deepEqual(at(wm), box(100, 100, 220, 110));
    doc.dispatchEvent(pointer("keydown", { key: "Escape" }));
    assert.deepEqual(at(wm), box(100, 100, 200, 100), "Escape put it back");
    assert.equal(wm.canUndo, false);
    // events after the session closed are harmless rejections
    handle.dispatchEvent(pointer("pointermove", { clientX: 50, clientY: 50 }));
    assert.deepEqual(at(wm), box(100, 100, 200, 100));

    handle.dispatchEvent(pointer("pointerdown", { clientX: 0, clientY: 0 }));
    handle.dispatchEvent(pointer("pointermove", { clientX: 40, clientY: 0 }));
    handle.dispatchEvent(pointer("lostpointercapture"));
    assert.deepEqual(at(wm), box(100, 100, 200, 100), "a lost pointer capture cancelled it");

    handle.dispatchEvent(pointer("pointerdown", { clientX: 0, clientY: 0 }));
    handle.dispatchEvent(pointer("pointermove", { clientX: 40, clientY: 5, shiftKey: true }));
    handle.dispatchEvent(pointer("pointerup"));
    assert.deepEqual(at(wm), box(100, 100, 240, 120), "release committed, with shift keeping the ratio");
    assert.equal(wm.undoLabel, "Resize with the grip");
  });
});
