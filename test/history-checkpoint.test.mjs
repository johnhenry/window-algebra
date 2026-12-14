// An explicit history checkpoint (#44): `history/checkpoint { label?, gesture? }` and `wm.checkpoint(label?, meta?)`
// always record exactly one undo step and change nothing else, for hosts that keep their own undo actions.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createWindowManager, createState, update, replay, batch, COMMANDS } from "../src/index.mjs";
import { COMMAND_CATALOG } from "../src/palette/catalog.mjs";

const make = (history = true) => {
  const wm = createWindowManager({ history, state: createState({ layout: { type: "floating" } }) });
  wm.create({ id: "a", mode: "floating", placement: { x: 0, y: 0, width: 100, height: 100 } });
  return wm;
};
const replays = (wm) => assert.deepEqual(replay(wm.origin, wm.log), wm.getState());
const strip = (state) => JSON.parse(JSON.stringify(state));

describe("history/checkpoint command", () => {
  test("is a built-in command with a catalog entry", () => {
    assert.ok(COMMANDS.includes("history/checkpoint"));
    assert.equal(COMMAND_CATALOG["history/checkpoint"].title, "Checkpoint");
  });

  test("update: applied, not unchanged, a new state object equal in content, one event", () => {
    const state = createState();
    const out = update(state, { type: "history/checkpoint", label: "Edit text" });
    assert.equal(out.ok, true);
    assert.equal(out.outcome, "applied");
    assert.notEqual(out.state, state);
    assert.deepEqual(strip(out.state), strip(state));
    assert.deepEqual(out.events, [{ type: "history/checkpointed", label: "Edit text" }]);
    assert.deepEqual(update(state, { type: "history/checkpoint" }).events, [{ type: "history/checkpointed" }]);
  });

  test("a label that is not a non-empty string is rejected (invalid)", () => {
    for (const label of [7, "", {}, null]) {
      const out = update(createState(), { type: "history/checkpoint", label });
      assert.equal(out.ok, false, String(label));
      assert.equal(out.reason, "invalid-label");
      assert.equal(out.category, "invalid");
    }
  });

  test("batch of one checkpoint is applied", () => {
    assert.equal(batch(createState(), [{ type: "history/checkpoint" }]).outcome, "applied");
  });
});

describe("wm.checkpoint", () => {
  test("records exactly one undo step; undo restores the identical state", () => {
    const wm = make();
    const before = wm.getState();
    const out = wm.checkpoint("Edit text");
    assert.equal(out.outcome, "applied");
    assert.deepEqual(strip(wm.getState()), strip(before));
    assert.equal(wm.undoLabel, "Edit text");
    assert.equal(wm.undo(), wm.getState());
    assert.deepEqual(strip(wm.getState()), strip(before));
    // The step before it is the create, untouched by the checkpoint.
    assert.ok(wm.getState().windows.a);
    assert.equal(wm.redoLabel, "Edit text");
    wm.redo();
    assert.equal(wm.undoLabel, "Edit text");
    replays(wm);
  });

  test("two checkpoints are two steps", () => {
    const wm = make();
    wm.checkpoint("one");
    wm.checkpoint("two");
    assert.equal(wm.undoLabel, "two");
    wm.undo();
    assert.equal(wm.undoLabel, "one");
    wm.undo();
    assert.equal(wm.undoLabel, "Open window");
    replays(wm);
  });

  test("without a label the catalog title shows; a manager catalog entry overrides it", () => {
    const wm = make();
    wm.checkpoint();
    assert.equal(wm.undoLabel, "Checkpoint");
    const custom = createWindowManager({ history: true, catalog: { "history/checkpoint": { title: "Host step" } } });
    custom.checkpoint();
    assert.equal(custom.undoLabel, "Host step");
  });

  test("is in the log, replays identically, and emits history/checkpointed to subscribers", () => {
    const wm = make();
    const seen = [];
    wm.subscribe((state, events, command) => seen.push(...events.map((event) => ({ ...event, command: command?.type }))));
    wm.checkpoint("Agent step", { immediate: true });
    assert.deepEqual(wm.log.at(-1), { type: "history/checkpoint", label: "Agent step", immediate: true });
    assert.ok(seen.some((event) => event.type === "history/checkpointed" && event.label === "Agent step" && event.command === "history/checkpoint"));
    replays(wm);
  });

  test("the label is a string or nothing", () => {
    const wm = make();
    assert.equal(wm.checkpoint(7).reason, "invalid-label");
    assert.equal(wm.checkpoint({ gesture: "g" }).reason, "invalid-label");
    assert.equal(wm.canUndo, true);
    assert.equal(wm.undoLabel, "Open window");
  });

  test("a rejected checkpoint changes nothing in the history", () => {
    const wm = make();
    wm.checkpoint(5);
    wm.undo();
    assert.equal(wm.canUndo, false);
  });
});

describe("history options", () => {
  test("history: false on the command leaves no step but is still applied and logged", () => {
    const wm = make();
    const steps = wm.log.length;
    const out = wm.checkpoint("quiet", { history: false });
    assert.equal(out.outcome, "applied");
    assert.equal(wm.log.length, steps + 1);
    assert.equal(wm.undoLabel, "Open window");
    replays(wm);
  });

  test("history.ignore covers it by type, prefix and predicate", () => {
    for (const ignore of [["history/checkpoint"], ["history/*"], [(c) => c.type === "history/checkpoint"]]) {
      const wm = make({ ignore });
      wm.checkpoint("x");
      assert.equal(wm.undoLabel, "Open window");
      wm.undo();
      assert.equal(wm.getState().windows.a, undefined);
      replays(wm);
    }
  });

  test("a command's own history: true beats the ignore list", () => {
    const wm = make({ ignore: ["history/checkpoint"] });
    wm.checkpoint("kept", { history: true });
    assert.equal(wm.undoLabel, "kept");
  });

  test("a manager without history still applies it", () => {
    const wm = make(false);
    assert.equal(wm.checkpoint("x").outcome, "applied");
    assert.equal(wm.canUndo, false);
  });
});

describe("gestures", () => {
  test("a checkpoint with a gesture token joins that gesture's step", () => {
    const wm = make();
    wm.move("a", { x: 10 }, { gesture: "g1" });
    wm.checkpoint("Drag note", { gesture: "g1" });
    wm.move("a", { x: 20 }, { gesture: "g1" });
    assert.equal(wm.undo() === wm.getState(), true);
    assert.equal(wm.getState().windows.a.placement.x, 0);
    assert.equal(wm.canRedo, true);
    wm.redo();
    assert.equal(wm.getState().windows.a.placement.x, 20);
    replays(wm);
  });

  test("a gesture that holds only a checkpoint is one step, and a second command of the token extends it", () => {
    const wm = make();
    wm.checkpoint("typing", { gesture: "t" });
    wm.checkpoint("typing", { gesture: "t" });
    assert.equal(wm.undoLabel, "typing");
    wm.undo();
    assert.equal(wm.undoLabel, "Open window");
    replays(wm);
  });

  test("a checkpoint is its own step among other steps when it has no token", () => {
    const wm = make();
    wm.move("a", { x: 10 });
    wm.checkpoint("note");
    wm.undo();
    assert.equal(wm.getState().windows.a.placement.x, 10);
    assert.equal(wm.undoLabel, "Move window");
  });
});

describe("transactions and simulation", () => {
  test("a checkpoint alone in a transaction is one step", () => {
    const wm = make();
    const out = wm.transaction((tx) => {
      tx.checkpoint("tx step");
    }, { name: "Host edit" });
    assert.equal(out.ok, true);
    assert.equal(wm.undoLabel, "Host edit");
    wm.undo();
    assert.equal(wm.undoLabel, "Open window");
  });

  test("checkpoint with a move in a transaction is still one step", () => {
    const wm = make();
    wm.transaction((tx) => {
      tx.checkpoint("note");
      tx.move("a", { x: 50 });
    });
    wm.undo();
    assert.equal(wm.getState().windows.a.placement.x, 0);
    assert.equal(wm.undoLabel, "Open window");
    replays(wm);
  });

  test("simulate reports it as applied without recording anything", () => {
    const wm = make();
    const log = wm.log.length;
    const sim = wm.simulate((tx) => {
      assert.equal(tx.checkpoint("x").outcome, "applied");
    });
    assert.equal(sim.ok, true);
    assert.equal(wm.log.length, log);
    assert.equal(wm.simulate({ type: "history/checkpoint" }).outcome, "applied");
  });
});

// ------------------------------------------------------------------ review round
import { attachSync, attachPopouts, createDomRenderer, createSurfaceRegistry } from "../src/browser/index.mjs";
import { immediateScheduler } from "../src/browser/scheduler.mjs";
import { createBroadcastHub } from "./helpers/fake-broadcast.mjs";
import { createFakeWindow, createFakeDocument } from "./helpers/fake-dom.mjs";

const hostile = () => {
  const nullProto = Object.create(null);
  const throwing = { toString() { throw new Error("no strings"); } };
  const poisoned = new Proxy({}, { get() { throw new Error("no reads"); } });
  return [nullProto, throwing, poisoned, Symbol("s"), 7n, 5, "", "   ", "x".repeat(129), null, {}];
};

describe("label validation (a transaction name's rules)", () => {
  test("hostile and malformed labels are rejections with a safe detail, never exceptions", () => {
    for (const label of hostile()) {
      const out = update(createState(), { type: "history/checkpoint", label });
      assert.equal(out.ok, false);
      assert.equal(out.reason, "invalid-label");
      assert.equal(out.category, "invalid");
      assert.equal(typeof out.detail.labelType, "string");
      assert.doesNotThrow(() => JSON.stringify(out.detail));
    }
  });

  test("through batch, dispatch, checkpoint() and a transaction", () => {
    for (const label of hostile()) {
      assert.equal(batch(createState(), [{ type: "history/checkpoint", label }]).reason, "invalid-label");
      const wm = make();
      assert.equal(wm.dispatch({ type: "history/checkpoint", label }).reason, "invalid-label");
      assert.equal(wm.checkpoint(label).reason, "invalid-label");
      const tx = wm.transaction((m) => {
        m.checkpoint(label);
      });
      assert.equal(tx.ok, false);
      assert.equal(tx.reason, "invalid-label");
      assert.equal(wm.undoLabel, "Open window");
    }
  });

  test("128 characters is fine, a label with spaces around text is fine", () => {
    assert.equal(update(createState(), { type: "history/checkpoint", label: "x".repeat(128) }).outcome, "applied");
    assert.equal(update(createState(), { type: "history/checkpoint", label: " a b " }).outcome, "applied");
  });
});

describe("the forced state is private to the built-in handler", () => {
  const same = (state) => ({ state: { ...state }, events: [], effects: [] });
  test("an extension returning forced: true gets no step, in dispatch, batch and transaction", () => {
    const extensions = { "host/ping": (state) => ({ ...same(state), forced: true }), "history/checkpoint": (state) => ({ ...same(state), forced: true }) };
    for (const type of ["host/ping", "history/checkpoint"]) {
      const wm = createWindowManager({ history: true, extensions });
      wm.create({ id: "a" });
      const steps = wm.log.length;
      assert.equal(wm.dispatch({ type }).outcome, "unchanged", type);
      assert.equal(wm.log.length, steps);
      assert.equal(batch(wm.getState(), [{ type }], extensions).outcome, "unchanged", type);
      const tx = wm.transaction((m) => {
        m.dispatch({ type });
      });
      assert.equal(tx.outcome, "unchanged");
      assert.equal(wm.log.length, steps);
      assert.equal(wm.undoLabel, "Open window");
    }
  });

  test("the built-in checkpoint in a batch is applied", () => {
    assert.equal(batch(createState(), [{ type: "history/checkpoint", label: "a" }, { type: "history/checkpoint" }]).outcome, "applied");
  });
});

describe("labels inside a gesture", () => {
  test("a gesture of a checkpoint and a move is named by its commands in order", () => {
    const wm = make();
    wm.checkpoint("Drag note", { gesture: "g" });
    wm.move("a", { x: 10 }, { gesture: "g" });
    assert.equal(wm.undoLabel, "Drag note (+1 more)");
    const other = make();
    other.move("a", { x: 10 }, { gesture: "h" });
    other.checkpoint("Drag note", { gesture: "h" });
    assert.equal(other.undoLabel, "Move window (+1 more)");
  });
});

describe("history interplay", () => {
  test("a new checkpoint clears redo", () => {
    const wm = make();
    wm.checkpoint("one");
    wm.undo();
    assert.equal(wm.canRedo, true);
    wm.checkpoint("two");
    assert.equal(wm.canRedo, false);
    assert.equal(wm.redoLabel, null);
  });

  test("undo({ where }) and canUndoWhere match a checkpoint's command", () => {
    const wm = make();
    wm.checkpoint("note");
    wm.move("a", { x: 5 });
    const isCheckpoint = (commands) => commands.some((c) => c.type === "history/checkpoint");
    assert.equal(wm.canUndoWhere(isCheckpoint), true);
    wm.undo({ where: isCheckpoint });
    assert.equal(wm.canUndoWhere(isCheckpoint), false);
    assert.equal(wm.getState().windows.a.placement.x, 0);
    assert.equal(wm.canRedo, true);
    replays(wm);
  });

  test("a checkpoint with another window's work while a session is open: the session stays one step", () => {
    const wm = make();
    const s = wm.beginEdit("a", { label: "Nudge" });
    s.update({ dx: 10, dy: 0 });
    wm.checkpoint("note");
    assert.equal(s.commit().ok, true);
    replays(wm);
    assert.equal(wm.undoLabel, "Nudge");
    wm.undo();
    assert.equal(wm.undoLabel, "note");
    assert.equal(wm.getState().windows.a.placement.x, 0);
    wm.undo();
    assert.equal(wm.undoLabel, "Open window");
  });

  test("a cancelled session leaves the checkpoint as the only step", () => {
    const wm = make();
    const s = wm.beginEdit("a", { label: "Nudge" });
    s.update({ dx: 10, dy: 0 });
    wm.checkpoint("note");
    s.cancel();
    replays(wm);
    assert.equal(wm.undoLabel, "note");
    assert.equal(wm.getState().windows.a.placement.x, 0);
    wm.undo();
    assert.equal(wm.undoLabel, "Open window");
  });

  test("a checkpoint carrying the session's own token does not break the session", () => {
    const wm = make();
    const s = wm.beginEdit("a", { label: "Nudge" });
    s.update({ dx: 10, dy: 0 });
    wm.checkpoint("note", { gesture: s.id });
    assert.equal(s.commit().ok, true);
    replays(wm);
    assert.equal(wm.getState().windows.a.placement.x, 10);
    wm.undo();
    assert.equal(wm.getState().windows.a.placement.x, 0);
    assert.equal(wm.undoLabel, "Open window");
  });
});

describe("sync and popouts", () => {
  test("a checkpoint reaches peers as an equal state; the follower records no checkpoint step of its own", () => {
    const hub = createBroadcastHub();
    const mk = (id) => {
      const wm = createWindowManager({ state: createState(), history: true });
      attachSync({ wm, channel: new hub.BroadcastChannel("wa"), id, schedule: immediateScheduler });
      return wm;
    };
    const a = mk("a");
    const b = mk("b");
    hub.deliver();
    a.create({ id: "w" });
    hub.deliver();
    const before = b.log.length;
    const bLabel = b.undoLabel;
    a.checkpoint("note");
    hub.deliver();
    assert.equal(a.undoLabel, "note");
    assert.deepEqual(strip(b.getState()), strip(a.getState()));
    assert.equal(b.log.some((c) => c.type === "history/checkpoint"), false);
    assert.notEqual(b.undoLabel, "note");
    assert.ok(b.log.length >= before);
    void bLabel;
  });

  test("popouts ignores a checkpoint", () => {
    const doc = createFakeDocument();
    const root = doc.createElement("div");
    doc.body.append(root);
    const renderer = createDomRenderer({ root, surfaceFor: createSurfaceRegistry(), document: doc, anchorFallback: false });
    const wm = createWindowManager({ renderer, history: true });
    wm.create({ id: "a" });
    const opened = [];
    const popouts = attachPopouts({ wm, renderer, open: (...args) => (opened.push(args), createFakeWindow()) });
    wm.checkpoint("note");
    assert.equal(opened.length, 0);
    assert.equal(wm.undoLabel, "note");
    assert.equal(popouts.isPoppedOut("a"), false);
  });
});
