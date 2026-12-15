// @ts-self-types="./explain.d.mts"
/**
 * Inspect and explain: what a window's geometry, visibility, focus and rules are, and why, plus a dry-run answer to "why
 * can't I do this?" before anything is dispatched. Pure: nothing here reads the DOM, a clock or a manager.
 *
 * - `inspectWindow(state, id, context?)`: the facts. Requested vs accepted vs measured geometry (a measurement is
 *   something the caller passes in; stale or missing ones are said so), the size limits and where each came from,
 *   visibility, focus, mode, the rules that touch the window and the geometry policies that shaped its last edit.
 * - `explainWindow(state, id, { topic?, ...context })`: the same facts as coded reasons, per topic.
 * - `explainCommand(state, command, extensions?)` / `explainResult(state, command, result)`: a dry run of a command, and
 *   why it is (not) available: the rejection or adjustment the dry run really produced, the policies that really limited
 *   it, and (kept apart, as background, never as a cause) the target window's current state.
 *
 * A reason is `{ reason, effect, ...detail }`: data only. `reason` is stable (see `REASON_CODES`), `effect` is `"allows"`,
 * `"blocks"`, `"limits"` or `"info"`, and the detail is whatever that reason carries (a rule, a policy, a field, a value).
 * Words for people come from `describeReason(reason, messages?)`: English by default, replaceable per language. Nothing
 * is guessed: a reason is only produced from a fact in the state, a real dry run or a report the pipeline made, never
 * from the order in which things happened.
 *
 * This module is its own entry (`@johnhenry/window-algebra/explain`): `createWindowManager({ explain })` installs it so
 * `wm.inspect`, `wm.explain` and `wm.explainCommand` exist; the manager itself does not import it.
 */
import { update } from "./state/update.mjs";
import { rulesFor } from "./state/policy.mjs";
import { DEFAULT_CONFIG } from "./state/create.mjs";
import { isVisible, isSticky, inTiledBase, modalTarget, presentedWindows, fullscreenWindow, focusable } from "./state/queries.mjs";
import { effectiveRules } from "./state/rules.mjs";
import { windowGeometry, positionedBy } from "./geometry/space.mjs";

/** Every reason code this module produces (the rejection reasons of a dry-run command are reported as they are, see errors.md). */
export const REASON_CODES = Object.freeze([
  // visibility
  "visible", "minimized", "popped-out", "in-scratchpad", "workspace-missing", "other-workspace", "sticky", "parent-hidden", "covered-by-fullscreen",
  // focus
  "focused", "blocked-by-modal", "not-on-workspace", "not-visible", "restored-on-focus", "switches-workspace", "ends-fullscreen",
  // mode: what positions the window
  "tiled-by-layout", "floating-mode", "floating-layout", "sticky-floats", "positioned-by-role", "maximized", "fullscreen", "placement-ignored",
  // geometry: size limits, snapping and the last edit
  "min-width", "max-width", "min-height", "max-height", "aspect-ratio", "width-increment", "height-increment", "unconstrained", "snap-zones", "edge-magnet",
  "adjusted", "policy-applied", "policy-limited", "policy-suppressed", "size-limit",
  // rules
  "matched", "effective", "disabled", "creation-only", "governing", "outranked", "overridden-by-user",
  "claimed-by-user", "displaced", "lease-adjusted", "hidden-in-scratchpad", "anchor-target-missing",
  // a dry-run command's own rejection is reported under its rejection reason (see errors.md)
]);

/** The topics `explainWindow` can answer. */
export const EXPLAIN_TOPICS = Object.freeze(["geometry", "visibility", "focus", "mode", "rules"]);

const finite = (value) => typeof value === "number" && Number.isFinite(value);
const FIELDS = ["x", "y", "width", "height"];

/**
 * English words for each reason, by reason: `{name}` is replaced by the reason's own detail (a list is joined with commas).
 * A function takes the whole reason. `describeReason(reason, messages)` takes a replacement table (any missing entry falls
 * back to this one).
 */
export const MESSAGES = Object.freeze({
  visible: "It is shown: workspace \"{workspace}\" is the active one of its output.",
  minimized: "It is minimized, so it is not shown.",
  "popped-out": "It is popped out into a separate browser window, so the stage does not show it.",
  "in-scratchpad": "It is hidden in the scratchpad (it belongs to no workspace).",
  "workspace-missing": "Its workspace \"{workspace}\" does not exist.",
  "other-workspace": "It is on workspace \"{workspace}\" and \"{active}\" is the one shown.",
  sticky: "It is sticky: it is shown on every workspace, though it lives on \"{workspace}\".",
  "parent-hidden": "Its parent window \"{parent}\" is not shown, and a child is shown only with its parent.",
  "covered-by-fullscreen": "\"{by}\" is fullscreen on this output, so only it and its own dialogs are presented.",
  focused: "It has focus.",
  "blocked-by-modal": "A modal window (\"{modal}\") is open over it: it takes no input, and focusing it focuses the modal.",
  "not-on-workspace": "It (or a window it depends on) is in the scratchpad, so there is nothing to focus.",
  "not-visible": "It would not be shown after focusing, so it cannot take focus.",
  "restored-on-focus": "Focusing it restores the minimized window \"{window}\".",
  "switches-workspace": "Focusing it activates workspace \"{workspace}\".",
  "ends-fullscreen": "Focusing it ends the fullscreen of \"{window}\".",
  "tiled-by-layout": "It is tiled: the \"{layout}\" layout positions it, so its stored placement is kept but not used.",
  "floating-mode": "Its mode is floating: its own placement positions it.",
  "floating-layout": "Its workspace has a floating layout: its own placement positions it.",
  "sticky-floats": "It is sticky, and a sticky window is always presented as a floating overlay.",
  "positioned-by-role": "Its role ({role}) is positioned by CSS, not by its placement.",
  maximized: "It is maximized: it fills the stage.",
  fullscreen: "It is fullscreen: it fills the stage.",
  "placement-ignored": "A move or resize changes the stored placement but nothing on screen: something else positions this window.",
  "min-width": "It cannot be narrower than {value}px.",
  "max-width": "It cannot be wider than {value}px.",
  "min-height": "It cannot be shorter than {value}px.",
  "max-height": "It cannot be taller than {value}px.",
  "aspect-ratio": "Its width to height ratio is limited.",
  "width-increment": "Its width moves in steps of {value}px.",
  "height-increment": "Its height moves in steps of {value}px.",
  unconstrained: "No size limit applies to it.",
  "snap-zones": "Dragging a floating window to the stage edge snaps it to a zone ({zones}); the input adapter does this.",
  "edge-magnet": "A dragged floating window is pulled onto nearby edges within {distance}px; the input adapter does this.",
  adjusted: "The last {field} request was changed: it was not accepted as asked.",
  "policy-applied": "The geometry policy \"{policy}\" changed the last proposal.",
  "policy-limited": "The requirement \"{policy}\" limited the last proposal.",
  "policy-suppressed": "The geometry policy \"{policy}\" did not apply ({because}).",
  "size-limit": "The window's {limit} limit set the accepted size.",
  matched: "Rule \"{rule}\" matches the window.",
  effective: "Rule \"{rule}\" is enabled and acts on the window.",
  disabled: "Rule \"{rule}\" matches but is disabled, so it does nothing.",
  "creation-only": "Rule \"{rule}\" applies once, when a window is created; it is no longer in force.",
  governing: "Rule \"{rule}\" governs the window's {field} now.",
  outranked: "Rule \"{rule}\" sets {field}, but \"{by}\" outranks it (higher priority, or later in the list on a tie).",
  "claimed-by-user": (r) => `The window's own ${r.field}${r.keys ? ` (${r.keys.join(", ")})` : ""} was set when it was created, so no rule governs it.`,
  displaced: "Rule \"{rule}\" holds {field}, but something else (not the user: another window taking the screen, a removed workspace) moved it; the rule takes it back when it can.",
  "lease-adjusted": "Rule \"{rule}\" asked for a {field} that a handler or geometry policy changed; the lease holds what was stored.",
  "hidden-in-scratchpad": "Rule \"{rule}\" sets {field}, but the window is hidden in the scratchpad and takes no structural policy.",
  "anchor-target-missing": "Rule \"{rule}\" anchors the window to a window that does not exist, so the anchor is not applied.",
  "overridden-by-user": "Rule \"{rule}\" would govern {field}, but a user's own edit holds it until the override is released.",
  // a dry-run command's own rejection
  "unknown-window": "There is no such window.",
  blocked: "A modal window is open over it.",
  "not-draggable": "The window is not draggable.",
  "drag-disabled": "Dragging a tiled window out to float is turned off (config.drag.toFloating).",
  "not-tiled": "Only a tiled window can be detached.",
  "policy-violation": "A geometry requirement does not hold for the proposed geometry.",
  "incompatible-requirements": "The geometry requirements cannot hold together for this proposal.",
  "companion-not-floating": "A policy tried to move a window that a layout positions.",
  "conflicting-companions": "Two policies asked another window for different values.",
  "companion-cycle": "A chain of companion edits came back to a window with different values.",
  "invalid-geometry": "A geometry value is not valid.",
  "invalid-intent": "The gesture intent is malformed.",
  disposed: "The manager is disposed: it takes no more commands.",
  "foreign-reference": "That window reference belongs to another manager.",
  "invalid-label": "A checkpoint label is a non-empty string.",
  "invalid-namespace": "An extension namespace is a non-empty string of at most 128 characters.",
  "invalid-extension-data": "The extension data is not plain JSON of a storable size, or its registration refused it (detail.reason says why).",
  "future-extension-version": "The extension data was written by a newer version than this registration supports.",
  "invalid-state": "The state is malformed (detail.reason says what).",
  "limit-exceeded": "The extension-data slot would pass its limit of 64 namespaces or 2 MB.",
  "invalid-window-data": "A window's data must be plain JSON of a storable size.",
});

/** A reason: data only (`{ reason, effect, ...detail }`). */
const why = (reason, effect, detail = {}) => ({ reason, effect, ...detail });

const show = (value) => (Array.isArray(value) ? value.join(", ") : value === undefined || value === null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value));

/**
 * The words for a reason (one of `reasons`, `because` or `context`): `messages[reason.reason]` when the table has it,
 * else the English default, else the reason name itself. A string template's `{name}` takes that key of the reason, or
 * of its `detail`; a function is called with the reason. Pure, so a page can show it in any language.
 */
export const describeReason = (given, messages) => {
  const name = given?.reason;
  const entry = messages?.[name] ?? MESSAGES[name];
  if (entry === undefined) return typeof name === "string" ? name : "";
  if (typeof entry === "function") return entry(given);
  return entry.replace(/\{(\w+)\}/g, (_, key) => show(given[key] ?? given.detail?.[key]));
};

const MISSING = { ok: false, outcome: "rejected", reason: "unknown-window", category: "missing" };
const has = (state, id) => typeof id === "string" && Object.hasOwn(state.windows, id);
const outputOfWindow = (state, win) => state.workspaces[win.workspace]?.output;

// ------------------------------------------------------------------ visibility

const visibilityOf = (state, id) => {
  const win = state.windows[id];
  const reasons = [];
  const visible = isVisible(state, id);
  if (win.status === "minimized") reasons.push(why("minimized", "blocks"));
  else if (win.status === "popped-out") reasons.push(why("popped-out", "blocks"));
  if (win.workspace === null) reasons.push(why("in-scratchpad", "blocks"));
  else {
    const ws = state.workspaces[win.workspace];
    if (!ws) reasons.push(why("workspace-missing", "blocks", { workspace: win.workspace }));
    else {
      const active = state.outputs?.[ws.output]?.activeWorkspace ?? state.activeWorkspace;
      if (win.workspace !== active) reasons.push(isSticky(state, win) ? why("sticky", "allows", { workspace: win.workspace }) : why("other-workspace", "blocks", { workspace: win.workspace, active }));
    }
  }
  if (win.parent && !isVisible(state, win.parent)) reasons.push(why("parent-hidden", "blocks", { parent: win.parent }));
  if (visible) reasons.unshift(why("visible", "allows", { workspace: win.workspace }));
  let presented = false;
  if (visible) {
    const output = outputOfWindow(state, win);
    presented = presentedWindows(state, output).some((candidate) => candidate.id === id);
    if (!presented) reasons.push(why("covered-by-fullscreen", "blocks", { by: fullscreenWindow(state, output)?.id }));
  }
  return { value: visible, visible, presented, reasons };
};

// ------------------------------------------------------------------ focus

const focusOf = (state, id, extensions) => {
  const win = state.windows[id];
  const reasons = [];
  const focused = state.focus.window === id;
  if (focused) reasons.push(why("focused", "allows"));
  const modal = modalTarget(state, id);
  if (modal !== id) reasons.push(why("blocked-by-modal", "blocks", { modal }));
  // What `window/focus` would really do, from a dry run of the built-in command.
  const dry = update(state, { type: "window/focus", id }, extensions);
  if (!dry.ok) reasons.push(why(dry.reason, "blocks"));
  else {
    for (const event of dry.events) {
      if (event.type === "workspace/activated") reasons.push(why("switches-workspace", "info", { workspace: event.id }));
      else if (event.type === "window/restored") reasons.push(why("restored-on-focus", "info", { window: event.id }));
      else if (event.type === "window/status-changed" && event.previous === "fullscreen") reasons.push(why("ends-fullscreen", "info", { window: event.id }));
    }
  }
  const output = outputOfWindow(state, win);
  const inFocusOrder = output !== undefined && focusable(state, output).includes(id);
  return { value: focused, focused, canFocus: dry.ok, inFocusOrder, reasons };
};

// ------------------------------------------------------------------ mode

const modeOf = (state, id) => {
  const win = state.windows[id];
  const positioned = positionedBy(state, win);
  const layout = state.workspaces[win.workspace]?.layout?.type;
  const reasons = [];
  if (positioned === "layout") reasons.push(why("tiled-by-layout", "info", { layout }));
  else {
    if (win.status === "maximized") reasons.push(why("maximized", "info"));
    if (win.status === "fullscreen") reasons.push(why("fullscreen", "info"));
    if (win.workspace !== null && isSticky(state, win)) reasons.push(why("sticky-floats", "info"));
    else if (layout === "floating") reasons.push(why("floating-layout", "info"));
    if (win.role !== "window") reasons.push(why("positioned-by-role", "info", { role: win.role }));
    if (win.mode === "floating") reasons.push(why("floating-mode", "info"));
  }
  if (positioned !== "placement") reasons.push(why("placement-ignored", "info", { positionedBy: positioned }));
  return { value: positioned, positionedBy: positioned, mode: win.mode, status: win.status, role: win.role, tiled: inTiledBase(state, win), reasons };
};

// ------------------------------------------------------------------ geometry: size limits

const LIMITS = [
  ["minWidth", "min-width", (width, _h, value) => value > 0 && width !== undefined && width <= value, (value) => value > 0],
  ["maxWidth", "max-width", (width, _h, value) => width !== undefined && width >= value, (value) => value < Infinity],
  ["minHeight", "min-height", (_w, height, value) => value > 0 && height !== undefined && height <= value, (value) => value > 0],
  ["maxHeight", "max-height", (_w, height, value) => height !== undefined && height >= value, (value) => value < Infinity],
];

/** Where a size limit came from: a continuous rule that sets it, a user's own edit holding it, or the window itself. */
const limitSource = (state, win, field) => {
  const lease = win.policy?.constraints;
  if (lease?.overridden) return { type: "override" };
  if (lease?.rule) {
    const rules = state.config.rules ?? [];
    const index = effectiveRules(state, win, { lifetime: "continuous" }).filter((i) => rules[i].set?.constraints?.[field] !== undefined).pop();
    if (index !== undefined) return { type: "rule", rule: rules[index].id };
  }
  return { type: "window" };
};

/** The window's size limits as coded reasons; `limiting` says the stored size sits on the limit now (so a request past it is adjusted). */
const limitsOf = (state, id) => {
  const win = state.windows[id];
  const constraints = win.constraints ?? {};
  const { width, height } = win.placement ?? {};
  const w = finite(width) ? width : undefined;
  const h = finite(height) ? height : undefined;
  const reasons = [];
  for (const [field, name, binding, active] of LIMITS) {
    const value = constraints[field];
    if (!finite(value) || !active(value)) continue;
    reasons.push(why(name, "limits", { field, value, source: limitSource(state, win, field), limiting: binding(w, h, value) }));
  }
  const ratio = constraints.aspectRatio;
  if (ratio !== undefined && ratio !== null) {
    const { min, max } = typeof ratio === "number" ? { min: ratio, max: ratio } : ratio;
    const current = w !== undefined && h ? w / h : undefined;
    const limiting = current !== undefined && ((finite(min) && Math.abs(current - min) < 1e-6) || (finite(max) && Math.abs(current - max) < 1e-6));
    reasons.push(why("aspect-ratio", "limits", { field: "aspectRatio", value: ratio, source: limitSource(state, win, "aspectRatio"), limiting }));
  }
  for (const [field, name] of [["widthIncrement", "width-increment"], ["heightIncrement", "height-increment"]]) {
    if (finite(constraints[field]) && constraints[field] > 0) reasons.push(why(name, "limits", { field, value: constraints[field], source: limitSource(state, win, field), limiting: false }));
  }
  return { constraints: { ...constraints }, reasons, limiting: reasons.filter((r) => r.limiting) };
};

/** What the input adapter does to a dragged floating window, from `config.snap` (defaults filled in for an old saved state). */
const snapOf = (state) => ({ ...DEFAULT_CONFIG.snap, ...state.config?.snap });

const snapReasons = (state) => {
  const snap = snapOf(state);
  const out = [];
  const zones = snap.zones === false || snap.zones === "off" ? null : snap.zones;
  if (snap.edges !== false && zones && state.config?.bounds !== "none") out.push(why("snap-zones", "info", { zones, threshold: snap.threshold }));
  if (Number(snap.magnet) > 0) out.push(why("edge-magnet", "info", { distance: Number(snap.magnet) }));
  return out;
};

/** The reasons the last geometry request left behind: policies that changed or limited it, those that did not apply, and adjustments. */
const lastReasons = (last, constraints) => {
  const out = [];
  const report = last?.policies;
  for (const policy of report?.effective ?? []) {
    if (!policy.fields?.length) continue;
    out.push(policy.kind === "requirement" ? why("policy-limited", "limits", { policy: policy.name, fields: policy.fields }) : why("policy-applied", "info", { policy: policy.name, fields: policy.fields }));
  }
  for (const policy of report?.suppressed ?? []) out.push(why("policy-suppressed", "info", { policy: policy.name, because: policy.reason, ...(policy.by ? { by: policy.by } : {}), ...(policy.fields ? { fields: policy.fields } : {}) }));
  const changedByPolicy = new Set((report?.effective ?? []).flatMap((policy) => policy.fields ?? []));
  for (const entry of last?.edits ?? []) {
    if (Object.is(entry.requested, entry.accepted)) continue;
    out.push(why("adjusted", "limits", { field: entry.field, requested: entry.requested, accepted: entry.accepted }));
    // Only said when the accepted value IS a limit that the request went past, and no policy changed that field: an exact match, not a guess.
    const past = (r) => (r.reason.startsWith("min-") ? entry.requested < r.value : r.reason.startsWith("max-") ? entry.requested > r.value : false);
    const limit = (constraints ?? []).find((r) => !changedByPolicy.has(entry.field) && r.value === entry.accepted && r.reason.endsWith(entry.field) && past(r));
    if (limit) out.push(why("size-limit", "limits", { limit: limit.reason, field: entry.field, value: limit.value, source: limit.source }));
  }
  return out;
};

const geometryOf = (state, id, context) => {
  const win = state.windows[id];
  const limits = limitsOf(state, id);
  const reasons = [...limits.reasons];
  if (limits.reasons.length === 0) reasons.push(why("unconstrained", "info"));
  if (positionedBy(state, win) !== "placement") reasons.push(why("placement-ignored", "info", { positionedBy: positionedBy(state, win) }));
  else reasons.push(...snapReasons(state));
  reasons.push(...lastReasons(context.last, limits.reasons));
  return { value: limits.limiting.length > 0, limited: limits.limiting.length > 0, limiting: limits.limiting, reasons };
};

// ------------------------------------------------------------------ rules

const rulesOf = (state, id) => {
  const found = rulesFor(state, id);
  const win = state.windows[id];
  const rules = state.config.rules ?? [];
  const continuous = effectiveRules(state, win, { lifetime: "continuous" });
  // Who decides each continuous field: the last effective rule that sets it (the highest priority).
  const winner = {};
  for (const index of continuous) for (const field of Object.keys(rules[index].set ?? {})) winner[field] = rules[index].id;
  const governed = found.governed ?? {};
  const STRUCTURAL = ["workspace", "mode", "layer", "status", "placement"];
  const matched = found.matching.map((view) => {
    const reasons = [why("matched", "info", { rule: view.id })];
    if (!view.enabled) reasons.push(why("disabled", "blocks", { rule: view.id }));
    else {
      reasons.push(why("effective", "allows", { rule: view.id }));
      if (view.lifetime === "creation") reasons.push(why("creation-only", "info", { rule: view.id }));
      else {
        for (const field of Object.keys(view.set)) {
          // A user's own edit holds the field against every rule; among the rules, only the winner would govern it.
          const held = governed[field]?.state === "overridden";
          if (held) reasons.push(why("overridden-by-user", "blocks", { rule: view.id, field }));
          if (winner[field] !== view.id) reasons.push(why("outranked", "blocks", { rule: view.id, field, by: winner[field] }));
          else if (!held && governed[field]?.state === "displaced") reasons.push(why("displaced", "blocks", { rule: view.id, field, current: governed[field].current }));
          else if (!held && governed[field]?.state === "applied") reasons.push(why("governing", "limits", { rule: view.id, field }));
          if (winner[field] === view.id && win.policy?.[field]?.requested !== undefined) reasons.push(why("lease-adjusted", "info", { rule: view.id, field, requested: win.policy[field].requested, applied: win.policy[field].applied }));
          if (winner[field] === view.id && STRUCTURAL.includes(field) && win.workspace === null) reasons.push(why("hidden-in-scratchpad", "blocks", { rule: view.id, field }));
          if (winner[field] === view.id && field === "anchor" && view.set.anchor?.to !== undefined && !Object.hasOwn(state.windows, view.set.anchor.to)) reasons.push(why("anchor-target-missing", "blocks", { rule: view.id }));
        }
      }
    }
    return { rule: view.id, index: view.index, enabled: view.enabled, priority: view.priority, lifetime: view.lifetime, reasons };
  });
  // What each governed field is now: a lease, a claim by the user, an override, or a field the system moved away from its rule.
  const leases = Object.entries(governed).map(([field, g]) => ({ field, ...g, ...(win.policy?.[field]?.requested === undefined ? {} : { requested: win.policy[field].requested }) }));
  const claimed = leases.filter((l) => l.state === "claimed").map((l) => why("claimed-by-user", "info", { field: l.field, keys: l.keys }));
  const limiting = matched.filter((entry) => entry.reasons.some((r) => r.reason === "governing" && r.field === "constraints")).map((entry) => entry.rule);
  const overridden = matched.flatMap((entry) => entry.reasons.filter((r) => r.reason === "outranked" || r.reason === "overridden-by-user").map((r) => ({ rule: entry.rule, field: r.field, reason: r.reason, ...(r.by ? { by: r.by } : {}) })));
  return {
    value: limiting.length > 0,
    matching: found.matching,
    effective: found.effective,
    governed: found.governed,
    matched,
    suppressed: matched.filter((entry) => !entry.enabled).map((entry) => entry.rule),
    overridden,
    limiting,
    leases,
    reasons: [...matched.flatMap((entry) => entry.reasons), ...claimed],
  };
};

// ------------------------------------------------------------------ geometry: requested, accepted, measured

const measurement = (state, id, { measured, stale = false } = {}) => {
  if (!isVisible(state, id)) return { ok: false, reason: "not-shown", category: "missing" };
  const m = measured?.[id];
  const usable = m && FIELDS.every((field) => finite(m[field]));
  if (!usable) return { ok: false, reason: "unmeasured", category: "missing" };
  const rect = { x: m.x, y: m.y, width: m.width, height: m.height };
  return stale ? { ok: false, reason: "stale", category: "missing", stale: true, previous: rect } : { ok: true, rect, source: "measured" };
};

const requestOf = (last) =>
  last
    ? { command: last.command, fields: { ...last.fields }, outcome: last.outcome, ...(last.reason ? { reason: last.reason, category: last.category } : {}), edits: last.edits ?? [], ...(last.via ? { via: last.via } : {}) }
    : null;

// ------------------------------------------------------------------ public

/**
 * The facts about one window. `context` is what only a manager knows: `measured` (a renderer's measurement by id) and
 * `stale` (a render is still pending, so it describes the previous state), `stage` (for resolving `"center"`), `last`
 * (the last geometry request for the window: `{ command, fields, outcome, edits, policies }`) and `policies` (the registered
 * geometry policies as data). Returns `{ ok: false, outcome: "rejected", reason: "unknown-window", category: "missing" }` for an unknown id.
 */
export const inspectWindow = (state, id, context = {}) => {
  if (!has(state, id)) return { ...MISSING };
  const win = state.windows[id];
  const limits = limitsOf(state, id);
  const visibility = visibilityOf(state, id);
  const focus = focusOf(state, id, context.extensions);
  const modal = modalTarget(state, id);
  const rules = rulesFor(state, id);
  return {
    ok: true,
    id,
    role: win.role,
    mode: win.mode,
    status: win.status,
    workspace: win.workspace,
    positionedBy: positionedBy(state, win),
    geometry: {
      requested: requestOf(context.last),
      accepted: { ...win.placement },
      measured: measurement(state, id, context),
      resolved: windowGeometry(state, id, { measured: context.measured, stage: context.stage, stale: context.stale }),
    },
    limits: { constraints: limits.constraints, limiting: limits.limiting.map((r) => r.reason), sources: Object.fromEntries(limits.reasons.map((r) => [r.field, r.source])) },
    snapping: snapOf(state),
    visibility: { visible: visibility.visible, presented: visibility.presented },
    focus: { focused: focus.focused, canFocus: focus.canFocus, inFocusOrder: focus.inFocusOrder },
    blocked: modal === id ? { blocked: false } : { blocked: true, by: modal },
    rules: { matching: rules.matching, effective: rules.effective, governed: rules.governed },
    policies: { registered: context.policies ?? [], last: context.last?.policies ?? null },
  };
};

/**
 * Why a window is where it is, shown or hidden, focusable or not, positioned by what, and which rules and policies took
 * part. With `topic` (`"geometry"`, `"visibility"`, `"focus"`, `"mode"` or `"rules"`) just that one: `{ ok, id, topic, ...answer }`.
 * Each answer carries `value` and coded `reasons`. An unknown id is a `missing` rejection; an unknown topic is a `TypeError`.
 */
export const explainWindow = (state, id, { topic, ...context } = {}) => {
  if (topic !== undefined && !EXPLAIN_TOPICS.includes(topic)) throw new TypeError(`explain: topic is one of ${EXPLAIN_TOPICS.join(", ")}.`);
  if (!has(state, id)) return { ...MISSING };
  const answer = {
    geometry: () => geometryOf(state, id, context),
    visibility: () => visibilityOf(state, id),
    focus: () => focusOf(state, id, context.extensions),
    mode: () => modeOf(state, id),
    rules: () => rulesOf(state, id),
  };
  if (topic !== undefined) return { ok: true, id, topic, ...answer[topic]() };
  return { ok: true, id, ...Object.fromEntries(EXPLAIN_TOPICS.map((name) => [name, answer[name]()])) };
};


/** The relevant facts about a command's target window, as background (never offered as the cause). */
const contextOf = (state, id, command) => {
  const out = [];
  const visibility = visibilityOf(state, id);
  out.push(...visibility.reasons.filter((r) => r.effect === "blocks"));
  const modal = modalTarget(state, id);
  if (modal !== id) out.push(why("blocked-by-modal", "blocks", { modal }));
  if (command?.type === "window/move" || command?.type === "window/resize" || command?.type === "window/detach") {
    const positioned = positionedBy(state, state.windows[id]);
    if (positioned !== "placement") out.push(why("placement-ignored", "info", { positionedBy: positioned }));
    if (positioned === "layout") out.push(why("tiled-by-layout", "info", { layout: state.workspaces[state.windows[id].workspace]?.layout?.type }));
  }
  return out;
};

/**
 * Explain one finished dry-run `result` of `command` against `state`: `{ ok: true, dryRun: true, available, command, target?,
 * wouldBe, because, context }`. `ok` says the explanation was produced; `wouldBe` is what dispatching the command would
 * return (`{ ok, outcome, reason?, category?, detail?, edits?, policies? }`, the standard result contract, without the
 * state); `available` is `wouldBe.ok`. `because` holds only what the dry run produced (the rejection, the adjustments,
 * the policies that really limited the result); `context` is the target window's current state, listed as background.
 */
export const explainResult = (state, command, result) => {
  const id = has(state, command?.id) ? command.id : undefined;
  const because = [];
  if (!result.ok) {
    // The rejection's own reason is the reason; it is whatever the dry run really said.
    because.push(why(result.reason, "blocks", result.detail === undefined ? {} : { detail: result.detail }));
  } else {
    const limits = id ? limitsOf(state, id).reasons : [];
    because.push(...lastReasons({ policies: result.policies, edits: result.edits }, limits));
  }
  const wouldBe = {
    ok: result.ok,
    outcome: result.outcome,
    ...(result.ok ? { edits: result.edits } : { reason: result.reason, category: result.category, ...(result.detail === undefined ? {} : { detail: result.detail }) }),
    ...(result.policies === undefined ? {} : { policies: result.policies }),
  };
  return {
    ok: true,
    dryRun: true,
    command: typeof command?.type === "string" ? command.type : undefined,
    ...(id === undefined ? {} : { target: id }),
    ...(typeof command?.namespace === "string" ? { namespace: command.namespace } : {}),
    available: result.ok,
    wouldBe,
    because,
    context: id === undefined ? [] : contextOf(state, id, command),
  };
};

/** `explainResult` for a dry run `update` makes itself (built-in handlers, plus `extensions`). Never changes anything. */
export const explainCommand = (state, command, extensions) => explainResult(state, command, update(state, command, extensions));

/**
 * The extension-data slot as facts: `{ ok: true, namespaces: [{ namespace, version, registered, bytes, supported? }] }`, in
 * state order. `version` is the schema version the value was written at (0 when no registration stamped one); `registered` says whether
 * a registration (`context.registered`, the manager's `extensionNamespaces`) covers it, and `supported` is the version that
 * registration is at. `bytes` is the size of the value as JSON.
 */
export const inspectExtensions = (state, context = {}) => {
  const registered = new Map((context.registered ?? []).map((item) => [item.namespace, item.version]));
  const slot = state.extensions ?? {};
  return {
    ok: true,
    namespaces: Object.keys(slot).map((namespace) => ({
      namespace,
      version: slot[namespace].version,
      registered: registered.has(namespace),
      ...(registered.has(namespace) ? { supported: registered.get(namespace) } : {}),
      bytes: new TextEncoder().encode(JSON.stringify(slot[namespace].value)).length,
    })),
  };
};
