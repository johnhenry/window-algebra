import { createWindowManager, createState, update, batch, createGeometryPipeline, createGestureIntent, validIntent } from "../../src/index.mjs";
import type { GestureIntent, GeometryPolicy, PreferencePolicy, RequirementPolicy, PolicyReport, PolicyContext, Command } from "../../src/index.mjs";

const grid: PreferencePolicy = {
  name: "grid",
  weight: 2,
  prefer: (rect, ctx) => ({ x: Math.round((rect.x ?? 0) / 20) * 20, y: ctx.kind === "move" ? 0 : undefined }),
};
const bounds: RequirementPolicy = {
  name: "bounds",
  kind: "requirement",
  constrain: (rect) => ({ x: Math.max(0, rect.x ?? 0) }),
  check: (rect, ctx: PolicyContext) => ({ ok: (rect.x ?? 0) >= 0, reason: "outside", detail: { id: ctx.id } }),
  companions: (rect) => ({ other: { x: (rect.x ?? 0) + 10 } }),
};
const policies: GeometryPolicy[] = [grid, bounds];

const wm = createWindowManager({ policies });
const described: string[] = wm.policies.map((p) => p.name);
void described;

const intent: GestureIntent = createGestureIntent({ id: "g", kind: "resize", phase: "update", edge: "se", origin: { x: 0 }, source: "touch" });
wm.dispatch({ type: "window/resize", id: "a", width: 10, intent, bypass: ["grid"], gesture: "g" });
wm.dispatch({ type: "window/move", id: "a", x: 1, bypass: true });
// A cancel can restore the windows a policy moved along with the dragged one; the built-in magnet takes edges to snap onto.
wm.dispatch({ type: "window/move", id: "a", x: 1, restore: { b: { x: 5, width: 10 } }, intent: { kind: "move", phase: "cancel" } });
wm.dispatch({ type: "window/move", id: "a", x: 1, magnet: { distance: 8, targets: [{ x: 0, y: 0, width: 10, height: 10 }] } });
const pinch: GestureIntent = { kind: "resize", phase: "restore", edge: "pinch", origin: { x: 1, y: 2, width: 3, height: 4 }, source: "touch" };
void pinch;
// @ts-expect-error an intent's origin is a placement
const badOrigin: GestureIntent = { kind: "move", phase: "start", origin: { x: true } };
void badOrigin;
// @ts-expect-error a magnet needs its targets
wm.dispatch({ type: "window/move", id: "a", magnet: { distance: 8 } });
// @ts-expect-error a gesture phase is one of five
const bad: GestureIntent = { kind: "move", phase: "later" };
void bad;
// @ts-expect-error a preference needs prefer()
const noPrefer: PreferencePolicy = { name: "x" };
void noPrefer;
// @ts-expect-error a window/focus command has no intent
const focus: Command = { type: "window/focus", id: "a", intent };
void focus;

const pipeline = createGeometryPipeline(policies);
const out = update(createState(), { type: "window/move", id: "a", x: 3 }, pipeline.extensions);
const report: PolicyReport | undefined = out.policies;
void report?.effective[0]?.fields;
void report?.suppressed[0]?.reason;
const run = batch(createState(), [{ type: "window/move", id: "a", x: 3 }], pipeline.extensions);
void run.steps[0]?.policies;
if (!out.ok) void out.detail;
void validIntent(intent);

// A policy reads a read-only view: the state and the command it is handed cannot be written to.
const reader: PreferencePolicy = {
  name: "reader",
  prefer: (_rect, ctx) => {
    void ctx.state.windows;
    // @ts-expect-error the command a policy sees is read-only
    ctx.command.type = "window/focus";
    return null;
  },
};
void reader;
