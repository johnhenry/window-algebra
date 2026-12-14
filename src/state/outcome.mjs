/**
 * Result contract shared by `update`, `batch` and the manager: `{ ok, outcome, state, events, effects }`.
 *
 * - `outcome` is `applied`, `adjusted` (accepted, but a requested value was changed), `unchanged` or
 *   `rejected`; `ok` is `outcome !== "rejected"`.
 * - A rejection carries `reason` (the stable, specific machine code) and `category` (a coarse class).
 * - An accepted result carries `edits`: `{ path, requested, accepted }` per geometry value asked for.
 * - `change` (opt-in) is the typed summary: a `diffStates` diff plus requested/adjusted/affected windows
 *   and which command touched what.
 *
 * Pure: no DOM, timers or randomness.
 */
import { diffStates, same } from "./diff.mjs";

const MISSING = new Set(["unknown-window", "unknown-parent", "unknown-workspace", "unknown-output", "unknown-split", "foreign-reference", "unknown-rule"]);
const INVALID = new Set(["future-extension-version", "limit-exceeded", "unknown-layer", "unknown-layout", "unknown-mode", "unknown-role", "unknown-status", "unknown-zone", "unknown-command"]);
/** The closed set of failure categories (shared with Constrain). */
export const CATEGORIES = Object.freeze(["invalid", "missing", "conflict", "failed"]);

/**
 * The failure category for a rejection `reason`: `invalid` (malformed input), `missing` (names something that does not
 * exist), `conflict` (well formed but refused: duplicates and policy), `failed` (an extension threw). An event's own
 * `category` is honoured only when it is one of these four; anything unknown is `conflict`.
 */
export const failureCategory = (reason, explicit) => {
  if (CATEGORIES.includes(explicit)) return explicit;
  if (typeof reason !== "string") return "conflict";
  if (reason === "handler-threw") return "failed";
  if (reason === "duplicate-id") return "conflict";
  if (MISSING.has(reason)) return "missing";
  if (INVALID.has(reason) || /^(invalid|missing)-/.test(reason)) return "invalid";
  return "conflict";
};

/**
 * Marks a handler result (`out[FORCE] = true`) that must keep its new state object though it equals the old one:
 * only the built-in `history/checkpoint` handler sets it. Module-private (not exported from the package), so an
 * extension handler cannot ask for a step this way. `forcedResults` remembers the finished results (for `batch`).
 */
export const FORCE = Symbol("window-algebra.force");
export const forcedResults = new WeakSet();

export const isRejection = (event) => event?.type === "command/rejected";

/** Keep the last effect of each type (one render, the final focus). Used inside one command. */
export const dedupeEffects = (effects) => {
  const seen = new Set();
  const out = [];
  for (let i = effects.length - 1; i >= 0; i--) {
    const key = effects[i].type;
    if (seen.has(key)) continue;
    seen.add(key);
    out.unshift(effects[i]);
  }
  return out;
};

/** Across the steps of a batch only `render` and `focus` collapse (one render, the final focus); custom effects all stay. */
export const mergeEffects = (effects) => {
  const last = new Map();
  effects.forEach((effect, i) => {
    if (effect.type === "render" || effect.type === "focus") last.set(effect.type, i);
  });
  return effects.filter((effect, i) => (effect.type !== "render" && effect.type !== "focus") || last.get(effect.type) === i);
};

const isAdjusted = (edit) => !Object.is(edit.requested, edit.accepted);

/** One edit: what was asked for and what was accepted, for `field` of window `id`. */
/** `path` is `"<id>.<field>"`; `id` and `field` are always set by the core. Ids may contain dots, so the field is the part after the LAST dot. */
export const edit = (id, field, requested, accepted) => ({ path: `${id}.${field}`, id, field, requested, accepted });

const idOf = (e) => e.id ?? (typeof e.path === "string" && e.path.includes(".") ? e.path.slice(0, e.path.lastIndexOf(".")) : undefined);

const idsOf = (command, before, after) => {
  const out = [];
  for (const key of ["id", "target"]) {
    const value = command?.[key];
    if (typeof value === "string" && (Object.hasOwn(before.windows, value) || Object.hasOwn(after.windows, value)) && !out.includes(value)) out.push(value);
  }
  return out;
};

const touched = (diff) => [...diff.windows.added, ...diff.windows.removed, ...Object.keys(diff.windows.changed)];
const sorted = (set) => [...set].sort();

/**
 * The typed change summary for one or more steps (`{ command, result, before, after }`).
 * `requested`: windows a command names (`id`, `target`). `adjusted`: windows whose accepted geometry
 * differs from the request. `affected`: windows that changed without being named. `steps` is the
 * provenance: per command, what it named and what it touched; `provenance` inverts that per window.
 */
export const summarize = (before, entries, after, rolledBack = false) => {
  const diff = diffStates(before, after);
  if (rolledBack) {
    // A failed batch kept nothing: say what was asked, claim no effects.
    const named = new Set(entries.flatMap((entry) => idsOf(entry.command, entry.before, entry.after)));
    const steps = entries.map((entry) => ({ index: entry.index, type: entry.command?.type, requested: idsOf(entry.command, entry.before, entry.after), affected: [] }));
    return { diff, context: { requested: sorted(named), adjusted: [], affected: [], steps, provenance: {}, rolledBack: true } };
  }
  const requested = new Set();
  const adjusted = new Set();
  const steps = [];
  const provenance = {};
  for (const entry of entries) {
    const named = idsOf(entry.command, entry.before, entry.after);
    const stepDiff = entry.before === entry.after ? null : diffStates(entry.before, entry.after);
    const touchedIds = stepDiff ? touched(stepDiff) : [];
    for (const id of named) requested.add(id);
    for (const e of entry.result.edits ?? []) if (isAdjusted(e) && idOf(e) !== undefined) adjusted.add(idOf(e));
    for (const id of new Set([...named, ...touchedIds])) (provenance[id] ??= []).push(entry.index);
    steps.push({ index: entry.index, type: entry.command?.type, requested: named, affected: touchedIds.filter((id) => !named.includes(id)).sort() });
  }
  return {
    diff,
    context: { requested: sorted(requested), adjusted: sorted(adjusted), affected: sorted(touched(diff).filter((id) => !requested.has(id))), steps, provenance },
  };
};

/** A rejection as a full result. */
export const reject = (state, command, reason, options, extra = {}) => {
  const event = { type: "command/rejected", command: command?.type, id: command?.id, reason };
  const result = { ok: false, outcome: "rejected", state, events: [event], effects: [], reason, category: failureCategory(reason), ...extra };
  if (options?.context) result.change = summarize(state, [{ index: 0, command, result, before: state, after: state }], state);
  return result;
};

/**
 * Turn a handler's raw `{ state, events, effects, edits? }` into a result: a `command/rejected` event makes it
 * rejected (state untouched, no effects), an equal state is returned as the same reference, and an edit whose
 * accepted value differs from the request makes it `adjusted`. A built-in handler result marked with `FORCE` keeps its new
 * state object even when it equals the old one (only `history/checkpoint` does).
 */
export const finish = (before, command, out, options) => {
  const events = out.events ?? [];
  const rejection = events.find(isRejection);
  let result;
  if (rejection) {
    result = { ok: false, outcome: "rejected", state: before, events, effects: [], reason: rejection.reason, category: failureCategory(rejection.reason, rejection.category) };
    if (rejection.detail !== undefined) result.detail = rejection.detail;
  } else {
    // `FORCE` (a history checkpoint) keeps its new state object though it equals the old one: that identity is the step.
    const state = out.state === before || (out[FORCE] !== true && same(before, out.state)) ? before : out.state;
    const edits = out.edits ?? [];
    const outcome = edits.some(isAdjusted) ? "adjusted" : state === before ? "unchanged" : "applied";
    result = { ok: true, outcome, state, events, effects: dedupeEffects(out.effects ?? []), edits };
    if (out[FORCE] === true && state !== before) forcedResults.add(result);
  }
  // The geometry policy pipeline reports which policies applied and which were suppressed (see `policies.mjs`).
  if (out.policies !== undefined) result.policies = out.policies;
  if (options?.context) result.change = summarize(before, [{ index: 0, command, result, before, after: result.state }], result.state);
  return result;
};
