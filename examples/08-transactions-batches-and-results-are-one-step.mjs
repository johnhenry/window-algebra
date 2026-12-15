// Every command returns one result shape (ok, outcome, edits). A transaction runs a callback on a staged manager and
// commits it as one undo step, one render and one notification, or keeps nothing. A dry run (simulate) never commits.
import assert from "node:assert/strict";
import { createWindowManager, createState, batch, replay } from "@johnhenry/window-algebra";

const wm = createWindowManager({ history: true, state: createState({ layout: { type: "floating" } }) });
wm.create({ id: "left", mode: "floating", placement: { x: 0, y: 0, width: 300, height: 200 }, constraints: { maxWidth: 350 } });
wm.create({ id: "right", mode: "floating", placement: { x: 320, y: 0, width: 300, height: 200 } });
const at = (id) => wm.getState().windows[id].placement;

// Branch on `ok`, then `outcome`. A size past the window's limit is accepted but adjusted, and `edits` says by how much.
const clamped = wm.resize("left", { width: 9999 });
assert.equal(clamped.ok, true);
assert.equal(clamped.outcome, "adjusted");
assert.deepEqual(clamped.edits, [{ path: "left.width", id: "left", field: "width", requested: 9999, accepted: 350 }]);
assert.equal(wm.focus("right").outcome, "unchanged"); // "right" was created last, so it already has focus
const missing = wm.resize("ghost", { width: 10 });
assert.deepEqual([missing.ok, missing.outcome, missing.reason, missing.category], [false, "rejected", "unknown-window", "missing"]);

// A transaction: two edits, one undo step, one notification.
const seen = [];
const stop = wm.subscribe((_state, _events, command) => seen.push(command.type));
const depth = () => wm.log.length;
const before = depth();
const out = wm.transaction((tx) => {
  tx.resize("left", { width: 200 });
  tx.edit("right", { x: 220, width: 380 });
}, { name: "Resize pair" });
assert.equal(out.ok, true);
assert.deepEqual(seen, ["transaction"]); // subscribers hear one command
stop();
assert.equal(wm.undoLabel, "Resize pair");
assert.equal(depth() - before, 2); // the log keeps the commands individually
assert.deepEqual([at("left").width, at("right").x, at("right").width], [200, 220, 380]);
wm.undo();
assert.deepEqual([at("left").width, at("right").x, at("right").width], [350, 320, 300]); // both halves went back together

// A rejected step rolls the whole transaction back and names the step that failed.
const failed = wm.transaction((tx) => {
  tx.move("left", { x: 50 });
  tx.move("ghost", { x: 1 });
});
assert.equal(failed.ok, false);
assert.equal(failed.reason, "unknown-window");
assert.equal(failed.failed.index, 1);
assert.equal(at("left").x, 0); // the first step was not kept

// simulate(fn) is the same callback with nothing committed.
const dry = wm.simulate((tx) => {
  tx.move("left", { x: 123 });
});
assert.equal(dry.ok, true);
assert.equal(dry.state.windows.left.placement.x, 123);
assert.equal(at("left").x, 0);

// batch: the pure version over a state value stops at the first rejection.
const state = wm.getState();
const ok = batch(state, [
  { type: "window/move", id: "left", x: 10 },
  { type: "window/move", id: "right", x: 400 },
]);
assert.equal(ok.ok, true);
assert.equal(ok.state.windows.right.placement.x, 400);
const bad = batch(state, [
  { type: "window/move", id: "left", x: 10 },
  { type: "window/move", id: "ghost", x: 1 },
]);
assert.equal(bad.ok, false);
assert.equal(bad.state, state); // nothing kept

// The log still replays to the live state.
assert.deepEqual(replay(wm.origin, wm.log, wm.extensions), wm.getState());
console.log("08 ok: results carry ok/outcome/edits; a transaction is one undo step; a failed one keeps nothing; simulate and batch agree");
