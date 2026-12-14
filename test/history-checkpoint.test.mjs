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
