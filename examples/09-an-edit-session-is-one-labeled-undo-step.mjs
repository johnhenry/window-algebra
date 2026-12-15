// A custom grip, a keyboard shortcut or a script gets what a pointer drag gets: an intent on every command, the geometry
// policies, partial edits and one undo step. `beginEdit` returns a session with update, commit, cancel and disposal.
import assert from "node:assert/strict";
import { createWindowManager, createState, replay } from "@johnhenry/window-algebra";

const seenIntents = [];
const watcher = { name: "watch", prefer: (rect, ctx) => (seenIntents.push([ctx.intent.kind, ctx.intent.phase, ctx.intent.edge, ctx.intent.source]), null) };
const wm = createWindowManager({ history: true, policies: [watcher], state: createState({ layout: { type: "floating" } }) });
wm.create({ id: "editor", mode: "floating", placement: { x: 100, y: 100, width: 400, height: 300 } });
wm.create({ id: "other", mode: "floating", placement: { x: 600, y: 100, width: 100, height: 100 } });
const at = (id) => wm.getState().windows[id].placement;
const steps = () => wm.log.length;

// A resize from the south-east grip. Displacements are totals since the session began, so a late update replaces an early one.
{
  using edit = wm.beginEdit("editor", { kind: "resize", edge: "se", label: "Resize editor" });
  assert.equal(edit.ok, true);
  edit.update({ dx: 50, dy: 20 });
  edit.update({ dx: 120, dy: 60 });
  assert.deepEqual([at("editor").width, at("editor").height], [520, 360]);
  const done = edit.commit();
  assert.equal(done.ok, true);
  assert.equal(done.summary.updates >= 2, true);
}
assert.deepEqual(seenIntents[0], ["resize", "start", "se", "programmatic"]); // the policies saw an intent, like a pointer drag
assert.equal(wm.undoLabel, "Resize editor");
wm.undo();
assert.deepEqual([at("editor").width, at("editor").height], [400, 300]); // the whole session was one step
wm.redo();

// A session left without commit is cancelled: the window goes back and no step is recorded.
const before = steps();
{
  using edit = wm.beginEdit("editor", { kind: "move" });
  edit.update({ dx: 300, dy: 300 });
  assert.equal(at("editor").x, 400);
}
assert.equal(at("editor").x, 100);
assert.equal(steps(), before);

// Modifiers apply per update: `aspect` keeps the starting ratio, `axis` locks a coordinate.
{
  const edit = wm.beginEdit("editor", { kind: "resize", edge: "e", aspect: true });
  edit.update({ dx: 104 });
  const p = at("editor");
  assert.equal(Math.round((p.width / p.height) * 100) / 100, Math.round((520 / 360) * 100) / 100);
  edit.cancel();
}

// One session at a time; a refused one is a closed session carrying the reason.
const first = wm.beginEdit("editor", { kind: "move" });
const second = wm.beginEdit("other", { kind: "move" });
assert.equal(second.ok, false);
assert.equal(second.reason, "edit-in-progress");
first.cancel();

// A keyboard-style one-shot: a labeled step per key press.
wm.beginEdit("editor", { kind: "move", source: "keyboard", label: "Nudge editor" }).commit({ dx: 10, dy: 0 });
assert.equal(wm.undoLabel, "Nudge editor");

assert.deepEqual(replay(wm.origin, wm.log, wm.extensions), wm.getState());
console.log("09 ok: an edit session carries intent through the policies, commits as one labeled step, cancels cleanly, and replays");
