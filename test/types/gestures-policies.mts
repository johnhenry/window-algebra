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
// @ts-expect-error a gesture phase is one of four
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
