import { createWindowManager, createState, update, batch } from "../../src/index.mjs";
import type { UpdateResult, BatchResult, Succeeded, Rejected, EditOutcome, StagedManager } from "../../src/index.mjs";

const wm = createWindowManager({ history: true });
const out: UpdateResult = wm.move("a", { x: 1 });
if (out.ok) {
  const outcome: EditOutcome = out.outcome;
  const first = out.edits[0]?.requested;
  void outcome;
  void first;
  // @ts-expect-error a success has no reason
  out.reason;
} else {
  const reason: string = out.reason;
  const rejected: Rejected = out;
  const o: "rejected" = out.outcome;
  void reason;
  void rejected;
  void o;
  // @ts-expect-error there is no `code` field
  out.code;
}

const result: BatchResult = wm.transaction((m: StagedManager) => {
  m.move("a", { x: 1 });
  m.edit("b", { width: 5 });
  // @ts-expect-error history is not available in a staged manager
  m.undo();
  // @ts-expect-error nesting is not available
  m.transaction(() => {});
}, { name: "Tidy", context: true });
if (!result.ok) {
  const index: number = result.failed.index;
  void index;
} else {
  const s: Succeeded = result;
  void s;
}
const sim: BatchResult = wm.simulate((m) => m.close("a"));
const single: UpdateResult = wm.simulate({ type: "window/blur" }, undefined, { context: true });
const label: string | null = wm.undoLabel;
// @ts-expect-error an unknown option
wm.transaction(() => {}, { nope: 1 });
const b: BatchResult = batch(createState(), [{ type: "window/blur" }]);
const u: UpdateResult = update(createState(), { type: "window/blur" }, undefined, { context: true });
if (u.change) u.change.context.requested.map((id: string) => id);
wm.batch([{ type: "window/blur" }], { name: "x" });
void [result, sim, single, label, b];

// @ts-expect-error an async callback is a type error
wm.transaction(async () => {});
// @ts-expect-error a promise-returning callback too
wm.simulate(() => Promise.resolve(1));
wm.transaction((m) => m.move("a", { x: 1 }));
const cat: "invalid" | "missing" | "conflict" | "failed" | undefined = out.ok ? undefined : out.category;
// @ts-expect-error the category set is closed
const bad: "policy" = out.ok ? "policy" : out.category;
void [cat, bad];

// history/checkpoint (#44): on the manager and on the staged manager; the label is a string.
const checkpointed: UpdateResult = wm.checkpoint("Edit text", { gesture: "g" });
wm.checkpoint();
wm.transaction((m) => m.checkpoint("note"));
update(createState(), { type: "history/checkpoint", label: "x" });
// @ts-expect-error the label is a string
wm.checkpoint(7);
// @ts-expect-error a checkpoint command takes no other payload
update(createState(), { type: "history/checkpoint", id: "a" });
void checkpointed;
