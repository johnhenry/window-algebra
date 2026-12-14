/**
 * Continuous rule policies: what a `lifetime: "continuous"` rule does to a window that matches it, and how it
 * stops. Pure; `update` calls `reconcilePolicies(before, after, run, command)` after every accepted command.
 *
 * A policy governs one field of a window (`CONTINUOUS_FIELDS`). The window record keeps a *lease* per governed
 * field in `window.policy`:
 *
 *   { rule, base, applied, requested?, size?, claimed? }
 *                                    the rule wrote a value over `base`; `applied` is what the field STORED (a
 *                                    handler or a geometry policy may adjust the request, then `requested` keeps
 *                                    what the rule asked for); `size` is `{ from, to }` for `constraints` (the
 *                                    width/height before the clamp and after it); `claimed` are `placement` keys
 *                                    the user set at creation, which the rule leaves alone
 *   { overridden: true }             the user changed the field since: the rules leave it alone
 *   { claimed: ["x", ...] }          `placement` only: keys a create command set itself, no rule lease yet
 *
 * Two kinds of field:
 * - Plain record fields (`draggable`, `constraints`, `anchor`) are written straight onto the window record.
 * - Structural fields (`workspace`, `mode`, `layer`, `status`, `placement`) change layouts, stacking, the scratchpad
 *   and focus, so a policy changes them by running the very handler chain a user's command would (`run`: the
 *   manager's extensions, so a host override and the geometry pipeline included). A handler that refuses (a
 *   workspace that does not exist, a child that cannot leave its parent) leaves everything as it was: the policy is
 *   skipped for that window, nothing is half applied, and no lease is taken. A hidden scratchpad window takes no
 *   structural policy at all. A skipped policy is tried again whenever the window or the rules change, and when
 *   the thing it waits for can have appeared: a workspace (`workspace`) or a window (`anchor`).
 *
 * - Applying: a matching, enabled continuous rule writes its value (the highest priority wins; `constraints` and
 *   `placement` merge across rules, one level deep) and records the lease. A field (or, for `placement`, a key)
 *   that a create command set itself is the user's and is never governed.
 * - Manual overrides: only a USER's change counts: a command on that very window (`window/*` with its `id`), or a
 *   state that arrives whole. When the field no longer equals `applied` for that reason the lease becomes
 *   `overridden`, for as long as the window lives; only `window/release-override` (`wm.clearOverride`) hands the
 *   field to the rules again. A change the system makes (the fallback when a workspace is removed, one window
 *   taking the screen from another, a parent's layer carrying its child, another policy) never overrides: the
 *   lease stays and the rule takes the field again when the rules change or what it waited for appears.
 * - Match ending (the rule is disabled or removed, or the window stops matching): a lease whose field still
 *   equals `applied` is given back (`base` is restored through the same handler; for `constraints` also the size
 *   from before the clamp, if the user has not resized since); a lease whose field changed is simply let go, and so
 *   is one whose base can no longer be restored.
 * - An `anchor` whose target window closes is given back at once (`withdrawn`, reason `target-closed`) and the
 *   field is left alone from then on (overridden), so a new window that reuses the id is never anchored to silently.
 */
import { same } from "./diff.mjs";
import { constrainSize } from "../geometry/rect.mjs";
import { CONTINUOUS_FIELDS, effectiveRules, hasContinuous, matchRules, ruleView } from "./rules.mjs";

const pick = (object, keys) => Object.fromEntries(keys.filter((key) => object && key in object).map((key) => [key, object[key]]));
const omit = (object, keys) => Object.fromEntries(Object.entries(object).filter(([key]) => !keys.includes(key)));
const PLACEMENT_KEYS = ["x", "y", "width", "height"];
const STATUS_COMMANDS = { normal: "window/restore", minimized: "window/minimize", maximized: "window/maximize", fullscreen: "window/fullscreen" };

// A hidden scratchpad window belongs to no workspace: moving, resizing, restyling or maximizing it would show or
// stack something nobody can see, so no structural policy touches it.
const hidden = (_state, win) => (win.workspace === null ? "hidden" : null);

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
    guard: hidden,
    command: (id, workspace) => ({ type: "window/move-to-workspace", id, workspace }),
  },
  mode: {
    structural: true,
    read: (win) => win.mode,
    merge: (_base, value) => value,
    guard: hidden,
    command: (id, mode) => ({ type: "window/set-mode", id, mode }),
  },
  layer: {
    structural: true,
    read: (win) => win.layer,
    merge: (_base, value) => value,
    guard: hidden,
    command: (id, layer) => ({ type: "window/set-layer", id, layer }),
  },
  status: {
    structural: true,
    read: (win) => win.status,
    merge: (_base, value) => value,
    guard: hidden,
    command: (id, status) => ({ type: STATUS_COMMANDS[status], id }),
  },
  placement: {
    structural: true,
    // Only the keys the rule names are governed; the rest of the placement stays the window's own.
    read: (win, hint) => pick(win.placement, Object.keys(hint ?? {})),
    merge: (base, value) => ({ ...base, ...value }),
    guard: hidden,
    command: (id, placement) => ({ type: "window/resize", id, ...pick(placement, PLACEMENT_KEYS) }),
  },
};

const MERGED = new Set(["constraints", "placement"]);

/**
 * What a create command claims as the user's own, as the `window.policy` of the new window (or `undefined`):
 * every continuous field it sets to a value, and for `placement` each key it names, one by one. Independent of
 * which rules exist (or when they are added).
 */
export const claimsOf = (command) => {
  const claims = {};
  for (const field of CONTINUOUS_FIELDS) {
    const value = command[field];
    if (value === undefined) continue;
    if (field === "placement") {
      const keys = value !== null && typeof value === "object" ? Object.keys(value).filter((key) => value[key] !== undefined) : [];
      if (keys.length) claims.placement = { claimed: keys };
    } else claims[field] = { overridden: true };
  }
  return Object.keys(claims).length ? claims : undefined;
};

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

/** A lease for a rule: `applied` is what the field stored; `requested` is kept only when that differs from the ask. */
const leaseOf = (rule, base, requested, applied, claimed) => ({ rule, base, applied, ...(same(requested, applied) ? {} : { requested }), ...(claimed ? { claimed } : {}) });
const asked = (lease) => lease.requested ?? lease.applied;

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
    const out = ctx.run(ctx.state, access.command(id, value));
    const refusal = out.events.find((event) => event.type === "command/rejected");
    if (refusal) return refusal.reason;
    ctx.state = out.state;
    ctx.events.push(...out.events);
    ctx.effects.push(...(out.effects ?? []));
    return null;
  };
  for (const field of CONTINUOUS_FIELDS) {
    const access = FIELDS[field];
    const lease = leases[field];
    const claimed = lease?.claimed;
    const ruled = lease?.rule !== undefined;
    const want = desired[field] && claimed ? ((rest) => (Object.keys(rest).length ? { ...desired[field], value: rest } : undefined))(omit(desired[field].value, claimed)) : desired[field];
    const current = () => access.read(here(), lease?.applied ?? want?.value);
    const note = (change, extra = {}) => ctx.events.push({ type: "window/policy-changed", id, field, change, ...extra });
    const skipped = (rule, reason) => {
      if (ctx.rulesChanged) note("skipped", { rule, reason });
    };
    const keep = (next) => {
      leases[field] = next;
    };
    /** Take the field: write `requested`, then record what it stored. `false` when it was refused. */
    const take = (base, requested, rule, change) => {
      const problem = put(field, requested);
      if (problem) {
        skipped(rule, problem);
        return false;
      }
      const stored = access.structural ? access.read(here(), requested) : requested;
      keep(leaseOf(rule, base, requested, stored, claimed));
      note(same(stored, requested) ? change : "adjusted", { rule });
      return true;
    };
    if (!want) {
      if (!ruled) continue;
      // The match ended. An override stays for as long as the window exists: it is what keeps a user's edit won.
      if (claimed) keep({ claimed });
      else delete leases[field];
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
    if (!ruled) {
      const base = access.read(here(), want.value);
      take(base, access.merge(base, want.value), want.rule, "applied");
      continue;
    }
    // An anchor on a window that closed: given back, and not offered again to a window that reuses the id.
    if (field === "anchor" && lease.applied?.to !== undefined && !Object.hasOwn(ctx.state.windows, lease.applied.to)) {
      if (same(current(), lease.applied)) setRecord(access.write(here(), lease.base));
      keep({ overridden: true });
      note("withdrawn", { rule: lease.rule, reason: "target-closed" });
      continue;
    }
    const diverged = !same(current(), lease.applied);
    let displaced = false;
    if (diverged) {
      // Only the user's own change is an override; anything else the system did moved the field out from under the lease.
      const was = ctx.before.windows[id];
      const edited = ctx.user(id) && (!was || !same(access.read(was, lease.applied), access.read(ctx.after.windows[id], lease.applied)));
      if (edited) {
        keep({ overridden: true });
        note("overridden", { rule: lease.rule });
        continue;
      }
      // Taken back (not applied again) when the rules change or what the rule waited for can be there again.
      if (!ctx.rulesChanged && !retries(ctx, field, here())) {
        // Say so once, when the field first moves out from under the lease (`governedFields` keeps saying `displaced`).
        if (was && same(access.read(was, lease.applied), lease.applied)) note("displaced", { rule: lease.rule });
        continue;
      }
      displaced = true;
    }
    // A rule that names more placement keys than the lease holds: the new keys' base is what they hold now.
    const base = field === "placement" ? { ...access.read(here(), want.value), ...lease.base } : lease.base;
    const requested = access.merge(base, want.value);
    if (displaced || want.rule !== lease.rule || !same(requested, asked(lease))) take(base, requested, want.rule, "updated");
  }
  if (here().constraints !== win0.constraints && leases.constraints?.rule) {
    // Clamp from the size the window had before the rule first clamped it (when the user has not resized since),
    // so a looser limit grows it back and taking the rule away can give the old size back.
    const before = win0.policy?.constraints?.size;
    const now = sizeOf(here().placement);
    const from = before && same(now, before.to) ? before.from : now;
    const start = { ...here().placement, ...from };
    const placement = { ...start, ...constrainSize(start, here().constraints) };
    const held = leases.placement;
    const holdsPlacement = held?.rule && same(pick(here().placement, Object.keys(held.applied)), held.applied);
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

/** The command a user would be making: a `window/*` command on that very window, or no command at all (a state that arrives whole). */
const userOf = (command) => (id) => !command || (typeof command.type === "string" && command.type.startsWith("window/") && command.id === id);

/**
 * `state` with every continuous policy brought in step, as `{ state, events, effects }` (the same state when nothing moves).
 * For a state that arrives whole (`load`, `restoreState`, a manager created over a state), where no command ran.
 * `run` is the handler runner (see `reconcilePolicies`).
 */
export const settlePolicies = (state, run) => {
  const out = reconcilePolicies({ ...state, config: { ...state.config, rules: null }, windows: {} }, state, run, null);
  return out ?? { state, events: [], effects: [] };
};

const asks = (rules, field) => rules.some((rule) => rule.lifetime === "continuous" && rule.enabled !== false && rule.set?.[field] !== undefined);
const spacesChanged = (before, after) => {
  if (before.workspaces === after.workspaces) return false;
  const a = Object.keys(before.workspaces ?? {});
  const b = Object.keys(after.workspaces);
  return a.length !== b.length || b.some((key) => !(key in (before.workspaces ?? {})));
};
const windowSetChanged = (before, after) => {
  if (before.windows === after.windows) return false;
  const a = Object.keys(before.windows ?? {});
  const b = Object.keys(after.windows);
  return a.length !== b.length || b.some((key) => !Object.hasOwn(before.windows ?? {}, key));
};

const outputOf = (state, win) => state.workspaces?.[win.workspace]?.output;

/** The outputs whose fullscreen window left fullscreen (or closed) and that now have no fullscreen window at all. */
const screensFreed = (before, after) => {
  const freed = new Set();
  for (const win of Object.values(before.windows ?? {})) {
    if (win.status !== "fullscreen" || after.windows[win.id]?.status === "fullscreen") continue;
    const output = outputOf(before, win);
    if (!Object.values(after.windows).some((other) => other.status === "fullscreen" && outputOf(after, other) === output)) freed.add(output);
  }
  return freed;
};

/** Is `field` of window `win` to be taken back now? Only a status policy is limited to the outputs whose screen was freed. */
const retries = (ctx, field, win) => ctx.retry.has(field) && (field !== "status" || ctx.freed.has(outputOf(ctx.after, win)));

/**
 * Bring every window the change could affect in line with the continuous rules. `null` when nothing moved (the
 * common case: no continuous rule exists and the rule list did not change), else `{ state, events, effects }`.
 * `run(state, command)` runs one command through the handler chain a user's command would take (the manager's
 * extensions first, so a host override and the geometry pipeline apply) and returns `{ state, events, effects }`;
 * `command` is the command that produced `after` (`null` for a state that arrives whole), which says whose change
 * is a user's. The effects are those of the handlers a structural policy ran (focus, say); the caller adds its render.
 */
export const reconcilePolicies = (before, after, run, command) => {
  const rules = after.config.rules;
  const rulesChanged = before.config.rules !== rules;
  if (!rulesChanged && !hasContinuous(rules)) return null;
  // A policy that waited for something (a workspace to send a window to, a window to anchor to) gets another chance
  // when that appears; an anchor also when its window goes.
  const retry = new Set();
  if (!rulesChanged && spacesChanged(before, after) && asks(rules, "workspace")) retry.add("workspace");
  if (!rulesChanged && windowSetChanged(before, after) && asks(rules, "anchor")) retry.add("anchor");
  // A fullscreen window that leaves fullscreen (or closes) frees its output's screen: a status policy another window
  // displaced is tried again, but only for a window on an output that was freed (another output's fullscreen window still owns its screen).
  const freed = !rulesChanged && asks(rules, "status") ? screensFreed(before, after) : new Set();
  if (freed.size > 0) retry.add("status");
  const ctx = { state: after, before, after, events: [], effects: [], rulesChanged, retry, freed, run, user: userOf(command) };
  for (const id of Object.keys(after.windows)) {
    const win = ctx.state.windows[id];
    if (!win) continue;
    if (!rulesChanged && retry.size === 0 && before.windows[id] === win) continue;
    reconcileWindow(ctx, id);
  }
  return ctx.events.length === 0 && ctx.state === after ? null : { state: ctx.state, events: ctx.events, effects: ctx.effects };
};

/** The continuous fields a window is governed by right now: `{ field: { state, rule?, value? } }`. */
export const governedFields = (win) =>
  Object.fromEntries(
    Object.entries(win.policy ?? {}).map(([field, lease]) => {
      if (lease.overridden) return [field, { state: "overridden" }];
      if (lease.rule === undefined) return [field, { state: "claimed", keys: lease.claimed }];
      const keys = lease.claimed ? { keys: lease.claimed } : {};
      // The field moved out from under the lease without the user touching it (another window took the screen, a
      // workspace went away): the rule still holds it and takes it back when it can. Only the fields the lease governs are compared.
      const now = FIELDS[field].read(win, lease.applied);
      return [field, same(now, lease.applied) ? { state: "applied", rule: lease.rule, value: lease.applied, ...keys } : { state: "displaced", rule: lease.rule, value: lease.applied, current: now, ...keys }];
    }),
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
