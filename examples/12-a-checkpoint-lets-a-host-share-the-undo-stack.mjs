// A host often has changes window-algebra does not hold (a text edit, an agent step) but wants on the same undo stack.
// `wm.checkpoint(label)` records one undo step with no change to the state (since 0.3.1); the host pairs its own action
// with the step by listening, because window-algebra never runs or knows the host's action.
import assert from "node:assert/strict";
import { createWindowManager, createState, replay } from "@johnhenry/window-algebra";

const wm = createWindowManager({ history: true, state: createState({ layout: { type: "floating" } }) });
wm.create({ id: "note", mode: "floating", placement: { x: 0, y: 0, width: 200, height: 100 } });

let text = "";
const done = []; // the host's own undo actions, one per checkpoint
const edit = (label, next) => {
  const previous = text;
  text = next;
  assert.equal(wm.checkpoint(label).ok, true); // one undo step for what the host just did
  done.push({ label, undo: () => (text = previous), redo: () => (text = next) });
};
const ran = [];
wm.subscribe((_state, events) => {
  for (const event of events) if (event.type === "history/changed") ran.push(event);
});

edit("Type hello", "hello");
wm.move("note", { x: 40 });
edit("Type hello world", "hello world");
assert.equal(wm.undoLabel, "Type hello world");
assert.deepEqual(wm.log.map((c) => c.type), ["window/create", "history/checkpoint", "window/move", "history/checkpoint"]);

// Undo walks the last three steps, layout and host edits alike; the host runs the action that matches wm.undoLabel.
const stack = [...done];
const undoOnce = () => {
  const label = wm.undoLabel;
  wm.undo();
  const host = stack.at(-1);
  if (host?.label === label) stack.pop().undo();
  return label;
};
assert.equal(undoOnce(), "Type hello world");
assert.equal(text, "hello");
assert.equal(undoOnce(), "Move window");
assert.equal(wm.getState().windows.note.placement.x, 0);
assert.equal(undoOnce(), "Type hello");
assert.equal(text, "");
assert.ok(ran.length >= 3);

// A checkpoint is logged and replays to an equal state.
wm.redo();
assert.deepEqual(replay(wm.origin, wm.log, wm.extensions), wm.getState());
console.log("12 ok: a checkpoint is one undo step with equal state; the host pairs its own action by label");
