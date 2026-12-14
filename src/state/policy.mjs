/**
 * Continuous rule policies: what a `lifetime: "continuous"` rule does to a window that matches it, and how it
 * stops. Pure; `update` calls `reconcilePolicies(before, after)` after every accepted command.
 *
 * A policy governs one field of a window (`draggable`, `constraints`; see `CONTINUOUS_FIELDS`). The window record
 * keeps a *lease* per governed field in `window.policy`:
 *
 *   { rule, base, applied, size? }   the rule wrote `applied` over `base`; the field is still the rule's
 *                                    (`constraints`: `size` is `{ from, to }`, the width/height before the clamp
 *                                    and after it)
 *   { overridden: true }             someone else changed the field since: the rules leave it alone
 *
 * - Applying: a matching, enabled continuous rule writes its value (the highest priority wins; `constraints`
 *   merge across rules, one level deep) and records the lease. Where a create command set the field itself,
 *   the field starts out `overridden`.
 * - Manual overrides: when the field no longer equals `applied`, the lease becomes `overridden`. An override
 *   lasts as long as the window does: disabling or removing the rule, the window ceasing to match and matching
 *   again, a replaced rule list, none of it takes the field back. Only `window/release-override` (`wm.clearOverride`)
 *   hands it to the rules again. A user's value is never reset.
 * - Match ending (the rule is disabled or removed, or the window stops matching): a lease whose field still
 *   equals `applied` is given back (`base` is restored; for `constraints` also the size from before the clamp, if the
 *   user has not resized since); a lease whose field changed is simply let go.
 */
import { same } from "./diff.mjs";
import { constrainSize } from "../geometry/rect.mjs";
import { CONTINUOUS_FIELDS, effectiveRules, hasContinuous, matchRules, ruleView } from "./rules.mjs";

const FIELDS = {
  draggable: {
    read: (win) => win.draggable !== false,
    write: (win, value) => {
      if (value === false) return { ...win, draggable: false };
      const { draggable: _drop, ...rest } = win;
      return rest;
    },
    // `desired` for one field: the last rule's value wins.
    merge: (_base, value) => value,
  },
  constraints: {
    read: (win) => win.constraints ?? {},
    write: (win, value) => ({ ...win, constraints: value }),
    merge: (base, value) => ({ ...base, ...value }),
  },
};

/** The value each governed field should hold, with the rule that decided it. */
const desiredFor = (state, win) => {
  const desired = {};
  for (const index of effectiveRules(state, win, { lifetime: "continuous" })) {
    const rule = state.config.rules[index];
    for (const field of CONTINUOUS_FIELDS) {
      const value = rule.set?.[field];
      if (value === undefined) continue;
      const mixed = field === "constraints" && desired[field] ? { ...desired[field].value, ...value } : value;
      desired[field] = { rule: rule.id, value: mixed };
    }
  }
  return desired;
};

const sizeOf = (placement) => ({ width: placement?.width, height: placement?.height });

const reconcileWindow = (state, win, events) => {
  let next = win;
  const leases = { ...(win.policy ?? {}) };
  const desired = desiredFor(state, win);
  for (const field of CONTINUOUS_FIELDS) {
    const access = FIELDS[field];
    const want = desired[field];
    const lease = leases[field];
    const current = access.read(next);
    const note = (change, extra = {}) => events.push({ type: "window/policy-changed", id: win.id, field, change, ...extra });
    if (!want) {
      if (!lease) continue;
      // An override stays for as long as the window exists: it is what keeps a user's edit won.
      if (lease.overridden) continue;
      delete leases[field];
      if (same(current, lease.applied)) {
        next = access.write(next, lease.base);
        // The size the clamp changed goes back, unless the user has resized the window since.
        if (lease.size && same(sizeOf(next.placement), lease.size.to)) next = { ...next, placement: { ...next.placement, ...lease.size.from } };
        note("withdrawn", { rule: lease.rule });
      } else note("released", { rule: lease.rule });
      continue;
    }
    if (lease?.overridden) continue;
    if (!lease) {
      const applied = access.merge(current, want.value);
      next = access.write(next, applied);
      leases[field] = { rule: want.rule, base: current, applied };
      note("applied", { rule: want.rule });
      continue;
    }
    if (!same(current, lease.applied)) {
      leases[field] = { overridden: true };
      note("overridden", { rule: lease.rule });
      continue;
    }
    const applied = access.merge(lease.base, want.value);
    if (want.rule !== lease.rule || !same(applied, lease.applied)) {
      next = access.write(next, applied);
      leases[field] = { rule: want.rule, base: lease.base, applied };
      note("updated", { rule: want.rule });
    }
  }
  if (next.constraints !== win.constraints && leases.constraints && !leases.constraints.overridden) {
    // Clamp from the size the window had before the rule first clamped it (when the user has not resized since),
    // so a looser limit grows it back and taking the rule away can give the old size back.
    const before = win.policy?.constraints?.size;
    const now = sizeOf(next.placement);
    const from = before && same(now, before.to) ? before.from : now;
    const start = { ...next.placement, ...from };
    const placement = { ...start, ...constrainSize(start, next.constraints) };
    next = { ...next, placement };
    const to = sizeOf(placement);
    leases.constraints = same(from, to) ? { ...leases.constraints } : { ...leases.constraints, size: { from, to } };
  }
  if (Object.keys(leases).length === 0) {
    if (next.policy === undefined) return next;
    const { policy: _gone, ...rest } = next;
    return rest;
  }
  return same(leases, win.policy) ? next : { ...next, policy: leases };
};

/**
 * `state` with every continuous policy brought in step, as `{ state, events }` (the same state when nothing moves).
 * For a state that arrives whole (`load`, `restoreState`, a manager created over a state), where no command ran.
 */
export const settlePolicies = (state) => {
  const out = reconcilePolicies({ ...state, config: { ...state.config, rules: null }, windows: {} }, state);
  return out ?? { state, events: [] };
};

/**
 * Bring every window the change could affect in line with the continuous rules. `null` when nothing moved (the
 * common case: no continuous rule exists and the rule list did not change), else `{ state, events }`.
 */
export const reconcilePolicies = (before, after) => {
  const rules = after.config.rules;
  const rulesChanged = before.config.rules !== rules;
  if (!rulesChanged && !hasContinuous(rules)) return null;
  const events = [];
  const windows = { ...after.windows };
  let changed = false;
  for (const [id, win] of Object.entries(after.windows)) {
    if (!rulesChanged && before.windows[id] === win) continue;
    const next = reconcileWindow(after, win, events);
    if (next !== win) {
      windows[id] = next;
      changed = true;
    }
  }
  return events.length === 0 && !changed ? null : { state: changed ? { ...after, windows } : after, events };
};

/** The continuous fields a window is governed by right now: `{ field: { state, rule?, value? } }`. */
export const governedFields = (win) =>
  Object.fromEntries(
    Object.entries(win.policy ?? {}).map(([field, lease]) => [field, lease.overridden ? { state: "overridden" } : { state: "applied", rule: lease.rule, value: lease.applied }]),
  );

/**
 * Which rules touch a window, kept apart: `matching` (every rule whose `match` accepts it, enabled or not),
 * `effective` (the enabled ones, in the order they apply: the last one to set a field wins it) and `governed`
 * (the continuous policies in force on it now). Pure; `{ ok: false, outcome: "rejected", reason: "unknown-window", category: "missing" }` for an id with no window.
 */
export const rulesFor = (state, id) => {
  if (typeof id !== "string" || !Object.hasOwn(state.windows, id)) return { ok: false, outcome: "rejected", reason: "unknown-window", category: "missing" };
  const win = state.windows[id];
  const rules = state.config.rules ?? [];
  const view = (index) => ruleView(rules[index], index);
  return { ok: true, id, matching: matchRules(state, win).map(view), effective: effectiveRules(state, win).map(view), governed: governedFields(win) };
};
