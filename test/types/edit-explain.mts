import { createWindowManager, createGeometryPipeline, explainWindow, explainCommand, inspectWindow, proposeEdit, REASON_CODES, EXPLAIN_TOPICS, MAX_COMPANION_DEPTH } from "../../src/index.mjs";
import type { EditSession, RejectedEditSession, EditResult, EditSummary, WindowInspection, WindowExplanation, CommandExplanation, Reason, GeometryPolicy } from "../../src/index.mjs";

const link: GeometryPolicy = { name: "link", prefer: () => null, companions: (rect, ctx) => (ctx.companion ? { next: { x: (rect.x ?? 0) + ctx.companion.depth + ctx.companion.path.length } } : null) };
const wm = createWindowManager({ policies: [link], companionDepth: 3, history: true });
createGeometryPipeline([link], { companionDepth: MAX_COMPANION_DEPTH });

// edit sessions
const session = wm.beginEdit("a", { kind: "resize", edge: "se", label: "Resize", axis: null, aspect: true, center: false, bypass: ["grid"], source: "keyboard" });
if (session.ok) {
  const done: EditResult = session.update({ dx: 5, dy: 2 }, { aspect: 2 });
  session.update({ x: 4, width: 20 });
  const committed = session.commit({ dx: 1, dy: 1 });
  if (committed.ok) {
    const summary: EditSummary | undefined = committed.summary;
    void summary?.updates;
  } else {
    void committed.cancelled;
  }
  const status: "open" | "committed" | "cancelled" | "superseded" | "target-removed" = session.status;
  void status;
  void done;
  session.cancel();
  session[Symbol.dispose]();
} else {
  const rejected: RejectedEditSession = session;
  void rejected.reason;
  const again = rejected.update({ dx: 1 });
  void again.category;
}
{
  using s = wm.beginEdit("a");
  void s.status;
}
// @ts-expect-error a session kind is move or resize
wm.beginEdit("a", { kind: "drag" });
// @ts-expect-error an axis is x or y
wm.beginEdit("a", { axis: "z" });
// @ts-expect-error an update takes numbers
(wm.beginEdit("a") as EditSession).update({ dx: "5" });
// @ts-expect-error the label is a string
wm.beginEdit("a", { label: 3 });

// inspect and explain
const info = wm.inspect("a");
if (info.ok) {
  const inspection: WindowInspection = info;
  void inspection.geometry.measured;
  if (!inspection.geometry.measured.ok && inspection.geometry.measured.reason === "stale") void inspection.geometry.measured.previous;
  void inspection.limits.sources.maxWidth;
  void inspection.focus.canFocus;
} else void info.reason;
const everything = wm.explain("a");
if (everything.ok) {
  const e: WindowExplanation = everything;
  const reasons: Reason[] = e.geometry.reasons;
  void reasons[0]?.code;
  void e.rules.limiting;
}
const focus = wm.explain("a", { topic: "focus" });
if (focus.ok) void focus.canFocus;
const rules = explainWindow(wm.state, "a", { topic: "rules" });
if (rules.ok) void rules.overridden[0]?.by;
// @ts-expect-error not a topic
wm.explain("a", { topic: "weather" });
const plan: CommandExplanation = wm.explainCommand({ type: "window/focus", id: "a" });
void plan.because[0]?.effect;
void explainCommand(wm.state, { type: "window/move", id: "a", x: 1 }).available;
void inspectWindow(wm.state, "a", { stale: true });
void REASON_CODES.includes("visible");
void EXPLAIN_TOPICS[0];
const proposal = proposeEdit({ kind: "move", origin: { x: 1, y: 2 }, raw: { delta: { dx: 1, dy: 1 } } });
if (proposal.ok) void proposal.patch.x;
// @ts-expect-error a staged manager has no beginEdit
wm.transaction((staged) => staged.beginEdit("a"));
