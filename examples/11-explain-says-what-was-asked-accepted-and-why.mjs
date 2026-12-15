// `@johnhenry/window-algebra/explain` is opt-in: pass it to createWindowManager and the manager can inspect a window,
// explain a topic in coded reasons, and dry-run a command with the reasons attached. Reasons come from facts in the
// state, a dry run or the pipeline's own report, never from guessing why you did something.
import assert from "node:assert/strict";
import { createWindowManager, createState } from "@johnhenry/window-algebra";
import * as explain from "@johnhenry/window-algebra/explain";

// Without the module the methods exist but say how to install it.
const plain = createWindowManager();
assert.throws(() => plain.inspect("x"), TypeError);

const wm = createWindowManager({ explain, state: createState({ layout: { type: "floating" } }) });
wm.create({ id: "editor", mode: "floating", placement: { x: 0, y: 0, width: 300, height: 200 }, constraints: { maxWidth: 400 } });
wm.resize("editor", { width: 5000 });

// Requested, accepted, measured: three different things, kept apart. There is no DOM here, so nothing is measured.
const geometry = wm.inspect("editor").geometry;
assert.equal(geometry.requested.fields.width, 5000);
assert.equal(geometry.accepted.width, 400);
assert.deepEqual(geometry.measured, { ok: false, reason: "unmeasured", category: "missing" });

// Why: coded reasons per topic, and words for them from describeReason (or your own table).
const reasons = wm.explain("editor", { topic: "geometry" }).reasons;
assert.ok(reasons.some((r) => r.reason === "max-width" && r.limiting === true));
assert.ok(reasons.some((r) => r.reason === "adjusted" && r.requested === 5000 && r.accepted === 400));
assert.equal(explain.describeReason(reasons.find((r) => r.reason === "max-width")), "It cannot be wider than 400px.");

// Before dispatching: a real dry run. `available` is exactly whether dispatch would accept it.
const ask = wm.explainCommand({ type: "window/resize", id: "editor", width: 5000 });
assert.equal(ask.available, true);
assert.equal(ask.wouldBe.outcome, "adjusted");
assert.ok(ask.because.some((r) => r.reason === "size-limit"));
const ghost = wm.explainCommand({ type: "window/focus", id: "ghost" });
assert.deepEqual([ghost.available, ghost.wouldBe.reason, ghost.because[0].reason], [false, "unknown-window", "unknown-window"]);

// A dry run changes nothing.
assert.equal(wm.getState().windows.editor.placement.width, 400);
console.log("11 ok: inspect separates requested, accepted and measured; explain gives coded reasons; explainCommand is a dry run with the why");
