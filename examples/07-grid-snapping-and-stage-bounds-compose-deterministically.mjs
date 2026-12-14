// Hosts combine grid snapping, linked windows and visibility rules without fighting over the move and resize handlers:
// ordered geometry policies, weighted preferences versus required restrictions, atomic multi-window results, dry runs
// and replay. The core knows nothing about any solver; a policy is a plain object.
import assert from "node:assert/strict";
import { createWindowManager, createState, createGestureIntent, replay } from "@johnhenry/window-algebra";

const STAGE = { width: 600, height: 400 };

const policies = [
  // A preference: snap every number to a 20 px grid. Weight 1 (the default); it can be bypassed per command.
  { name: "grid", prefer: (r) => Object.fromEntries(Object.entries(r).map(([field, value]) => [field, Math.round(value / 20) * 20])) },
  // A requirement: the window stays on the stage. It is repaired by `constrain` and re-checked on the final rect.
  {
    name: "stage-bounds",
    kind: "requirement",
    constrain: (r) => ({ x: Math.min(Math.max(r.x, 0), STAGE.width - r.width), y: Math.min(Math.max(r.y, 0), STAGE.height - r.height) }),
  },
  // A linked window: `b` keeps 10 px to the right of `a`, edited atomically with it.
  { name: "link-b", prefer: () => null, companions: (r, ctx) => (ctx.id === "a" ? { b: { x: r.x + r.width + 10, y: r.y } } : null) },
];

const wm = createWindowManager({ history: true, policies, state: createState({ layout: { type: "floating" } }) });
wm.create({ id: "a", mode: "floating", placement: { x: 100, y: 100, width: 120, height: 80 } });
wm.create({ id: "b", mode: "floating", placement: { x: 240, y: 100, width: 100, height: 100 } });
const at = (id) => wm.getState().windows[id].placement;

// A dry run says what would happen, with the same policies, and changes nothing.
const dry = wm.simulate({ type: "window/move", id: "a", x: 143, y: 57 });
assert.equal(at("a").x, 100);
assert.equal(dry.outcome, "adjusted"); // the grid changed what was asked

// The commit is the same pure result: a on the grid, b following it, one undo step.
const out = wm.move("a", { x: 143, y: 57 });
assert.deepEqual(out.state, dry.state);
assert.deepEqual([at("a").x, at("a").y, at("b").x, at("b").y], [140, 60, 270, 60]);
assert.deepEqual(out.edits.map((e) => [e.path, e.requested, e.accepted]).slice(0, 2), [["a.x", 143, 140], ["a.y", 57, 60]]);

// A preference cannot beat a requirement: the grid wants x = 600 but the window must stay on the stage.
const edge = wm.move("a", { x: 590 });
assert.equal(at("a").x, 480);
assert.deepEqual(edge.policies.suppressed.find((s) => s.name === "grid"), { name: "grid", kind: "preference", reason: "overridden", fields: ["x"], by: "stage-bounds" });
// ...and `bypass` only skips preferences.
wm.dispatch({ type: "window/move", id: "a", x: 143, bypass: true });
assert.equal(at("a").x, 143);
assert.equal(wm.dispatch({ type: "window/move", id: "a", x: 9999, bypass: ["stage-bounds"] }).policies.refusedBypass[0], "stage-bounds");

// A gesture carries its intent; the log keeps one entry and replays (pass the manager's extensions).
const gesture = "drag-1";
const origin = { ...at("a") };
["start", "update", "commit"].forEach((phase, i) => {
  wm.dispatch({ type: "window/move", id: "a", x: 20 + i * 11, y: 30, gesture, intent: createGestureIntent({ id: gesture, kind: "move", phase, origin }) });
});
assert.deepEqual(replay(wm.origin, wm.log, wm.extensions), wm.getState());
wm.undo();
assert.equal(at("a").x, origin.x); // the whole gesture was one undo step
console.log("07 ok: grid snapping (preference) and stage bounds (requirement) compose; companions, dry runs and replay agree");
