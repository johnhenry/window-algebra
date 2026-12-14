/**
 * The geometry policy pipeline: one deterministic composition point for the geometry a floating window is
 * proposed to take (`window/move`, `window/resize`, `window/detach`, and the snap path, which is a resize).
 *
 * Hosts register ordered policies instead of competing for the same command handler:
 *
 * - a **preference** (`kind: "preference"`, `prefer(rect, ctx)`) says where the window would like to be
 *   (grid snapping, edge magnets). Preferences carry a `weight`; they vote per field, the heaviest wins, a tie goes
 *   to the policy listed first. A preference can be skipped (`command.bypass`) and is overridden by a requirement.
 * - a **requirement** (`kind: "requirement"`, `constrain(rect, ctx)` and/or `check(rect, ctx)`) must hold for the
 *   final geometry (stage bounds, a visibility rule). Requirements run after every preference, are repaired by
 *   `constrain` until they agree, and every `check` is run on the final proposal, so a later policy cannot undo one.
 *   They cannot be bypassed. Requirements that cannot hold together reject the command.
 * - any policy may add `companions(rect, ctx)`: edits to other windows, applied atomically with the primary one.
 *
 * It is a set of command handlers (`createGeometryPipeline(policies).extensions`) wrapping the built-in ones, so it
 * works in the pure `update`, `batch`, `replay`, simulations and the manager alike, with no manager involved, and
 * knows nothing about Constrain or any solver.
 *
 * Pure: policies must be functions of their arguments (the proposed rect, the intent, the state).
 */
import { update } from "./update.mjs";
import { edit } from "./outcome.mjs";
import { inTiledBase } from "./queries.mjs";
import { validIntent, implicitIntent } from "./gesture.mjs";

const FIELDS = Object.freeze(["x", "y", "width", "height"]);
const MOVE_FIELDS = Object.freeze(["x", "y"]);
/** The commands whose proposed geometry runs through the pipeline. */
export const PIPELINE_COMMANDS = Object.freeze(["window/move", "window/resize", "window/detach"]);
/** The two kinds of policy. */
export const POLICY_KINDS = Object.freeze(["preference", "requirement"]);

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
      for (const key of ["prefer", "constrain", "check", "companions", "applies"]) {
        if (policy[key] !== undefined && typeof policy[key] !== "function") throw new TypeError(`Geometry policy "${name}": ${key} must be a function.`);
      }
      if (kind === "preference") {
        if (!policy.prefer) throw new TypeError(`Geometry policy "${name}": a preference needs prefer(rect, ctx).`);
        if (policy.constrain || policy.check) throw new TypeError(`Geometry policy "${name}": constrain and check belong to a requirement.`);
        if (policy.weight !== undefined && !(finite(policy.weight) && policy.weight > 0)) throw new TypeError(`Geometry policy "${name}": weight must be a positive number.`);
      } else {
        if (!policy.constrain && !policy.check) throw new TypeError(`Geometry policy "${name}": a requirement needs constrain(rect, ctx) or check(rect, ctx).`);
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
    hooks: ["prefer", "constrain", "check", "companions", "applies"].filter((hook) => p[hook]),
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
const readAnswer = (policy, answer, editable) => {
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
};

const call = (policy, hook, ...args) => {
  try {
    return policy[hook](...args);
  } catch (error) {
    if (error instanceof PolicyFault) throw error;
    throw new PolicyFault("policy-threw", "failed", { policy: policy.name, hook });
  }
};

const frozen = (rect) => Object.freeze({ ...rect });

/** Run every requirement's check on `current`; throws the `PolicyFault` of the first that fails. */
const verify = (current, ctx, requirements, editable) => {
  const repairs = requirements.filter((policy) => policy.constrain);
  for (const policy of requirements) {
    let verdict;
    if (policy.check) {
      verdict = call(policy, "check", frozen(current), ctx);
    } else {
      // A requirement with only `constrain` holds when its own repair leaves the rect alone.
      const repaired = readAnswer(policy, call(policy, "constrain", frozen(current), ctx), editable);
      verdict = FIELDS.every((field) => repaired[field] === undefined || Object.is(repaired[field], current[field]));
    }
    const ok = verdict === true || verdict?.ok === true;
    if (ok) continue;
    const detail = { policy: policy.name, ...(isObject(verdict?.detail) ? verdict.detail : {}) };
    if (policy.constrain) throw new PolicyFault("incompatible-requirements", "conflict", { ...detail, policies: [policy.name, ...repairs.map((p) => p.name).filter((n) => n !== policy.name)] });
    throw new PolicyFault(typeof verdict?.reason === "string" && verdict.reason ? verdict.reason : "policy-violation", "conflict", detail);
  }
};

/**
 * Repair `rect` with the requirements' `constrain` hooks until they agree, then run every `check` on the result.
 * Returns the final rect and which requirement last changed each field. Throws a `PolicyFault` for requirements
 * that cannot hold together (`incompatible-requirements`) or a failed check (`policy-violation`).
 */
const settle = (rect, ctx, requirements, editable) => {
  const repairs = requirements.filter((policy) => policy.constrain);
  const changedBy = {};
  let current = rect;
  let moved = [];
  for (let pass = 0; pass <= repairs.length; pass += 1) {
    moved = [];
    for (const policy of repairs) {
      const next = { ...current, ...readAnswer(policy, call(policy, "constrain", frozen(current), ctx), editable) };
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
  verify(current, ctx, requirements, editable);
  return { rect: current, changedBy };
};

const bypassOf = (command) => {
  const { bypass } = command;
  if (bypass === true) return { all: true, names: new Set() };
  if (Array.isArray(bypass)) return { all: false, names: new Set(bypass.filter((name) => typeof name === "string")) };
  return { all: false, names: new Set() };
};

/** Build the extension handlers that run the pipeline. */
export const createGeometryPipeline = (given, { extensions: inner } = {}) => {
  const policies = normalizePolicies(given);
  const preferences = policies.filter((policy) => policy.kind === "preference");
  const requirements = policies.filter((policy) => policy.kind === "requirement");
  /** The command through whatever would have handled it without the pipeline (the built-in, or the host's own). */
  const base = (state, command) => update(state, command, inner);
  const asOut = (result, policiesInfo) => ({ state: result.state, events: result.events, effects: result.effects, edits: result.edits ?? [], policies: policiesInfo });
  const rejection = (state, command, fault, info) => ({
    state,
    events: [{ type: "command/rejected", command: command.type, id: command.id, reason: fault.reason, category: fault.category, ...(fault.detail === undefined ? {} : { detail: fault.detail }) }],
    effects: [],
    policies: info,
  });

  const handler = (state, command) => {
    const skipped = (reason) => asOut(base(state, command), { kind: undefined, effective: [], suppressed: policies.map((p) => ({ name: p.name, kind: p.kind, reason })), bypassed: reason });
    const win = state.windows[command.id];
    // Anything the built-in handler would refuse is its to refuse (unknown window, invalid values, bad intent).
    if (!win) return skipped("not-floating");
    if (command.intent !== undefined && !validIntent(command.intent)) return skipped("invalid-intent");
    for (const field of FIELDS) if (command[field] !== undefined && command[field] !== null && !(validValue(field, command[field]) || (command[field] === "center" && !isExtentField(field)))) return skipped("invalid-geometry");
    const intent = command.intent ?? implicitIntent(command);
    // Tiled windows are positioned by their layout, and a cancel puts the window back exactly where it was.
    if (command.type !== "window/detach" && inTiledBase(state, win)) return skipped("tiled");
    if (intent.phase === "cancel") return skipped("cancel");

    const kind = kindOf(command, intent);
    const editable = kind === "move" ? MOVE_FIELDS : FIELDS;
    const current = pick(win.placement, FIELDS);
    const requested = pick(command, FIELDS);
    const start = { ...current, ...requested };
    // A field the command sets to something that is not a number ("center", a CSS length) is closed to policies.
    for (const field of FIELDS) if (command[field] !== undefined && command[field] !== null && !finite(command[field])) delete start[field];
    // Fields that are not numbers ("center", a CSS length) stay as they are: no policy can reason about them.
    const open = editable.filter((field) => finite(start[field]));
    const ctx = Object.freeze({ state, id: win.id, window: win, kind, intent, command, current: frozen(current), requested: frozen(start) });

    const { all, names } = bypassOf(command);
    const suppressed = [];
    const active = [];
    for (const policy of policies) {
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

    let info = { kind, phase: intent.phase, effective: [], suppressed, ...(refusedBypass.length ? { refusedBypass } : {}) };
    try {
      // Preferences vote per field on the proposal as requested; the heaviest wins, a tie goes to the earlier one.
      const votes = new Map();
      const entries = new Map();
      for (const policy of active.filter((p) => p.kind === "preference")) {
        const answer = readAnswer(policy, call(policy, "prefer", frozen(start), ctx), open);
        entries.set(policy.name, { policy, voted: [], won: {} });
        for (const [field, value] of Object.entries(answer)) {
          if (Object.is(value, start[field])) continue;
          entries.get(policy.name).voted.push(field);
          const list = votes.get(field) ?? [];
          list.push({ policy, value });
          votes.set(field, list);
        }
      }
      let proposal = { ...start };
      const lost = [];
      for (const [field, list] of votes) {
        const winner = list.reduce((best, vote) => (vote.policy.weight > best.policy.weight ? vote : best));
        proposal[field] = winner.value;
        entries.get(winner.policy.name).won[field] = winner.value;
        for (const vote of list) {
          if (vote === winner) continue;
          // A policy that asked for the winning value agrees with it; only a different value is outweighed.
          if (Object.is(vote.value, winner.value)) entries.get(vote.policy.name).won[field] = vote.value;
          else lost.push({ name: vote.policy.name, field, by: winner.policy.name });
        }
      }

      const settled = settle(proposal, ctx, active.filter((p) => p.kind === "requirement"), open);
      let final = settled.rect;

      // A preference whose winning value did not survive the requirements is suppressed, naming the requirement.
      for (const entry of entries.values()) {
        const kept = Object.keys(entry.won).filter((field) => Object.is(final[field], entry.won[field]));
        const overridden = Object.keys(entry.won).filter((field) => !kept.includes(field));
        const outweighed = lost.filter((l) => l.name === entry.policy.name);
        if (overridden.length) for (const field of overridden) suppressed.push({ name: entry.policy.name, kind: "preference", reason: "overridden", fields: [field], by: settled.changedBy[field] });
        for (const l of outweighed) suppressed.push({ name: l.name, kind: "preference", reason: "outweighed", fields: [l.field], by: l.by });
        info.effective.push({ name: entry.policy.name, kind: "preference", weight: entry.policy.weight, fields: kept });
      }
      for (const policy of active.filter((p) => p.kind === "requirement")) {
        info.effective.push({ name: policy.name, kind: "requirement", fields: Object.keys(settled.changedBy).filter((field) => settled.changedBy[field] === policy.name && !Object.is(final[field], start[field])) });
      }
      info.effective.sort((a, b) => policies.find((p) => p.name === a.name).order - policies.find((p) => p.name === b.name).order);
      suppressed.sort((a, b) => policies.find((p) => p.name === a.name).order - policies.find((p) => p.name === b.name).order);

      // Companions: edits to other windows, derived from the final rect, validated by the same requirements.
      const companions = new Map();
      for (const policy of active) {
        if (!policy.companions) continue;
        const answer = call(policy, "companions", frozen(final), ctx);
        if (answer === undefined || answer === null) continue;
        if (!isObject(answer)) throw new PolicyFault("invalid-policy-result", "failed", { policy: policy.name, expected: "an object keyed by window id" });
        for (const [id, patch] of Object.entries(answer)) {
          if (id === win.id) throw new PolicyFault("invalid-policy-result", "failed", { policy: policy.name, id, reason: "a companion cannot be the window being edited" });
          const other = Object.hasOwn(state.windows, id) ? state.windows[id] : undefined;
          if (!other) throw new PolicyFault("unknown-window", "missing", { policy: policy.name, id });
          if (inTiledBase(state, other)) throw new PolicyFault("companion-not-floating", "conflict", { policy: policy.name, id });
          const fields = readAnswer(policy, patch, FIELDS);
          const entry = companions.get(id) ?? { values: {}, by: {} };
          for (const [field, value] of Object.entries(fields)) {
            if (field in entry.values && !Object.is(entry.values[field], value)) throw new PolicyFault("conflicting-companions", "conflict", { id, field, policies: [entry.by[field], policy.name] });
            entry.values[field] = value;
            entry.by[field] = policy.name;
          }
          companions.set(id, entry);
        }
      }
      const reqs = active.filter((p) => p.kind === "requirement");
      const extra = [];
      for (const [id, entry] of companions) {
        const other = state.windows[id];
        const cur = pick(other.placement, FIELDS);
        const wanted = { ...cur, ...entry.values };
        const cctx = Object.freeze({ ...ctx, id, window: other, current: frozen(cur), requested: frozen(wanted), companion: Object.freeze({ of: win.id }) });
        const ended = settle(wanted, cctx, reqs, FIELDS.filter((field) => finite(wanted[field]))).rect;
        extra.push({ id, current: cur, final: ended, requested: entry.values });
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
      if (!sameFinite(stored, final)) verify({ ...final, ...stored }, Object.freeze({ ...ctx, stored: true }), active.filter((p) => p.kind === "requirement"), open);
      for (const field of sent) edits.push(edit(win.id, field, field in requested ? requested[field] : current[field], next.windows[win.id].placement[field]));
      for (const item of extra) {
        const changed = FIELDS.filter((field) => finite(item.final[field]) && !Object.is(item.final[field], item.current[field]));
        if (changed.length === 0) continue;
        const resizes = changed.some(isExtentField);
        const step = base(next, { type: resizes ? "window/resize" : "window/move", id: item.id, ...Object.fromEntries(changed.map((field) => [field, item.final[field]])) });
        if (!step.ok) return { state, events: step.events.map((event) => ({ ...event, detail: { ...(event.detail ?? {}), companion: item.id } })), effects: [], policies: info };
        next = step.state;
        events.push(...step.events);
        effects.push(...step.effects);
        for (const field of changed) edits.push(edit(item.id, field, field in item.requested ? item.requested[field] : item.current[field], next.windows[item.id].placement[field]));
      }
      info = { ...info, companions: extra.map((item) => item.id) };
      return { state: next, events, effects, edits, policies: info };
    } catch (error) {
      if (error instanceof PolicyFault) return rejection(state, command, error, info);
      throw error;
    }
  };

  return Object.freeze({
    policies,
    /** Extension handlers (`{ "window/move": …, "window/resize": …, "window/detach": … }`) for `update`, `batch`, `replay` and `createWindowManager`. */
    extensions: Object.freeze(Object.fromEntries(PIPELINE_COMMANDS.map((type) => [type, handler]))),
    describe: () => describePolicies(policies),
  });
};
