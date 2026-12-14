/**
 * Continuous rule policies: what a `lifetime: "continuous"` rule does to a window that matches it, and how it
 * stops. Pure; `update` calls `reconcilePolicies(before, after)` after every accepted command.
 *
 * A policy governs one field of a window (`CONTINUOUS_FIELDS`). The window record keeps a *lease* per governed
 * field in `window.policy`:
 *
 *   { rule, base, applied, size? }   the rule wrote `applied` over `base`; the field is still the rule's
 *                                    (`constraints`: `size` is `{ from, to }`, the width/height before the clamp
 *                                    and after it)
 *   { overridden: true }             someone else changed the field since: the rules leave it alone
 *
 * Two kinds of field:
 * - Plain record fields (`draggable`, `constraints`, `anchor`) are written straight onto the window record.
 * - Structural fields (`workspace`, `mode`, `layer`, `status`, `placement`) change layouts, stacking, the scratchpad
 *   and focus, so a policy changes them by running the very handler a user's command would (`window/move-to-workspace`,
 *   `window/set-mode`, `window/set-layer`, `window/minimize`..., `window/resize`). A handler that refuses (a workspace
 *   that does not exist, a child that cannot leave its parent, a hidden scratchpad window) leaves everything as it
 *   was: the policy is skipped for that window, nothing is half applied, and no lease is taken. A skipped policy is
 *   tried again whenever the window, the rules or (for `workspace`) the set of workspaces changes.
 *
 * - Applying: a matching, enabled continuous rule writes its value (the highest priority wins; `constraints` and
 *   `placement` merge across rules, one level deep) and records the lease. Where a create command set the field
 *   itself, the field starts out `overridden`.
 * - Manual overrides: when the field no longer equals `applied`, the lease becomes `overridden`. An override
 *   lasts as long as the window does: disabling or removing the rule, the window ceasing to match and matching
 *   again, a replaced rule list, none of it takes the field back. Only `window/release-override` (`wm.clearOverride`)
 *   hands it to the rules again. A user's value is never reset.
 * - Match ending (the rule is disabled or removed, or the window stops matching): a lease whose field still
 *   equals `applied` is given back (`base` is restored through the same handler; for `constraints` also the size
 *   from before the clamp, if the user has not resized since); a lease whose field changed is simply let go, and so
 *   is one whose base can no longer be restored.
 */
import { same } from "./diff.mjs";
import { constrainSize } from "../geometry/rect.mjs";
import { CONTINUOUS_FIELDS, effectiveRules, hasContinuous, matchRules, ruleView } from "./rules.mjs";

/** The command handler runner `update.mjs` registers (it owns the handlers; this module cannot import it). */
let runner = null;
export const bindPolicyRunner = (run) => {
  runner = run;
};

const pick = (object, keys) => Object.fromEntries(keys.filter((key) => object && key in object).map((key) => [key, object[key]]));
const PLACEMENT_KEYS = ["x", "y", "width", "height"];
const STATUS_COMMANDS = { normal: "window/restore", minimized: "window/minimize", maximized: "window/maximize", fullscreen: "window/fullscreen" };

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
  anchor: {
    read: (win) => win.anchor ?? null,
    write: (win, value) => ({ ...win, anchor: value }),
    merge: (_base, value) => value,
    // An anchor on a window that is not there (or on itself) would leave a popup with nothing to attach to.
    guard: (state, win, value) => (value && value.to !== undefined && (value.to === win.id || !Object.hasOwn(state.windows, value.to)) ? "unknown-anchor" : null),
  },
  workspace: {
    structural: true,
    read: (win) => win.workspace,
    merge: (_base, value) => value,
    // A hidden scratchpad window belongs to no workspace; moving it would show it.
    guard: (_state, win) => (win.workspace === null ? "hidden" : null),
    command: (id, workspace) => ({ type: "window/move-to-workspace", id, workspace }),
  },
  mode: {
    structural: true,
    read: (win) => win.mode,
    merge: (_base, value) => value,
    command: (id, mode) => ({ type: "window/set-mode", id, mode }),
  },
  layer: {
    structural: true,
    read: (win) => win.layer,
    merge: (_base, value) => value,
    command: (id, layer) => ({ type: "window/set-layer", id, layer }),
  },
  status: {
    structural: true,
    read: (win) => win.status,
    merge: (_base, value) => value,
    command: (id, status) => ({ type: STATUS_COMMANDS[status], id }),
  },
  placement: {
    structural: true,
    // Only the keys the rule names are governed; the rest of the placement stays the window's own.
    read: (win, hint) => pick(win.placement, Object.keys(hint ?? {})),
    merge: (base, value) => ({ ...base, ...value }),
    command: (id, placement) => ({ type: "window/resize", id, ...pick(placement, PLACEMENT_KEYS) }),
  },
};

const MERGED = new Set(["constraints", "placement"]);

/** The value each governed field should hold, with the rule that decided it. */
const desiredFor = (state, win) => {
  const desired = {};
  for (const index of effectiveRules(state, win, { lifetime: "continuous" })) {
    const rule = state.config.rules[index];
    for (const field of CONTINUOUS_FIELDS) {
      const value = rule.set?.[field];
      if (value === undefined) continue;
      const mixed = MERGED.has(field) && desired[field] ? { ...desired[field].value, ...value } : value;
      desired[field] = { rule: rule.id, value: mixed };
    }
  }
  return desired;
};

const sizeOf = (placement) => ({ width: placement?.width, height: placement?.height });

/** Bring one window's governed fields in line, threading `ctx.state` through the handlers it runs. */
const reconcileWindow = (ctx, id) => {
  const win0 = ctx.state.windows[id];
  const leases = { ...(win0.policy ?? {}) };
  const desired = desiredFor(ctx.state, win0);
  const here = () => ctx.state.windows[id];
  const setRecord = (win) => {
    ctx.state = { ...ctx.state, windows: { ...ctx.state.windows, [id]: win } };
  };
  /** Write `value` to `field`: `null` when it went in, else the reason it was refused (nothing is changed then). */
  const put = (field, value) => {
    const access = FIELDS[field];
    const win = here();
    const problem = access.guard?.(ctx.state, win, value);
    if (problem) return problem;
    if (!access.structural) {
      setRecord(access.write(win, value));
      return null;
    }
    if (same(access.read(win, value), value)) return null;
    const out = runner(ctx.state, access.command(id, value));
    const refusal = out.events.find((event) => event.type === "command/rejected");
    if (refusal) return refusal.reason;
    ctx.state = out.state;
    ctx.events.push(...out.events);
    ctx.effects.push(...(out.effects ?? []));
    return null;
  };
  for (const field of CONTINUOUS_FIELDS) {
    const access = FIELDS[field];
    const want = desired[field];
    const lease = leases[field];
    const current = () => access.read(here(), lease?.applied ?? want?.value);
    const note = (change, extra = {}) => ctx.events.push({ type: "window/policy-changed", id, field, change, ...extra });
    const skipped = (rule, reason) => {
      if (ctx.rulesChanged) note("skipped", { rule, reason });
    };
    if (!want) {
      if (!lease) continue;
      // An override stays for as long as the window exists: it is what keeps a user's edit won.
      if (lease.overridden) continue;
      delete leases[field];
      if (same(current(), lease.applied)) {
        if (put(field, lease.base) === null) {
          // The size the clamp changed goes back, unless the user has resized the window since.
          if (lease.size && same(sizeOf(here().placement), lease.size.to)) setRecord({ ...here(), placement: { ...here().placement, ...lease.size.from } });
          note("withdrawn", { rule: lease.rule });
        } else note("released", { rule: lease.rule });
      } else note("released", { rule: lease.rule });
      continue;
    }
    if (lease?.overridden) continue;
    if (!lease) {
      const base = access.read(here(), want.value);
      const applied = access.merge(base, want.value);
      const problem = put(field, applied);
      if (problem) {
        skipped(want.rule, problem);
        continue;
      }
      leases[field] = { rule: want.rule, base, applied: access.structural ? access.read(here(), applied) : applied };
      note("applied", { rule: want.rule });
      continue;
    }
    if (!same(current(), lease.applied)) {
      leases[field] = { overridden: true };
      note("overridden", { rule: lease.rule });
      continue;
    }
    // A rule that names more placement keys than the lease holds: the new keys' base is what they hold now.
    const base = field === "placement" ? { ...access.read(here(), want.value), ...lease.base } : lease.base;
    const applied = access.merge(base, want.value);
    if (want.rule !== lease.rule || !same(applied, lease.applied)) {
      const problem = put(field, applied);
      if (problem) {
        skipped(want.rule, problem);
        continue;
      }
      leases[field] = { rule: want.rule, base, applied: access.structural ? access.read(here(), applied) : applied };
      note("updated", { rule: want.rule });
    }
  }
  if (here().constraints !== win0.constraints && leases.constraints && !leases.constraints.overridden) {
    // Clamp from the size the window had before the rule first clamped it (when the user has not resized since),
    // so a looser limit grows it back and taking the rule away can give the old size back.
    const before = win0.policy?.constraints?.size;
    const now = sizeOf(here().placement);
    const from = before && same(now, before.to) ? before.from : now;
    const start = { ...here().placement, ...from };
    const placement = { ...start, ...constrainSize(start, here().constraints) };
    const held = leases.placement;
    const holdsPlacement = held && !held.overridden && same(pick(here().placement, Object.keys(held.applied)), held.applied);
    setRecord({ ...here(), placement });
    // The clamp is not a user's edit of a governed placement: the lease follows it.
    if (holdsPlacement) leases.placement = { ...held, applied: pick(placement, Object.keys(held.applied)) };
    const to = sizeOf(placement);
    leases.constraints = same(from, to) ? { ...leases.constraints } : { ...leases.constraints, size: { from, to } };
  }
  const win = here();
  if (Object.keys(leases).length === 0) {
    if (win.policy === undefined) return;
    const { policy: _gone, ...rest } = win;
    setRecord(rest);
    return;
  }
  if (!same(leases, win.policy)) setRecord({ ...win, policy: leases });
};

/**
 * `state` with every continuous policy brought in step, as `{ state, events, effects }` (the same state when nothing moves).
 * For a state that arrives whole (`load`, `restoreState`, a manager created over a state), where no command ran.
 */
export const settlePolicies = (state) => {
  const out = reconcilePolicies({ ...state, config: { ...state.config, rules: null }, windows: {} }, state);
  return out ?? { state, events: [], effects: [] };
};

const STRUCTURAL_WORKSPACE = (rules) => rules.some((rule) => rule.lifetime === "continuous" && rule.enabled !== false && rule.set?.workspace !== undefined);
const spacesChanged = (before, after) => {
  if (before.workspaces === after.workspaces) return false;
  const a = Object.keys(before.workspaces ?? {});
  const b = Object.keys(after.workspaces);
  return a.length !== b.length || b.some((key) => !(key in (before.workspaces ?? {})));
};

/**
 * Bring every window the change could affect in line with the continuous rules. `null` when nothing moved (the
 * common case: no continuous rule exists and the rule list did not change), else `{ state, events, effects }`.
 * The effects are those of the handlers a structural policy ran (focus, say); the caller adds its render.
 */
export const reconcilePolicies = (before, after) => {
  const rules = after.config.rules;
  const rulesChanged = before.config.rules !== rules;
  if (!rulesChanged && !hasContinuous(rules)) return null;
  const ctx = { state: after, events: [], effects: [], rulesChanged };
  // A policy that sent a window to a workspace that did not exist yet gets another chance when workspaces appear.
  const retry = !rulesChanged && spacesChanged(before, after) && STRUCTURAL_WORKSPACE(rules);
  for (const id of Object.keys(after.windows)) {
    const win = ctx.state.windows[id];
    if (!win) continue;
    if (!rulesChanged && !retry && before.windows[id] === win) continue;
    reconcileWindow(ctx, id);
  }
  return ctx.events.length === 0 && ctx.state === after ? null : { state: ctx.state, events: ctx.events, effects: ctx.effects };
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
