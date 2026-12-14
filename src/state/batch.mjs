/**
 * Atomic multi-command application. A batch runs each command against the state the previous one produced
 * (staged state), so every command is validated in context. If any command is rejected the whole batch is:
 * the original state comes back, intermediate effects are discarded, and `failed` names the command.
 * On success it is one result: events in order, effects deduplicated (one render), `steps` for provenance.
 */
import { update } from "./update.mjs";
import { same } from "./diff.mjs";
import { mergeEffects, isRejection, summarize } from "./outcome.mjs";

/**
 * A staged run over `base`. `run(state, command)` returns one finished result (`finish`/`reject`); `apply`
 * records it and, when accepted, makes its state the staged state. `finish()` builds the combined result.
 * The manager drives this from a callback (which may keep going after a rejection); `batch` stops at the first.
 */
export const createStaging = (base, run, options = {}) => {
  let current = base;
  let failed;
  const entries = [];
  return {
    get state() {
      return current;
    },
    get failed() {
      return failed;
    },
    get steps() {
      return entries.length;
    },
    apply(command) {
      const before = current;
      const result = run(before, command);
      if (result.ok) current = result.state;
      const index = entries.length;
      entries.push({ index, command, result, before, after: current });
      if (!result.ok && !failed) failed = { index, command, reason: result.reason, category: result.category, ...(result.detail === undefined ? {} : { detail: result.detail }) };
      return result;
    },
    /** The commands that changed the staged state, in order (what a replay of the log needs). */
    get changed() {
      return entries.filter((entry) => entry.result.ok && entry.before !== entry.after).map((entry) => entry.command);
    },
    finish() {
      const steps = entries.map(({ index, command, result }) => ({
        index,
        command,
        ok: result.ok,
        outcome: result.outcome,
        ...(result.ok ? { edits: result.edits } : { reason: result.reason, category: result.category, ...(result.detail === undefined ? {} : { detail: result.detail }) }),
        ...(result.policies === undefined ? {} : { policies: result.policies }),
      }));
      let result;
      if (failed) {
        const events = entries[failed.index].result.events.filter(isRejection);
        result = { ok: false, outcome: "rejected", state: base, events, effects: [], reason: failed.reason, category: failed.category, ...(failed.detail === undefined ? {} : { detail: failed.detail }), failed, steps };
      } else {
        // A history checkpoint keeps its new state object though it equals the old one (see `finish`).
        const state = current === base || (!entries.some((entry) => entry.result.ok && entry.command?.type === "history/checkpoint") && same(base, current)) ? base : current;
        const edits = entries.flatMap((entry) => entry.result.edits);
        const outcome = steps.some((step) => step.outcome === "adjusted") ? "adjusted" : state === base ? "unchanged" : "applied";
        result = {
          ok: true,
          outcome,
          state,
          events: entries.flatMap((entry) => entry.result.events),
          effects: mergeEffects(entries.flatMap((entry) => entry.result.effects)),
          edits,
          steps,
        };
      }
      if (options.context) result.change = summarize(base, entries, result.state, !result.ok);
      return result;
    },
  };
};

/**
 * `batch(state, commands, extensions?, { context? })`: apply the commands in order, all or nothing.
 * Pure. Never throws for a bad command (that is a rejection); a non-array `commands` is a `TypeError`.
 */
export const batch = (state, commands, extensions, options) => {
  if (!Array.isArray(commands)) throw new TypeError("batch(state, commands): commands must be an array of commands.");
  const staging = createStaging(state, (current, command) => update(current, command, extensions), options);
  for (const command of commands) if (!staging.apply(command).ok) break;
  return staging.finish();
};
