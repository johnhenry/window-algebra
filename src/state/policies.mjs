/**
 * The geometry policy pipeline: one deterministic composition point for the geometry a floating window is
 * proposed to take (`window/move`, `window/resize`, `window/detach`, and the snap path, which is a resize).
 *
 * Hosts register ordered policies instead of competing for the same command handler:
 *
 * - a **preference** (`kind: "preference"`, `prefer(rect, ctx)`) says where the window would like to be
 *   (grid snapping, edge magnets). Preferences carry a `weight` and answer with a group of fields; answers are
 *   taken heaviest first (a tie goes to the policy listed first) and an answer is accepted whole or not at all: it is
 *   suppressed when one of its fields was already decided, with another value, by a heavier accepted answer. A
 *   preference can be skipped (`command.bypass`) and is overridden by a requirement. The adapter's edge magnet is a
 *   built-in preference named `magnet` (weight 1, listed after every host policy) that is active only for a command
 *   carrying `magnet` data.
 * - a **requirement** (`kind: "requirement"`, `constrain(rect, ctx)` and/or `check(rect, ctx)`) must hold for the
 *   final geometry (stage bounds, a visibility rule). Requirements run after every preference, are repaired by
 *   `constrain` until they agree, and every `check` is run on the final proposal, so a later policy cannot undo one.
 *   A requirement may also have `checkAll(ctx)`, run once per command after every window (root and companions, after size limits) is final,
 *   over the whole joint proposal (`ctx.proposal`); every hook gets `ctx.proposal` (the edit as it stands) and `ctx.root` (the edited window).
 *   They cannot be bypassed. Requirements that cannot hold together reject the command.
 * - any policy may add `companions(rect, ctx)`: edits to other windows, applied atomically with the primary one. With
 *   `companionDepth` above 1 the companions' own `companions` are followed too (bounded, cycle-checked, still atomic).
 *
 * It is a set of command handlers (`createGeometryPipeline(policies).extensions`) wrapping the built-in ones, so it
 * works in the pure `update`, `batch`, `replay`, simulations and the manager alike, with no manager involved, and
 * knows nothing about Constrain or any solver.
 *
 * Pure: policies must be functions of their arguments (the proposed rect, the intent, the state).
 */
import { update, JOINT } from "./update.mjs";
import { edit } from "./outcome.mjs";
import { inTiledBase } from "./queries.mjs";
import { positionedBy } from "../geometry/space.mjs";
import { constrainSize } from "../geometry/rect.mjs";
import { validIntent, implicitIntent } from "./gesture.mjs";
import { magnetize, magnetizeResize } from "../interaction/snap.mjs";

const FIELDS = Object.freeze(["x", "y", "width", "height"]);
const MOVE_FIELDS = Object.freeze(["x", "y"]);
/** The commands whose proposed geometry runs through the pipeline. */
export const PIPELINE_COMMANDS = Object.freeze(["window/move", "window/resize", "window/detach"]);
/** The two kinds of policy. */
export const POLICY_KINDS = Object.freeze(["preference", "requirement"]);

/** The most hops a companion chain may be followed (`companionDepth`); 1, the default, is the edited window's own companions only. */
export const MAX_COMPANION_DEPTH = 16;

const finite = (value) => typeof value === "number" && Number.isFinite(value);
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isExtentField = (field) => field === "width" || field === "height";
const validValue = (field, value) => finite(value) && (!isExtentField(field) || value >= 0);

/** An error a policy caused, carried to a rejection. */
class PolicyFault extends Error {
  constructor(reason, category, detail) {
    super(reason);
    this.reason = reason;
    this.category = category;
    this.detail = detail;
  }
}

/**
 * Validate and freeze a list of policies. Programmer errors throw `TypeError` (this runs when a manager or
 * pipeline is built, not per command).
 */
export const normalizePolicies = (list) => {
  if (!Array.isArray(list)) throw new TypeError("policies must be an array of geometry policies.");
  const names = new Set();
  return Object.freeze(
    list.map((policy, order) => {
      if (!isObject(policy)) throw new TypeError(`policies[${order}] must be an object.`);
      const { name } = policy;
      if (typeof name !== "string" || name === "") throw new TypeError(`policies[${order}] needs a non-empty string name.`);
      if (names.has(name)) throw new TypeError(`Duplicate geometry policy "${name}".`);
      names.add(name);
      const kind = policy.kind ?? "preference";
      if (!POLICY_KINDS.includes(kind)) throw new TypeError(`Geometry policy "${name}": kind must be "preference" or "requirement".`);
      for (const key of ["prefer", "constrain", "check", "checkAll", "companions", "applies"]) {
        if (policy[key] !== undefined && typeof policy[key] !== "function") throw new TypeError(`Geometry policy "${name}": ${key} must be a function.`);
      }
      if (kind === "preference") {
        if (!policy.prefer) throw new TypeError(`Geometry policy "${name}": a preference needs prefer(rect, ctx).`);
        if (policy.constrain || policy.check || policy.checkAll) throw new TypeError(`Geometry policy "${name}": constrain, check and checkAll belong to a requirement.`);
        if (policy.weight !== undefined && !(finite(policy.weight) && policy.weight > 0)) throw new TypeError(`Geometry policy "${name}": weight must be a positive number.`);
      } else {
        if (!policy.constrain && !policy.check && !policy.checkAll) throw new TypeError(`Geometry policy "${name}": a requirement needs constrain(rect, ctx), check(rect, ctx) or checkAll(ctx).`);
        if (policy.prefer || policy.weight !== undefined) throw new TypeError(`Geometry policy "${name}": prefer and weight belong to a preference.`);
      }
      return Object.freeze({
        name,
        kind,
        order,
        ...(kind === "preference" ? { weight: policy.weight ?? 1 } : {}),
        ...(policy.prefer ? { prefer: policy.prefer } : {}),
        ...(policy.constrain ? { constrain: policy.constrain } : {}),
        ...(policy.check ? { check: policy.check } : {}),
        ...(policy.checkAll ? { checkAll: policy.checkAll } : {}),
        ...(policy.companions ? { companions: policy.companions } : {}),
        ...(policy.applies ? { applies: policy.applies } : {}),
      });
    }),
  );
};

/** The registered policies as data (what #28's explain needs): name, kind, weight, order and the hooks each has. */
export const describePolicies = (policies) =>
  normalizePolicies(policies).map((p) => ({
    name: p.name,
    kind: p.kind,
    order: p.order,
    ...(p.weight === undefined ? {} : { weight: p.weight }),
    hooks: ["prefer", "constrain", "check", "checkAll", "companions", "applies"].filter((hook) => p[hook]),
  }));

const pick = (source, fields) => {
  const out = {};
  for (const field of fields) if (finite(source?.[field])) out[field] = source[field];
  return out;
};

const kindOf = (command, intent) => (intent.kind === "snap" ? "snap" : command.type === "window/detach" ? "detach" : command.type === "window/move" ? "move" : "resize");

const sameFinite = (a, b) => FIELDS.every((field) => !finite(b[field]) || Object.is(a[field], b[field]));

/**
 * Read a policy's answer as a partial rect restricted to the `editable` fields. Unknown keys and invalid numbers
 * are the policy's fault (`invalid-policy-result`); a field the proposal cannot change (a move's size, a
 * placement that is not a number) is ignored.
 */
const readAnswer = (policy, answer, editable, hook = "prefer") =>
  guard(policy, hook, () => {
    if (answer === undefined || answer === null) return {};
    if (!isObject(answer)) throw new PolicyFault("invalid-policy-result", "failed", { policy: policy.name, expected: "an object with some of x, y, width, height, or nothing" });
    const out = {};
    for (const [field, value] of Object.entries(answer)) {
      if (!FIELDS.includes(field)) throw new PolicyFault("invalid-policy-result", "failed", { policy: policy.name, field });
      if (value === undefined) continue;
      if (!validValue(field, value)) throw new PolicyFault("invalid-policy-result", "failed", { policy: policy.name, field, value: String(value) });
      if (editable.includes(field)) out[field] = value;
    }
    return out;
  });

/** Run `fn`, which touches a policy's code or its answer (a getter can throw too): any failure that is not already a `PolicyFault` is `policy-threw`. */
function guard(policy, hook, fn) {
  try {
    return fn();
  } catch (error) {
    if (error instanceof PolicyFault) throw error;
    throw new PolicyFault("policy-threw", "failed", { policy: policy.name, hook });
  }
}

const call = (policy, hook, ...args) => guard(policy, hook, () => policy[hook](...args));

const frozen = (rect) => Object.freeze({ ...rect });

const copyDeep = (value) => {
  if (Array.isArray(value)) return Object.freeze(value.map(copyDeep));
  if (isObject(value)) return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copyDeep(item)])));
  return value;
};

const views = new WeakMap();
const readonlyTraps = {
  get(target, key) {
    const value = Reflect.get(target, key);
    if (value === null || typeof value !== "object") return value;
    const own = Reflect.getOwnPropertyDescriptor(target, key);
    return own && !own.configurable && !own.writable ? value : readonly(value);
  },
  set: () => false,
  defineProperty: () => false,
  deleteProperty: () => false,
  setPrototypeOf: () => false,
};
/** A read-only view of `value` (lazily, so it costs nothing per command): a policy can read the caller's state and never change it. */
const readonly = (value) => {
  if (value === null || typeof value !== "object") return value;
  let view = views.get(value);
  if (!view) {
    view = new Proxy(value, readonlyTraps);
    views.set(value, view);
  }
  return view;
};

/** Run every requirement's check on `current`; throws the `PolicyFault` of the first that fails. */
const verify = (current, ctx, requirements, editable) => {
  const repairs = requirements.filter((policy) => policy.constrain);
  for (const policy of requirements) {
    // A requirement with only `checkAll` has nothing to say about one window: it judges the joint proposal (`verifyAll`).
    if (!policy.check && !policy.constrain) continue;
    let verdict;
    if (policy.check) {
      verdict = call(policy, "check", frozen(current), ctx);
    } else {
      // A requirement with only `constrain` holds when its own repair leaves the rect alone.
      const repaired = readAnswer(policy, call(policy, "constrain", frozen(current), ctx), editable, "constrain");
      verdict = FIELDS.every((field) => repaired[field] === undefined || Object.is(repaired[field], current[field]));
    }
    const read = readVerdict(policy, verdict);
    if (read.ok) continue;
    const detail = { ...read.given, policy: policy.name };
    if (policy.constrain) throw new PolicyFault("incompatible-requirements", "conflict", { ...detail, policies: [policy.name, ...repairs.map((p) => p.name).filter((n) => n !== policy.name)] });
    // A check names its own reason in `detail.reason`; the rejection's reason stays the stable `policy-violation`.
    throw new PolicyFault("policy-violation", "conflict", read.reason === undefined ? detail : { ...detail, reason: read.reason });
  }
};

/** A check's answer (`true`, or `{ ok, reason?, detail? }`) as `{ ok, reason, given }`; reading it is guarded like any call into a policy. */
const readVerdict = (policy, verdict) =>
  guard(policy, "check", () => {
    const ok = verdict === true || verdict?.ok === true;
    const reason = typeof verdict?.reason === "string" && verdict.reason ? verdict.reason : undefined;
    const given = isObject(verdict?.detail) ? { ...verdict.detail } : {};
    return { ok, reason, given };
  });

/**
 * Every requirement's `checkAll`, once, on the final joint proposal (`ctx.proposal` holds every window of the edit as it
 * will be stored). The first that fails rejects the command: `policy-violation`, `detail.reason` from the policy.
 */
const verifyAll = (ctx, requirements) => {
  for (const policy of requirements) {
    if (!policy.checkAll) continue;
    const read = readVerdict(policy, call(policy, "checkAll", ctx));
    if (read.ok) continue;
    const detail = { ...read.given, policy: policy.name };
    throw new PolicyFault("policy-violation", "conflict", read.reason === undefined ? detail : { ...detail, reason: read.reason });
  }
};

/**
 * Repair `rect` with the requirements' `constrain` hooks until they agree, then run every `check` on the result.
 * Returns the final rect and which requirement last changed each field. Throws a `PolicyFault` for requirements
 * that cannot hold together (`incompatible-requirements`) or a failed check (`policy-violation`).
 */
const settle = (rect, ctx, requirements, editable, board) => {
  const repairs = requirements.filter((policy) => policy.constrain);
  const changedBy = {};
  let current = rect;
  let moved = [];
  for (let pass = 0; pass <= repairs.length; pass += 1) {
    moved = [];
    for (const policy of repairs) {
      const next = { ...current, ...readAnswer(policy, call(policy, "constrain", frozen(current), at(ctx, board, current)), editable, "constrain") };
      let changed = false;
      for (const field of FIELDS) {
        if (!Object.is(next[field], current[field])) {
          changed = true;
          changedBy[field] = policy.name;
        }
      }
      if (changed) moved.push(policy.name);
      current = next;
    }
    if (moved.length === 0) break;
  }
  if (moved.length > 0) throw new PolicyFault("incompatible-requirements", "conflict", { policies: moved, reason: "the requirements keep changing each other's result" });
  verify(current, at(ctx, board, current), requirements, editable);
  return { rect: current, changedBy };
};

/**
 * `ctx` as a hook sees it while `rect` is what the window `ctx.id` is being settled at: `proposal` is the whole edit as it
 * stands (every window already decided, in `board`, and this one at `rect`), a read-only `{ [id]: rect }`.
 */
const at = (ctx, board, rect) => {
  const proposal = {};
  for (const [id, entry] of board) proposal[id] = frozen(entry);
  proposal[ctx.id] = frozen(rect);
  return Object.freeze({ ...ctx, proposal: Object.freeze(proposal) });
};

const bypassOf = (command) => {
  const { bypass } = command;
  if (bypass === true) return { all: true, names: new Set() };
  if (Array.isArray(bypass)) return { all: false, names: new Set(bypass.filter((name) => typeof name === "string")) };
  return { all: false, names: new Set() };
};

const MAGNET = "magnet";

/** The magnet data a command carries (`{ distance, targets }`), or null when it has none that is usable. */
const magnetOf = (command) => {
  const magnet = command?.magnet;
  if (!isObject(magnet) || !finite(magnet.distance) || !(magnet.distance > 0) || !Array.isArray(magnet.targets)) return null;
  return magnet;
};

const FLIP = { e: "w", w: "e", ne: "nw", nw: "ne", se: "sw", sw: "se" };

const close = (a, b) => Math.abs(a - b) < 1e-6;

/**
 * Keeping a resize anchored after the requirements changed a size. A resize that grabs the west (north) edge moves `x` (`y`)
 * so the east (south) edge stays put; a centered one moves it so the center stays put. When a requirement then gives the
 * window another width (height), the position is recomputed from that same fixed edge (or center). Only for a resize that
 * really was anchored that way (read from the proposal and the window as it is), and a requirement that moved the position
 * itself wins. `null` when nothing moves.
 */
const reanchor = (proposal, final, current, kind, intent) => {
  if (kind !== "resize" || !intent.edge || intent.edge === "pinch") return null;
  // The grabbed edge is physical; positions are measured from the inline-start edge, so an rtl stage is mirrored.
  const edge = intent.direction === "rtl" ? intent.edge.replace(/[ew]/, (side) => FLIP[side]) : intent.edge;
  const out = {};
  for (const [position, size, low] of [["x", "width", "w"], ["y", "height", "n"]]) {
    if (![proposal, final, current].every((rect) => finite(rect[position]) && finite(rect[size]))) continue;
    if (close(proposal[size], final[size]) || !close(proposal[position], final[position])) continue;
    if (!close(proposal[size], current[size]) && close(proposal[position] + proposal[size] / 2, current[position] + current[size] / 2)) {
      out[position] = proposal[position] + proposal[size] / 2 - final[size] / 2;
    } else if (edge.includes(low) && close(proposal[position] + proposal[size], current[position] + current[size])) {
      out[position] = proposal[position] + proposal[size] - final[size];
    }
  }
  return Object.keys(out).length ? out : null;
};

/**
 * The built-in edge magnet: a preference (weight 1, listed after every host policy) that pulls the proposal's edges onto
 * the edges of `command.magnet.targets` (rects in the window's own coordinates) within `command.magnet.distance`. It
 * answers only when something snapped, and only for a move or a resize with a grabbed edge.
 */
const magnetPrefer = (rect, ctx) => {
  const { distance, targets } = ctx.command.magnet;
  const others = targets.filter((target) => isObject(target) && FIELDS.every((field) => finite(target[field])));
  if (!others.length) return null;
  let next;
  if (ctx.kind === "move") {
    next = magnetize(pick(rect, FIELDS), others, { magnet: distance });
  } else if (ctx.kind === "resize" && ctx.intent.edge && ctx.intent.edge !== "pinch") {
    // The grabbed edge is physical; `rect` is in the window's own coordinates, where an rtl stage is mirrored.
    const edge = ctx.intent.direction === "rtl" ? ctx.intent.edge.replace(/[ew]/, (side) => FLIP[side]) : ctx.intent.edge;
    next = magnetizeResize(pick(rect, FIELDS), others, edge, { magnet: distance });
  } else {
    return null;
  }
  const answer = {};
  for (const field of ctx.kind === "move" ? MOVE_FIELDS : FIELDS) if (!Object.is(next[field], rect[field])) answer[field] = next[field];
  return Object.keys(answer).length ? answer : null;
};

/**
 * Apply a window's own size limits (`constraints`: min/max, aspect ratio, increments; rule-applied or overridden ones are in the
 * record too) to `rect`, the way `window/resize` will when it stores it, so what is derived from this rect already reflects them.
 * A move keeps its size and is never limited. The requirements are consulted on the limited rect once (they win where they move
 * the size again, and the stored-geometry check after the command settles any disagreement). `{ rect, limited, changedBy }`.
 */
const limit = (win, rect, kind, ctx, requirements, editable, board) => {
  if (kind === "move" || !win.constraints || !finite(rect.width) || !finite(rect.height)) return { rect, limited: false, changedBy: {} };
  const clamp = (value) => ({ ...value, ...constrainSize({ width: value.width, height: value.height }, win.constraints) });
  const first = clamp(rect);
  if (Object.is(first.width, rect.width) && Object.is(first.height, rect.height)) return { rect, limited: false, changedBy: {} };
  const settled = settle(first, ctx, requirements, editable, board).rect;
  const final = finite(settled.width) && finite(settled.height) ? clamp(settled) : settled;
  // The second clamp may take back what a requirement just repaired: the requirements must still hold for what is left
  // (a `constrain` that would repair it again is `incompatible-requirements`, a `check` that fails is `policy-violation`).
  if (!Object.is(final.width, settled.width) || !Object.is(final.height, settled.height)) verify(final, at(ctx, board, final), requirements, editable);
  const changedBy = {};
  for (const field of ["width", "height"]) if (!Object.is(final[field], rect[field])) changedBy[field] = "size-limits";
  return { rect: final, limited: true, changedBy };
};

const placeKeyOf = (win) => FIELDS.map((field) => String(win.placement?.[field])).join("|");

/**
 * The ids of windows positioned by their `placement` whose rect (x, y, width, height) differs from before, or that are new.
 * A status, workspace, output or mode change that leaves every rect alone is not a change of geometry.
 */
const changedFloating = (before, after) => {
  const out = [];
  for (const [id, win] of Object.entries(after.windows)) {
    if (positionedBy(after, win) !== "placement") continue;
    const prior = Object.hasOwn(before.windows, id) ? before.windows[id] : undefined;
    if (!prior || FIELDS.some((field) => !Object.is(prior.placement?.[field], win.placement?.[field]))) out.push(id);
  }
  return out;
};

/** Build the extension handlers that run the pipeline. */
export const createGeometryPipeline = (given, { extensions: inner, companionDepth = 1 } = {}) => {
  if (!Number.isInteger(companionDepth) || companionDepth < 1 || companionDepth > MAX_COMPANION_DEPTH) {
    throw new TypeError(`companionDepth must be an integer from 1 to ${MAX_COMPANION_DEPTH} (1: only the edited window's own companions).`);
  }
  const policies = normalizePolicies(given);
  if (policies.some((policy) => policy.name === MAGNET)) throw new TypeError(`Geometry policy name "${MAGNET}" is reserved for the built-in edge magnet.`);
  const builtin = Object.freeze({ name: MAGNET, kind: "preference", order: policies.length, weight: 1, prefer: magnetPrefer });
  const everything = Object.freeze([...policies, builtin]);
  /** The command through whatever would have handled it without the pipeline (the built-in, or the host's own). */
  const base = (state, command) => update(state, command, inner);
  const asOut = (result, policiesInfo) => ({ state: result.state, events: result.events, effects: result.effects, edits: result.edits ?? [], ...(policiesInfo === undefined ? {} : { policies: policiesInfo }) });
  const rejection = (state, command, fault, info) => ({
    state,
    events: [{ type: "command/rejected", command: command.type, id: command.id, reason: fault.reason, category: fault.category, ...(fault.detail === undefined ? {} : { detail: fault.detail }) }],
    effects: [],
    policies: info,
  });
  const orderOf = (name) => everything.find((p) => p.name === name).order;
  /** The depth a command runs with: the one the manager logged with it (so a replay follows the original), else the configured one. */
  const depthOf = (command) => (Number.isInteger(command.companionDepth) && command.companionDepth >= 1 && command.companionDepth <= MAX_COMPANION_DEPTH ? command.companionDepth : companionDepth);

  const handler = (state, command) => {
    // No policy and no magnet data: the pipeline has no opinion, and the command is exactly what it would have been.
    const magnet = magnetOf(command);
    if (policies.length === 0 && !magnet) return asOut(base(state, command));
    const candidates = magnet ? everything : policies;
    const skipped = (reason) => asOut(base(state, command), { kind: undefined, effective: [], suppressed: candidates.map((p) => ({ name: p.name, kind: p.kind, reason })), bypassed: reason });
    const win = Object.hasOwn(state.windows, command.id) ? state.windows[command.id] : undefined;
    // Anything the built-in handler would refuse is its to refuse (unknown window, invalid values, bad intent).
    if (!win) return skipped("missing");
    if (command.intent !== undefined && !validIntent(command.intent)) return skipped("invalid-intent");
    for (const field of FIELDS) if (command[field] !== undefined && command[field] !== null && !(validValue(field, command[field]) || (command[field] === "center" && !isExtentField(field)))) return skipped("invalid-geometry");
    const given = command.intent ?? implicitIntent(command);
    // A cancel (or any restore) puts windows back exactly where they were: no policy is consulted.
    if (given.phase === "cancel" || given.phase === "restore") return restoring(state, command, skipped, given);
    // Tiled windows are positioned by their layout.
    if (command.type !== "window/detach" && inTiledBase(state, win)) return skipped("tiled");

    // What a policy is told is a copy: the logged command and the caller's state can never be changed from a policy.
    const frozenCommand = copyDeep(command);
    const intent = frozenCommand.intent ?? copyDeep(given);
    const kind = kindOf(command, intent);
    const editable = kind === "move" ? MOVE_FIELDS : FIELDS;
    const current = pick(win.placement, FIELDS);
    const requested = pick(command, FIELDS);
    const start = { ...current, ...requested };
    // A field the command sets to something that is not a number ("center", a CSS length) is closed to policies.
    for (const field of FIELDS) if (command[field] !== undefined && command[field] !== null && !finite(command[field])) delete start[field];
    const open = editable.filter((field) => finite(start[field]));
    const view = readonly(state);
    // `proposal` (every window of this edit as it stands) is put on a copy of this per hook call (see `at`); `root` names the edited window.
    const baseCtx = Object.freeze({ state: view, id: win.id, root: win.id, window: readonly(win), kind, intent, command: frozenCommand, current: frozen(current), requested: frozen(start) });
    const board = new Map([[win.id, frozen(start)]]);
    const ctx = at(baseCtx, board, start);

    const { all, names } = bypassOf(command);
    const suppressed = [];
    const active = [];
    let info = { kind, phase: intent.phase, effective: [], suppressed };
    try {
      for (const policy of candidates) {
        if (policy.kind === "preference" && (all || names.has(policy.name))) {
          suppressed.push({ name: policy.name, kind: policy.kind, reason: "bypassed" });
        } else if (policy.applies && !call(policy, "applies", ctx)) {
          suppressed.push({ name: policy.name, kind: policy.kind, reason: "not-applicable" });
        } else {
          active.push(policy);
        }
      }
      // Requirements always hold: a bypass that names one (or `true`, which means every preference) never reaches it.
      const refusedBypass = policies.filter((policy) => policy.kind === "requirement" && names.has(policy.name)).map((policy) => policy.name);
      if (refusedBypass.length) info = { ...info, refusedBypass };
      const reqs = active.filter((p) => p.kind === "requirement");

      // Preferences answer with a group of fields. Answers are taken heaviest first (a tie goes to the policy listed
      // first); one is accepted whole unless a field of it was already decided, with another value, by a heavier
      // accepted answer, in which case the whole answer is suppressed. An answer that wants the requested value votes too.
      const answers = [];
      for (const policy of active.filter((p) => p.kind === "preference")) {
        const answer = readAnswer(policy, call(policy, "prefer", frozen(start), ctx), open, "prefer");
        if (Object.keys(answer).length) answers.push({ policy, answer });
      }
      answers.sort((a, b) => b.policy.weight - a.policy.weight || a.policy.order - b.policy.order);
      const decided = {};
      const lost = [];
      const accepted = [];
      for (const entry of answers) {
        const clash = Object.entries(entry.answer).find(([field, value]) => field in decided && !Object.is(decided[field].value, value));
        if (clash) {
          lost.push({ name: entry.policy.name, fields: Object.keys(entry.answer), by: decided[clash[0]].policy.name });
          continue;
        }
        for (const [field, value] of Object.entries(entry.answer)) decided[field] ??= { value, policy: entry.policy };
        accepted.push(entry);
      }
      const proposal = { ...start, ...Object.fromEntries(Object.entries(decided).map(([field, item]) => [field, item.value])) };

      let settled = settle(proposal, baseCtx, reqs, open, board);
      const anchored = reanchor(proposal, settled.rect, current, kind, intent);
      if (anchored) {
        // The requirements hold for the re-anchored position too (and win over it where they move it again).
        const again = settle({ ...settled.rect, ...anchored }, baseCtx, reqs, open, board);
        settled = { rect: again.rect, changedBy: { ...settled.changedBy, ...again.changedBy } };
      }
      // The window's own size limits (`constraints`, rule-applied ones included) are part of what it will be: apply them now, so
      // everything derived from this rect (companions, `ctx.proposal`) already reflects them. A move keeps its size.
      const limited = limit(win, settled.rect, kind, baseCtx, reqs, open, board);
      const final = limited.rect;
      if (limited.limited) settled = { rect: final, changedBy: { ...settled.changedBy, ...limited.changedBy } };
      board.set(win.id, frozen(final));

      // A preference whose accepted value did not survive the requirements is suppressed, naming the requirement.
      for (const entry of accepted) {
        const kept = Object.keys(entry.answer).filter((field) => Object.is(final[field], entry.answer[field]));
        for (const field of Object.keys(entry.answer)) {
          if (!kept.includes(field)) suppressed.push({ name: entry.policy.name, kind: "preference", reason: "overridden", fields: [field], by: settled.changedBy[field] });
        }
        info.effective.push({ name: entry.policy.name, kind: "preference", weight: entry.policy.weight, fields: kept.filter((field) => !Object.is(final[field], start[field])) });
      }
      for (const entry of lost) suppressed.push({ name: entry.name, kind: "preference", reason: "outweighed", fields: entry.fields, by: entry.by });
      // A preference that answered nothing (or nothing that was changeable) still took part: listed, with no fields.
      for (const policy of active) if (policy.kind === "preference" && !answers.some((entry) => entry.policy === policy)) info.effective.push({ name: policy.name, kind: "preference", weight: policy.weight, fields: [] });
      for (const policy of reqs) {
        info.effective.push({ name: policy.name, kind: "requirement", fields: Object.keys(settled.changedBy).filter((field) => settled.changedBy[field] === policy.name && !Object.is(final[field], start[field])) });
      }
      info.effective.sort((a, b) => orderOf(a.name) - orderOf(b.name));
      suppressed.sort((a, b) => orderOf(a.name) - orderOf(b.name));

      // Companions: edits to other windows, derived from the final rect of the window they hang off and validated by
      // the same requirements. With `companionDepth > 1` the companions' own `companions` hooks are followed too, level
      // by level (breadth first, so the order is deterministic), up to that depth. Every hop is settled before anything is
      // applied, so one rejection anywhere keeps the state.
      const extra = [];
      /** Every window that is part of this edit so far: what it settles at, what was asked of it, and how we got there. */
      const settledIds = new Map([[win.id, { rect: final, asked: start, path: [win.id], by: [] }]]);
      let level = [{ id: win.id, rect: final, ctx: baseCtx, path: [win.id] }];
      for (let depth = 1; depth <= depthOf(command) && level.length > 0; depth += 1) {
        const requests = new Map();
        for (const source of level) {
          for (const policy of active) {
            if (!policy.companions) continue;
            const answer = call(policy, "companions", frozen(source.rect), at(source.ctx, board, source.rect));
            if (answer === undefined || answer === null) continue;
            if (!isObject(answer)) throw new PolicyFault("invalid-policy-result", "failed", { policy: policy.name, expected: "an object keyed by window id" });
            for (const [id, patch] of guard(policy, "companions", () => Object.entries(answer))) {
              if (id === source.id) throw new PolicyFault("invalid-policy-result", "failed", { policy: policy.name, id, reason: "a companion cannot be the window being edited" });
              const other = Object.hasOwn(state.windows, id) ? state.windows[id] : undefined;
              if (!other) throw new PolicyFault("unknown-window", "missing", { policy: policy.name, id });
              const fields = readAnswer(policy, patch, FIELDS, "companions");
              const settled = settledIds.get(id);
              if (settled) {
                // A window already in this edit (an earlier hop, or the edited window itself): asking it for what it already
                // has is fine (a cycle that converges), asking for something else is not.
                for (const [field, value] of Object.entries(fields)) {
                  if (Object.is(settled.rect[field], value) || Object.is(settled.asked[field], value)) continue;
                  if (source.path.includes(id)) throw new PolicyFault("companion-cycle", "conflict", { policy: policy.name, id, field, path: [...source.path, id] });
                  throw new PolicyFault("conflicting-companions", "conflict", { id, field, policies: [...new Set([...settled.by, policy.name])] });
                }
                continue;
              }
              if (inTiledBase(state, other)) throw new PolicyFault("companion-not-floating", "conflict", { policy: policy.name, id });
              const entry = requests.get(id) ?? { values: {}, by: {}, of: source };
              for (const [field, value] of Object.entries(fields)) {
                if (field in entry.values && !Object.is(entry.values[field], value)) throw new PolicyFault("conflicting-companions", "conflict", { id, field, policies: [entry.by[field], policy.name] });
                entry.values[field] = value;
                entry.by[field] = policy.name;
              }
              requests.set(id, entry);
            }
          }
        }
        level = [];
        for (const [id, entry] of requests) {
          const other = state.windows[id];
          const cur = pick(other.placement, FIELDS);
          const wanted = { ...cur, ...entry.values };
          // The companion's own edit kind: a resize when its size changes, else a move.
          const ckind = FIELDS.some((field) => isExtentField(field) && finite(wanted[field]) && !Object.is(wanted[field], cur[field])) ? "resize" : "move";
          const path = [...entry.of.path, id];
          const cctx = Object.freeze({ ...baseCtx, id, window: readonly(other), kind: ckind, current: frozen(cur), requested: frozen(wanted), companion: Object.freeze({ of: entry.of.id, depth, path: Object.freeze([...path]) }) });
          const editableHere = FIELDS.filter((field) => finite(wanted[field]));
          const done = withCompanion(id, () => {
            const first = settle(wanted, cctx, reqs, editableHere, board);
            const cut = limit(other, first.rect, ckind, cctx, reqs, editableHere, board);
            return { rect: cut.rect, changedBy: cut.limited ? { ...first.changedBy, ...cut.changedBy } : first.changedBy };
          });
          const ended = done.rect;
          board.set(id, frozen(ended));
          const by = [...new Set(Object.values(entry.by))];
          extra.push({ id, current: cur, final: ended, requested: entry.values, ctx: cctx, depth, of: entry.of.id, by, moved: done.changedBy });
          settledIds.set(id, { rect: ended, asked: entry.values, path, by });
          level.push({ id, rect: ended, ctx: cctx, path });
        }
      }

      // Hand the settled proposal to the command handler: the command's own fields plus whatever a policy changed.
      const sent = FIELDS.filter((field) => field in requested || (finite(final[field]) && !Object.is(final[field], start[field])));
      const primary = { ...command, ...Object.fromEntries(sent.map((field) => [field, final[field]])) };
      let next = state;
      const events = [];
      const effects = [];
      const edits = [];
      const first = base(next, primary);
      if (!first.ok) return { state, events: first.events, effects: [], policies: info };
      next = first.state;
      events.push(...first.events);
      effects.push(...first.effects);
      // The command handler may still change the geometry (a window's size limits, rule-applied or its own): the
      // requirements hold for what was actually stored, not only for what was proposed.
      const stored = pick(next.windows[win.id].placement, FIELDS);
      if (!sameFinite(stored, final)) verify({ ...final, ...stored }, at({ ...baseCtx, stored: true }, board, { ...final, ...stored }), reqs, open);
      board.set(win.id, frozen({ ...final, ...stored }));
      // A detach edits only what it was asked for: the position a tiled window floats at is not a request.
      for (const field of kind === "detach" ? sent.filter((f) => f in requested) : sent) edits.push(edit(win.id, field, field in requested ? requested[field] : current[field], next.windows[win.id].placement[field]));
      for (const item of extra) {
        const changed = FIELDS.filter((field) => finite(item.final[field]) && !Object.is(item.final[field], item.current[field]));
        if (changed.length === 0) continue;
        const resizes = changed.some(isExtentField);
        const step = base(next, { type: resizes ? "window/resize" : "window/move", id: item.id, ...Object.fromEntries(changed.map((field) => [field, item.final[field]])) });
        if (!step.ok) return { state, events: step.events.map((event) => ({ ...event, detail: { ...(event.detail ?? {}), companion: item.id } })), effects: [], policies: info };
        next = step.state;
        events.push(...step.events);
        effects.push(...step.effects);
        // The companion's own size limits may have moved what was stored: the requirements hold for that too, or nothing is kept.
        const kept = pick(next.windows[item.id].placement, FIELDS);
        if (!sameFinite(kept, item.final)) withCompanion(item.id, () => verify({ ...item.final, ...kept }, at({ ...item.ctx, stored: true }, board, { ...item.final, ...kept }), reqs, FIELDS.filter((field) => finite(kept[field]))));
        board.set(item.id, frozen({ ...item.final, ...kept }));
        for (const field of changed) edits.push(edit(item.id, field, field in item.requested ? item.requested[field] : item.current[field], next.windows[item.id].placement[field]));
      }
      // With a chain allowed, say so when the last allowed hop was reached: the windows it moved were not asked for companions of their own.
      const reached = depthOf(command) > 1 && extra.some((item) => item.depth === depthOf(command));
      info = { ...info, companions: extra.map((item) => item.id), ...(depthOf(command) > 1 && extra.length ? { hops: extra.map((item) => ({ id: item.id, of: item.of, depth: item.depth, policies: item.by })) } : {}), ...(reached ? { depthLimitReached: true } : {}) };
      // `checkAll` runs once per command, last (`joint` below), over what ended up stored: this says how each window got there.
      const provenance = {};
      const unique = (...lists) => [...new Set(lists.flat())];
      provenance[win.id] = {
        requested: frozen(start),
        final: frozen(pick(next.windows[win.id].placement, FIELDS)),
        changedBy: unique(info.effective.filter((entry) => entry.fields.length > 0).map((entry) => entry.name), limited.limited || !sameFinite(stored, final) ? ["size-limits"] : []),
      };
      for (const item of extra) {
        provenance[item.id] = {
          requested: frozen({ ...item.current, ...item.requested }),
          final: frozen(pick(next.windows[item.id].placement, FIELDS)),
          changedBy: unique(Object.values(item.moved ?? {})),
          askedBy: item.by,
        };
      }
      return { state: next, events, effects, edits, policies: info, joint: { ctx: baseCtx, ids: Object.keys(provenance), settled: provenance, active: reqs } };
    } catch (error) {
      if (error instanceof PolicyFault) return rejection(state, command, error, info);
      throw error;
    }
  };

  /**
   * A cancel or restore: the primary window goes back, and so does every window in `command.restore`, as one command. No
   * preference is consulted. A window the manager recorded at the gesture's start (`command.gestureStart` names the ids whose
   * rects it substituted itself) goes back without a check: that is where it was. Any other rect (no record: the state was
   * loaded or replaced mid-gesture, an old log, a bare pipeline) is the caller's and is judged like any other edit: every
   * requirement's `check`/`constrain` must hold for it, and `checkAll` runs on the result, so a restore is no way round them.
   */
  const restoring = (state, command, skipped, given) => {
    const out = skipped(given.phase);
    if (out.events.some((event) => event.type === "command/rejected")) return out;
    const trusted = isObject(command.gestureStart) ? command.gestureStart : {};
    let next = out.state;
    const events = [...out.events];
    const effects = [...out.effects];
    const restored = [];
    if (isObject(command.restore)) {
      for (const [id, rect] of Object.entries(command.restore)) {
        // A window that was closed during the gesture has nothing to go back to.
        if (id === command.id || !Object.hasOwn(next.windows, id)) continue;
        const step = isObject(rect) ? base(next, { type: "window/resize", id, ...pick(rect, FIELDS) }) : { ok: false, events: [{ type: "command/rejected", command: command.type, id, reason: "invalid-geometry", category: "invalid" }] };
        if (!step.ok) return { state, events: step.events.map((event) => ({ ...event, detail: { ...(event.detail ?? {}), companion: id } })), effects: [], policies: out.policies };
        next = step.state;
        events.push(...step.events);
        effects.push(...step.effects);
        restored.push(id);
      }
    }
    // The caller's own rects (no record for the window) are judged; a window that did not move has nothing to judge.
    const judged = [command.id, ...restored].filter((id) => !trusted[id] && Object.hasOwn(state.windows, id) && placeKeyOf(state.windows[id]) !== placeKeyOf(next.windows[id]));
    const reqs = policies.filter((policy) => policy.kind === "requirement" && (policy.check || policy.constrain));
    if (judged.length && reqs.length) {
      try {
        const intent = copyDeep(given);
        const view = readonly(state);
        const frozenCommand = copyDeep(command);
        const board = new Map(judged.map((id) => [id, frozen(pick(next.windows[id].placement, FIELDS))]));
        for (const id of judged) {
          const win = state.windows[id];
          const rect = Object.fromEntries(FIELDS.filter((field) => finite(next.windows[id].placement[field])).map((field) => [field, next.windows[id].placement[field]]));
          const ctx = Object.freeze({ state: view, id, root: command.id, window: readonly(win), kind: kindOf(command, intent), intent, command: frozenCommand, current: frozen(pick(win.placement, FIELDS)), requested: frozen(rect) });
          const here = at(ctx, board, rect);
          const active = reqs.filter((policy) => !policy.applies || call(policy, "applies", here));
          withCompanion(id === command.id ? undefined : id, () => verify(rect, here, active, Object.keys(rect)));
        }
      } catch (error) {
        if (error instanceof PolicyFault) return rejection(state, command, error, out.policies);
        throw error;
      }
    }
    return { state: next, events, effects, edits: out.edits, policies: out.policies };
  };

  const checkers = policies.filter((policy) => policy.kind === "requirement" && policy.checkAll);

  /**
   * Once per accepted command, last (`update` calls it after the handler and the continuous rule policies): when the command
   * changed the geometry of any window positioned by its placement (or how one is placed: created, mode, status, workspace,
   * output), every requirement's `checkAll` judges the joint result. `ctx.proposal` holds those windows as they will be
   * stored (and, for move/resize/detach, the edited window and its companions), `ctx.settled` says how each got there.
   * A failure rejects the whole command, whatever it was.
   */
  const jointCheck = (before, out, command) => {
    const given = out.joint;
    // A move/resize/detach (it has `given`) always judges; any other command only when a floating window's rect changed. A detach
    // floats its window, which is new geometry even when the placement it starts from is the one it already had.
    const changed = changedFloating(before, out.state);
    if (given && command?.type === "window/detach" && !changed.includes(given.ctx.root)) changed.push(given.ctx.root);
    if (changed.length === 0 && !given) return undefined;
    const ids = new Set([...changed, ...(given?.ids ?? [])].filter((id) => Object.hasOwn(out.state.windows, id)));
    const root = given ? given.ctx.root : typeof command?.id === "string" && Object.hasOwn(out.state.windows, command.id) ? command.id : undefined;
    const proposal = {};
    const settled = {};
    for (const id of ids) {
      const placed = frozen(pick(out.state.windows[id].placement, FIELDS));
      proposal[id] = placed;
      const prior = Object.hasOwn(before.windows, id) ? before.windows[id] : undefined;
      settled[id] = given?.settled[id] ?? Object.freeze({ requested: placed, final: placed, changedBy: prior && prior.constraints !== out.state.windows[id].constraints ? ["size-limits"] : [] });
    }
    const joined = { proposal: Object.freeze(proposal), settled: Object.freeze(settled), changed: Object.freeze(changed) };
    // A window the command created is not in the state before: `ctx.window` is then the window as created.
    const win = root === undefined ? undefined : Object.hasOwn(before.windows, root) ? readonly(before.windows[root]) : readonly(out.state.windows[root]);
    const ctx = Object.freeze(given ? { ...given.ctx, stored: true, ...joined } : { state: readonly(before), id: root, root, ...(win ? { window: win } : {}), kind: "other", command: copyDeep(command), stored: true, ...joined });
    try {
      const active = (given?.active ?? checkers).filter((policy) => policy.checkAll && (given || !policy.applies || call(policy, "applies", ctx)));
      verifyAll(ctx, active);
    } catch (error) {
      if (error instanceof PolicyFault) return rejection(before, command, error, out.policies);
      throw error;
    }
    return undefined;
  };

  return Object.freeze({
    policies,
    /** Extension handlers (`{ "window/move": …, "window/resize": …, "window/detach": … }`) for `update`, `batch`, `replay` and `createWindowManager`. */
    extensions: Object.freeze({ ...Object.fromEntries(PIPELINE_COMMANDS.map((type) => [type, handler])), ...(checkers.length ? { [JOINT]: jointCheck } : {}) }),
    describe: () => describePolicies(policies),
    /** Do any of these policies hang other windows off an edit (`companions`)? The manager then logs the depth with each geometry command. */
    chains: policies.some((policy) => typeof policy.companions === "function"),
    companionDepth,
  });
};

/** Run `fn`; a requirement fault it throws names the companion window it was about. */
function withCompanion(id, fn) {
  try {
    return fn();
  } catch (error) {
    if (id !== undefined && error instanceof PolicyFault) error.detail = { ...(error.detail ?? {}), companion: id };
    throw error;
  }
}
