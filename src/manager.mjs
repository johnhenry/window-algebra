/**
 * The imperative facade: `wm.focus("editor")` ergonomics over the pure core.
 * It is a coordinator, not a god object: it holds the current state, runs
 * `update`, keeps optional history, notifies subscribers, and hands the
 * derived presentation to a renderer on a schedule.
 */
import { createState } from "./state/create.mjs";
import { update, replay, policyRunner } from "./state/update.mjs";
import { derive, presentationContext, LAYOUTS } from "./state/derive.mjs";
import { makeDisposable, whenDisposed } from "./lifecycle.mjs";
import { same, snapshot } from "./state/diff.mjs";
import { findRule, ruleView, highestRuleNumber } from "./state/rules.mjs";
import { rulesFor, settlePolicies } from "./state/policy.mjs";
import { createHistory, record, undo as undoHistory, redo as redoHistory, canUndo, canRedo } from "./state/history.mjs";
import { compile } from "./css/compile.mjs";
import { immediateScheduler } from "./browser/scheduler.mjs";
import { DROPS, dropHandlers } from "./state/drops.mjs";
import { migrate } from "./state/migrate.mjs";
import { placementOf, windowGeometry } from "./geometry/space.mjs";
import { createRefCache } from "./ref-cache.mjs";
import { reject, failureCategory } from "./state/outcome.mjs";
import { createStaging } from "./state/batch.mjs";
import { createGeometryPipeline, PIPELINE_COMMANDS } from "./state/policies.mjs";
import { createExtensionData, snapshotJSON, frozenCopy, errorFor, validNamespace } from "./state/extension-data.mjs";
import { createEditSessions } from "./edit-session.mjs";
import { COMMAND_CATALOG } from "./palette/catalog.mjs";

/** The gesture phases that put windows back (see `createGeometryPipeline`). */
const GESTURE_PHASES_BACK = ["cancel", "restore"];
/** How many gestures' starting placements a manager remembers (the oldest is forgotten first). */
const MAX_GESTURE_STARTS = 64;
const GESTURE_FIELDS = ["x", "y", "width", "height"];
const isObjectLike = (value) => value !== null && typeof value === "object";

/** Who owns each reference object (module-wide, so a reference from another manager is recognised as foreign). */
const REF_OWNERS = new WeakMap();
/** The same for rule handles (`wm.rule(id)`). */
const RULE_OWNERS = new WeakMap();

const OBSERVE_OPTIONS = ["initial", "schedule"];
const WATCH_OPTIONS = ["initial", "schedule", "onError", "equals"];
const shallowEqual = (a, b) => {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && Object.is(a[key], b[key]));
};
const EQUALITY = { is: Object.is, shallow: shallowEqual, deep: same };
const equalityOf = (equals, fallback) => {
  if (equals === undefined) return fallback;
  if (typeof equals === "function") return equals;
  if (Object.hasOwn(EQUALITY, equals)) return EQUALITY[equals];
  throw new TypeError(`equals must be a function or one of ${Object.keys(EQUALITY).join(", ")}.`);
};
const checkOptions_ = (what, options, allowed) => {
  if (options === undefined) return {};
  if (options === null || typeof options !== "object" || Array.isArray(options)) throw new TypeError(`${what}: options must be an object.`);
  for (const key of Object.keys(options)) if (!allowed.includes(key)) throw new TypeError(`${what}: unknown option "${key}".`);
  if (options.schedule !== undefined && typeof options.schedule !== "function") throw new TypeError(`${what}: schedule must be a function.`);
  if (options.onError !== undefined && typeof options.onError !== "function") throw new TypeError(`${what}: onError must be a function.`);
  return options;
};

const MIGRATION = "see docs/migration/0.2.0.md";
const META_KEYS = ["gesture", "immediate", "history", "intent", "bypass"];
const FIELDS = {
  move: ["x", "y"],
  resize: ["width", "height"],
  edit: ["x", "y", "width", "height"],
};

/**
 * A geometry patch (`{ x?, y?, width?, height? }`) as the fields it actually sets. Unknown or misplaced
 * fields and non-object patches are programmer errors (TypeError); invalid values pass through so `update`
 * rejects them (`invalid-geometry`). `undefined` means "leave it": it never reaches the command.
 */
const geometryFields = (method, patch) => {
  if (typeof patch === "number" || typeof patch === "string") {
    throw new TypeError(`wm.${method}(id, patch) takes an object patch since 0.2.0, not positional arguments (${MIGRATION}); e.g. { ${FIELDS[method].join(", ")} }.`);
  }
  const proto = patch === null || typeof patch !== "object" ? undefined : Object.getPrototypeOf(patch);
  if (proto !== Object.prototype && proto !== null) {
    throw new TypeError(`wm.${method}(id, patch) takes an object patch with some of { ${FIELDS[method].join(", ")} } (${MIGRATION}).`);
  }
  const fields = {};
  for (const [key, value] of Object.entries(patch)) {
    if (!FIELDS[method].includes(key)) {
      throw new TypeError(`wm.${method}(): unknown field "${key}"; it takes { ${FIELDS[method].join(", ")} }.`);
    }
    if (value !== undefined) fields[key] = value;
  }
  return fields;
};

/** Command metadata (`gesture`, `immediate`, `history`) from the optional last argument; nothing else gets through. */
const metaOf = (meta) => {
  const out = {};
  for (const key of META_KEYS) if (meta?.[key] !== undefined) out[key] = meta[key];
  return out;
};

/**
 * Commands whose last application within a gesture subsumes the earlier ones
 * (absolute setters), so a coalesced gesture keeps only the last of a run.
 */
const absolute = (command) =>
  command.type === "window/move"
    ? command.x != null && command.y != null
    : command.type === "window/resize"
      ? ["x", "y", "width", "height"].every((key) => command[key] != null)
      : false;

const coalesce = (commands, command) => {
  const previous = commands[commands.length - 1];
  return absolute(command) && previous?.type === command.type && previous.id === command.id
    ? [...commands.slice(0, -1), command]
    : [...commands, command];
};

/**
 * @param {object} [options]
 * @param {object} [options.state] initial state (default: createState())
 * @param {object} [options.layouts] extra layout interpreters for derive
 * @param {object} [options.modifiers] extra/override layout modifiers for derive (see `MODIFIERS`)
 * @param {object} [options.extensions] extra command handlers for update
 * @param {object[]} [options.policies] ordered geometry policies (preferences and requirements) that every floating
 *   `window/move`, `window/resize` and `window/detach` passes through; see `createGeometryPipeline`
 * @param {object} [options.explain] the inspect/explain module (`import * as explain from "@johnhenry/window-algebra/explain"`):
 *   installs `wm.inspect`, `wm.explain` and `wm.explainCommand`; the manager does not import it, so a bundle without it stays small
 * @param {object} [options.extensionData] registrations for the extension-data slot, `{ [namespace]: { version,
 *   validate(value) → true | { reason, detail? }, migrate?(fromVersion, value) → value } }`: what is set under a registered
 *   namespace is validated, and data in a state that is given, loaded, restored, replayed or cloned is migrated to `version`
 *   and validated (a bad or newer payload refuses the whole state); data for other namespaces is kept untouched
 * @param {number} [options.companionDepth] how many hops of policy `companions` are followed (default 1: only the edited
 *   window's own companions; up to 16, a chain a to b to c needs 2)
 * @param {object} [options.drops] extra/override drop interpreters for window/drop, keyed by layout type
 * @param {{ commit(renderTree, opts?): void, measure?(): object }} [options.renderer] the renderer for the
 *   focused output (single-output use)
 * @param {object<string, { commit(renderTree, opts?): void, measure?(): object }>} [options.renderers] one
 *   renderer per output id, for driving several stages (multiple outputs) at once; see `setRenderer`
 *   to attach/replace/remove one later
 * @param {(task: () => void) => void} [options.schedule] commit scheduler (default: immediate)
 * @param {boolean|number|{ limit?: number, ignore?: Iterable<string> }} [options.history] enable
 *   undo/redo (number = limit); the object form also takes `ignore`, command types that are applied
 *   and logged but never become an undo step (focus and stacking, say)
 * @param {(effect: object, wm: object) => void} [options.onEffect] interpret effects
 * @param {object} [options.catalog] extra command descriptions `{ [type]: { title } }` for `undoLabel`/`redoLabel`
 * @param {(rejection: object, command: object, wm: object) => void} [options.onRejected] called once per
 *   `command/rejected` event a dispatch produces (after subscribers are notified), so a UI can say why
 *
 * Gestures: commands carrying the same `gesture` token in a row (a floating
 * drag's stream of window/move, say) form one history step and one log entry.
 * Runs of absolute setters (window/move with x and y, window/resize with
 * x, y, width and height) collapse to their last command, so a whole drag
 * logs as one command and `replay(origin, log)` still equals the state. A
 * `gesture` token (or an explicit `command.immediate: true`) also tells a
 * renderer's `animate` option to commit that render immediately, never
 * mid-transition (see `createDomRenderer`'s `animate` option).
 *
 * Ignored commands (`history.ignore`, or `history: false` on the command):
 * the state changes and the command is logged, but no undo step is pushed and
 * the redo stack is kept. History holds whole states, so an ignored change
 * rides along with the step before it: undo rolls it back with that step, and
 * redo brings it back. One made after an undo (while redo is available) is
 * discarded by the next undo or redo, which restore their snapshots exactly.
 * Either way `replay(origin, log)` still equals the state.
 */
export const createWindowManager = ({
  state: given = createState(),
  layouts,
  modifiers,
  extensions: extraHandlers,
  policies,
  extensionData,
  companionDepth,
  explain,
  drops,
  renderer,
  renderers,
  schedule = immediateScheduler,
  history: historyOption = false,
  onEffect,
  onRejected,
  catalog,
} = {}) => {
  if (explain !== undefined && (explain === null || typeof explain !== "object" || typeof explain.inspectWindow !== "function" || typeof explain.explainWindow !== "function" || typeof explain.explainResult !== "function")) {
    throw new TypeError('createWindowManager({ explain }): pass the module, import * as explain from "@johnhenry/window-algebra/explain".');
  }
  const dropRegistry = { ...DROPS, ...drops };
  const handlers = drops ? { ...dropHandlers(dropRegistry), ...extraHandlers } : extraHandlers;
  // The geometry policies wrap the handlers for floating geometry (the host's own included) rather than replace them.
  // `policies` must be an array when given (a malformed option is a programmer error, never ignored). The pipeline is
  // always installed: with no policy it has no opinion (the command is what it would have been, with no `policies`
  // field), and it carries the adapter's edge magnet, a built-in preference.
  const pipeline = createGeometryPipeline(policies === undefined ? [] : policies, { extensions: handlers, companionDepth });
  const withPipeline = { ...handlers, ...pipeline.extensions };
  // Registered extension data: `extension/set` on a registered namespace is validated and stamped with its version, and a
  // state that arrives (given, loaded, restored, replayed, cloned) has its registered data migrated and validated.
  const registry = createExtensionData(extensionData);
  const extensions = registry.size ? { ...withPipeline, ...registry.handlers((state, command) => update(state, command, withPipeline)) } : withPipeline;
  // A state handed in whole is made consistent first: continuous rule policies hold on it from the start, and the
  // baseline (`origin`) is that settled state.
  // It is migrated the way `load` would migrate it (a version 3 state gets its empty slot), and a state that `load` would refuse
  // throws a `WindowAlgebraError` (`reason`, `category`, `detail`).
  const migratedGiven = migrate(given);
  if (!migratedGiven.ok) throw errorFor("createWindowManager({ state })", { reason: migratedGiven.reason, category: "invalid", detail: migratedGiven.version === undefined ? undefined : { version: migratedGiven.version } });
  const prepared = registry.prepare(migratedGiven.state);
  if (!prepared.ok) throw errorFor("createWindowManager({ state })", prepared);
  const settled = settlePolicies(prepared.state, policyRunner(extensions));
  const initial = settled.state;
  // The highest rule number this manager has seen anywhere: in the current state, in a state it left behind (undo,
  // `reset`, `load`), or as a rule id chosen by the caller. It never goes down, and commands that can generate rule
  // ids carry it (`ruleSeq`), so a generated id is never handed out twice and the log still replays to the same ids.
  let ruleHigh = 0;
  const noteRules = (state) => {
    ruleHigh = Math.max(ruleHigh, state.ruleSeq ?? 0, highestRuleNumber(state.config?.rules));
  };
  noteRules(initial);
  const historyConfig = typeof historyOption === "object" && historyOption !== null ? historyOption : {};
  const historyOn = Boolean(historyOption);
  const historyLimit = typeof historyOption === "number" ? historyOption : (historyConfig.limit ?? 100);
  // `ignore` entries are exact types, "prefix/*" families, or predicates over the command.
  const ignoredTypes = new Set();
  const ignoredPrefixes = [];
  const ignoredTests = [];
  for (const entry of historyConfig.ignore ?? []) {
    if (typeof entry === "function") ignoredTests.push(entry);
    else if (typeof entry === "string" && entry.endsWith("*")) ignoredPrefixes.push(entry.slice(0, -1));
    else ignoredTypes.add(entry);
  }
  const isIgnoredType = (command) =>
    ignoredTypes.has(command?.type) ||
    (typeof command?.type === "string" && ignoredPrefixes.some((prefix) => command.type.startsWith(prefix))) ||
    ignoredTests.some((test) => test(command));
  // A command's own `history` flag wins over the `ignore` list.
  const skipsHistory = (command) =>
    historyOn && command?.history !== true && (command?.history === false || isIgnoredType(command));
  let history = createHistory(initial, { limit: historyLimit });
  // Every live observation (a `subscribe`, an `observe*`): `{ notify(events, command), close() }`.
  const subs = new Set();
  let disposed = false;
  const owned = [];
  // One renderer per output, for driving several stages at once. `renderer`
  // (single-output) is kept alongside it, always addressing the focused
  // output's own tree, regardless of `renderers`.
  const rendererMap = new Map(Object.entries(renderers ?? {}));
  // The command log mirrors history: undo moves the last entry aside and redo
  // puts it back, so `replay(wm.origin, wm.log)` always equals the present
  // state. A `load()` is recorded as a marker that starts a new origin.
  //
  // An ignored command (see `skipsHistory`) is logged as an `ignored` entry
  // that belongs to the step before it: undo moves a step aside together with
  // the ignored entries after it, as one group. Ignored commands applied while
  // redo is available are `transient`: the next undo or redo first drops them
  // (and puts back `redoBase`, the state before them), so the snapshots in
  // `history.future` stay the states the log replays to.
  let entries = [];
  // The last geometry request seen for each window (what `inspect` reports as `requested`): `{ command, fields, outcome, edits, policies }`.
  const lastGeometry = new Map();
  // The history label of a gesture (an edit session's `label`), by its token; read when the gesture's step is recorded.
  const gestureLabels = new Map();
  let undone = [];
  let transient = 0;
  let redoBase;
  const lastLoad = () => entries.findLastIndex((entry) => entry.load !== undefined);

  const getState = () => history.present;
  // The staged manager of a transaction()/simulate() callback that is running, and its state (see `runStaged`).
  let stagedView = null;
  const currentState = () => (stagedView ? stagedView.state : getState());

  // Window references: one frozen object per id, owned by this manager. A reference is an identity (the id),
  // never a snapshot of the record, so it survives updates, close, recreation, undo/redo and `load`.
  const token = Symbol("window-algebra manager");
  const refCache = createRefCache((id) => {
    const ref = Object.freeze({
      id,
      get exists() {
        return Object.hasOwn(getState().windows, id);
      },
      get window() {
        return Object.hasOwn(getState().windows, id) ? getState().windows[id] : undefined;
      },
      toJSON: () => id,
      toString: () => id,
    });
    REF_OWNERS.set(ref, token);
    return ref;
  });
  const refFor = (id) => refCache.get(id);
  // Rule handles: one frozen object per rule id, owned by this manager. Like a window reference a handle is an
  // identity (the id): it stays valid across edits, undo/redo and `load`, goes stale when the rule is removed
  // (its operations are then rejected `unknown-rule`) and names the rule again if a rule is added with that id.
  const ruleCache = createRefCache((id) => {
    const handle = Object.freeze({
      id,
      get exists() {
        return findRule(currentState(), id) !== -1;
      },
      get rule() {
        const index = findRule(currentState(), id);
        return index === -1 ? undefined : ruleView(currentState().config.rules[index], index);
      },
      // Inside a transaction()/simulate() callback a handle acts on the staged manager, like the callback's own methods.
      enable: () => (stagedView ?? api).enableRule(handle),
      disable: () => (stagedView ?? api).disableRule(handle),
      toggle: () => (stagedView ?? api).toggleRule(handle),
      remove: () => (stagedView ?? api).removeRule(handle),
      replace: (rule) => (stagedView ?? api).replaceRule(handle, rule),
      move: (index) => (stagedView ?? api).moveRule(handle, index),
      toJSON: () => id,
      toString: () => id,
    });
    RULE_OWNERS.set(handle, token);
    return handle;
  });
  const makeRuleHandle = (target) => {
    if (target !== null && typeof target === "object" && RULE_OWNERS.has(target)) {
      if (RULE_OWNERS.get(target) !== token) throw new TypeError("That rule handle belongs to another manager.");
      return target;
    }
    if (typeof target !== "string" || target === "") throw new TypeError("wm.rule(id) takes a non-empty rule id (or one of this manager's handles).");
    return ruleCache.get(target);
  };
  // `wm.refs` is one frozen array per state, so it is `===` to itself until the state changes.
  let refsState;
  let refsList;
  const makeRef = (target) => {
    if (target !== null && typeof target === "object" && REF_OWNERS.has(target)) {
      if (REF_OWNERS.get(target) !== token) throw new TypeError("That window reference belongs to another manager.");
      return target;
    }
    if (typeof target !== "string" || target === "") throw new TypeError("wm.ref(id) takes a non-empty window id (or one of this manager's refs).");
    return refFor(target);
  };
  /** An id or a reference as `{ id }`, or `{ foreign: true }` for another manager's reference. */
  const resolveTarget = (target) => {
    if (target !== null && typeof target === "object" && REF_OWNERS.has(target)) {
      return REF_OWNERS.get(target) === token ? { id: target.id } : { foreign: true };
    }
    return { id: target };
  };

  /** One geometry method: move, resize or edit. A position-only change is a `window/move`, otherwise a `window/resize`. */
  const geometryMethod = (method, { dispatch: send, simulate: probeWith, getState: stateOf }) => (target, patch, meta) => {
    const fields = geometryFields(method, patch);
    const command = {
      // A position-only change is `window/move`; `resize` is always `window/resize` (also for an empty patch's rejection).
      type: method === "move" || (method === "edit" && !("width" in fields || "height" in fields)) ? "window/move" : "window/resize",
      id: target,
      ...fields,
      ...metaOf(meta),
    };
    if (Object.keys(fields).length > 0) return send(command);
    // Nothing to change: not a command (no log entry, undo step or notification), but a missing window is still said.
    const probe = probeWith(command);
    return probe.events.some((event) => event.type === "command/rejected")
      ? send(command)
      : { ok: true, outcome: "unchanged", state: stateOf(), events: [], effects: [], edits: [] };
  };

  const foreignRejection = () => ({ ok: false, outcome: "rejected", reason: "foreign-reference", category: failureCategory("foreign-reference") });
  /** The installed explain module, or the `TypeError` that says how to install it. */
  const explainer = (what) => {
    if (!explain) throw new TypeError(`wm.${what}() needs the explain module: createWindowManager({ explain }) with import * as explain from "@johnhenry/window-algebra/explain".`);
    return explain;
  };
  /**
   * What a manager adds to a query: the last request, the registered policies and its own handlers; for `inspect` also the
   * renderer's measurement (fresh or stale), which is read only then (`explain` never asks the renderer to measure).
   */
  const explainContext = (id, { output, stage } = {}, measures = false) => ({
    ...(measures ? { measured: output === undefined ? api.measure() : api.measureOutput(output), stale: committed < requested } : {}),
    stage,
    last: lastGeometry.get(id),
    policies: pipeline.describe(),
    extensions,
  });

  /** Derived presentation tree and compiled render tree, for an output (default: the focused one). */
  const present = (state = getState(), { output } = {}) => {
    const tree = derive(state, { layouts, modifiers, output });
    return { tree, render: compile(tree, presentationContext(state)) };
  };

  // A gesture (a floating drag's stream of window/move, say) or a command
  // explicitly marked `immediate` never animates, so an in-progress drag or
  // resize is never fighting a view transition for the element's position.
  const isImmediate = (command) => command?.gesture != null || command?.immediate === true;

  // Which render requests have been committed. A scheduler may delay a commit (or coalesce several into the
  // last one, so counting tasks would leak); while a newer request than the last committed one is outstanding,
  // a renderer's `measure()` still describes an older state, so `wm.rect` treats it as stale.
  let requested = 0;
  let committed = 0;
  // The cancel token of the last task this manager handed to `schedule` (a scheduler that has them returns one from
  // `schedule(task)`). `dispose()` cancels that task and no other, so a scheduler shared with other consumers keeps
  // theirs; every earlier task of ours is a no-op once disposed.
  let lastToken;
  const scheduleCommit = (seq, commit) => {
    lastToken = schedule(() => {
      if (disposed) return;
      committed = Math.max(committed, seq);
      commit();
    });
  };

  const render = (command) => {
    if (disposed) return;
    const opts = { immediate: isImmediate(command) };
    const seq = (requested += 1);
    if (renderer) scheduleCommit(seq, () => renderer.commit(present().render, opts));
    for (const [outputId, r] of rendererMap) {
      scheduleCommit(seq, () => r.commit(present(getState(), { output: outputId }).render, opts));
    }
  };

  const notify = (events, command) => {
    if (disposed) return;
    edits.noteEvents(events);
    for (const event of events) if (event.type === "window/closed") lastGeometry.delete(event.id);
    // A copy: an observation added by a listener starts with the next notification; one removed (or disposed)
    // before its turn is skipped.
    for (const sub of [...subs]) if (subs.has(sub)) sub.notify(events, command);
  };

  /**
   * One observation. `read(state)` is what it watches; it delivers when that differs (by `equals`) from what it
   * last delivered, or on every notification when `always` (the full-state listener). `shape` calls the listener.
   * Without `options.schedule` delivery is synchronous, inside the notification, and always reads the CURRENT
   * state, so a reentrant update never delivers a stale or duplicate value. With it, notifications coalesce:
   * the listener gets the last value, once per scheduled task, and nothing when the selection came back to what it
   * last delivered. `flush()` delivers a pending one now, `cancel()` drops it; disposal drops it too.
   */
  const observation = ({ read, equals = Object.is, always = false, shape, options = {} }) => {
    guard("observe");
    const { initial = false, schedule: later, onError, force } = options;
    const report = (error) => (onError ? onError(error) : queueMicrotask(() => { throw error; }));
    let last;
    try {
      last = read(getState());
    } catch (error) {
      // With `initial` the first delivery reads (and reports) it again; otherwise say so now.
      if (!disposed && !initial) report(error);
    }
    const forced = (events) => (force ? force(events) : false);
    let pending = null;
    let closed = disposed;
    const run = (events, command, isInitial) => {
      const state = getState();
      let next;
      try {
        next = read(state);
      } catch (error) {
        report(error);
        return;
      }
      if (!always && !isInitial && equals(last, next) && !(forced(events) && last !== undefined && next !== undefined)) return;
      const previous = last;
      last = next;
      shape(next, previous, { state, events, command, initial: isInitial });
    };
    const deliverPending = () => {
      if (closed || !pending) return;
      const { events, command } = pending;
      pending = null;
      run(events, command, false);
    };
    const entry = {
      notify(events, command) {
        if (closed) return;
        if (!later) return run(events, command, false);
        if (pending) {
          // One task per pending delivery: it is already asked for; the events join it.
          pending.events.push(...events);
          pending.command = command;
          return;
        }
        if (!always) {
          try {
            if (equals(last, read(getState())) && !(forced(events) && last !== undefined)) return;
          } catch {
            // a throwing selector is reported when the task runs
          }
        }
        pending = { events: [...events], command };
        later(deliverPending);
      },
      close() {
        closed = true;
        pending = null;
      },
    };
    const observed = {
      /** Deliver a pending coalesced notification now. */
      flush: deliverPending,
      /** Drop a pending coalesced notification (the observation stays open). */
      cancel: () => {
        pending = null;
      },
      get pending() {
        return pending !== null;
      },
    };
    makeDisposable(observed, () => {
      entry.close();
      subs.delete(entry);
    });
    if (closed) {
      observed.dispose();
      return observed;
    }
    subs.add(entry);
    if (initial) run([], null, true);
    return observed;
  };

  const observeAll = (listener, options) => {
    if (typeof listener !== "function") throw new TypeError("wm.observe(listener): the listener must be a function.");
    const opts = checkOptions_("wm.observe", options, OBSERVE_OPTIONS);
    return observation({ read: (state) => state, always: true, options: opts, shape: (state, _previous, info) => listener(state, info.events, info.command) });
  };

  const watchTarget = (what, target) => {
    const t = target !== null && typeof target === "object" && REF_OWNERS.has(target) ? (REF_OWNERS.get(target) === token ? { id: target.id } : { foreign: true }) : { id: target };
    if (t.foreign) throw new TypeError(`${what}: that window reference belongs to another manager.`);
    if (typeof t.id !== "string" || t.id === "") throw new TypeError(`${what}(target, listener): target is a non-empty window id or one of this manager's refs.`);
    return t.id;
  };

  const observeWindowOf = (target, listener, options) => {
    const id = watchTarget("wm.observeWindow", target);
    if (typeof listener !== "function") throw new TypeError("wm.observeWindow(target, listener): the listener must be a function.");
    const opts = checkOptions_("wm.observeWindow", options, WATCH_OPTIONS);
    const closedIn = (events) => events.some((event) => event.type === "window/closed" && event.id === id);
    const createdIn = (events) => events.some((event) => event.type === "window/created" && event.id === id);
    return observation({
      read: (state) => (Object.hasOwn(state.windows, id) ? state.windows[id] : undefined),
      equals: equalityOf(opts.equals, same),
      // An id closed and made again between two deliveries is a different window, even when the records are equal.
      options: { ...opts, force: (events) => closedIn(events) && createdIn(events) },
      shape: (next, previous, info) => {
        const kind = info.initial ? "initial" : previous === undefined ? "added" : next === undefined ? "removed" : "changed";
        const reused = kind === "changed" && closedIn(info.events) && createdIn(info.events);
        listener({ id, exists: next !== undefined, window: next, previous: info.initial ? undefined : previous, kind, ...(reused ? { reused: true } : {}) }, info);
      },
    });
  };

  const observeSelectorOf = (selector, listener, options) => {
    if (typeof selector !== "function") throw new TypeError("wm.observeSelector(selector, listener): the selector must be a function.");
    if (typeof listener !== "function") throw new TypeError("wm.observeSelector(selector, listener): the listener must be a function.");
    const opts = checkOptions_("wm.observeSelector", options, WATCH_OPTIONS);
    return observation({
      read: selector,
      equals: equalityOf(opts.equals, Object.is),
      options: opts,
      shape: (next, previous, info) => listener(next, info.initial ? undefined : previous, info),
    });
  };

  /** A subscription's unsubscribe function: idempotent. */
  const detacher = (observed) => () => observed.dispose();

  /**
   * `update` is pure and cannot see the interpreter registry, so the manager
   * refuses layout specs no interpreter can derive (otherwise every later
   * render would throw).
   */
  const layoutIsUnknown = (layout) =>
    Boolean(layout) && typeof layout !== "function" && typeof layout.type === "string" &&
    !Object.hasOwn(LAYOUTS, layout.type) && !(layouts && Object.hasOwn(layouts, layout.type));

  const unknownLayout = (command) => {
    if (command?.type === "layout/set" || command?.type === "workspace/create") return layoutIsUnknown(command.layout);
    if (command?.type === "layout/toggle") return layoutIsUnknown(command.a) || layoutIsUnknown(command.b);
    return false;
  };

  /**
   * Window references (`wm.ref(id)`) in a command's `id` and `target` become plain ids, so the log, history and any
   * serialized command stay portable. A reference owned by another manager marks the command `foreign`.
   */
  const prepare = (input, state = getState(), record = false, starts = gestureStarts) => {
    if (input === null || typeof input !== "object") return { command: input, foreign: false };
    // With policies that hang companions off an edit, every geometry command is logged with the depth it ran at, so a replay
    // under another configured `companionDepth` follows the log (a command that already names a depth keeps it).
    let command = pipeline.chains && PIPELINE_COMMANDS.includes(input.type) && input.companionDepth === undefined ? { ...input, companionDepth: pipeline.companionDepth } : input;
    let foreign = false;
    // Replace one reference with its id (copying the command on first write). A `rule/*` command takes rule
    // handles; every other command takes window references.
    const owners = typeof input.type === "string" && input.type.startsWith("rule/") ? RULE_OWNERS : REF_OWNERS;
    const plain = (value, write, from = owners) => {
      if (value === null || typeof value !== "object" || !from.has(value)) return;
      if (from.get(value) !== token) foreign = true;
      write(value.id);
    };
    for (const key of ["id", "target", "parent"]) {
      plain(input[key], (id) => {
        if (command === input) command = { ...input };
        command[key] = id;
      });
    }
    plain(input.anchor?.to, (id) => {
      if (command === input) command = { ...input };
      command.anchor = { ...command.anchor, to: id };
    }, REF_OWNERS);
    // A command that can generate rule ids carries the manager's high-water mark, so the id it makes is chosen
    // here (and logged), not rediscovered from whatever state it replays on.
    if (command.ruleSeq === undefined && (command.type === "rule/add" || command.type === "rules/set" || (command.type === "config/set" && command.rules !== undefined))) {
      command = { ...command, ruleSeq: ruleHigh };
    }
    // Data a command carries is read ONCE, here: the command that is validated, logged and replayed holds that one deep-frozen copy
    // (a getter, a Proxy or a later mutation can answer differently the second time), and the schema version is the
    // registration's (an unregistered namespace is 0, whatever the caller said).
    if (command.type === "extension/set" && validNamespace(command.namespace)) {
      const copy = snapshotJSON(command.value);
      command = { ...command, ...(copy.ok ? { value: copy.value } : {}), version: registry.version(command.namespace) ?? 0 };
      if (!copy.ok) refusedCommands.set(command, { reason: "invalid-extension-data", detail: { namespace: command.namespace, ...copy.problem } });
    } else if (command.type === "window/set-data" && command.data !== undefined) {
      const copy = snapshotJSON(command.data);
      command = { ...command, ...(copy.ok ? { data: copy.value } : {}) };
      if (!copy.ok) refusedCommands.set(command, { reason: "invalid-window-data", detail: { id: typeof command.id === "string" ? command.id : undefined, ...copy.problem } });
    }
    // A cancel or restore of a gesture this manager recorded is executed AS "go back to where it began": the recorded placements
    // (non-numeric values such as "center" included) replace the caller's rects, and `gestureStart` (overwriting anything the caller
    // sent) names the windows that were substituted, so the pipeline knows those need no check and a replay agrees. Without a record
    // (state loaded or replaced mid-gesture, an old log, a bare cancel) the caller's rects stay and are judged like any other edit.
    if (GESTURE_PHASES_BACK.includes(command.intent?.phase) && PIPELINE_COMMANDS.includes(command.type)) {
      const begun = command.gesture != null ? starts.get(command.gesture) : undefined;
      const { gestureStart: _caller, ...bare } = command;
      command = bare;
      if (begun) {
        const back = (rect) => Object.fromEntries(GESTURE_FIELDS.filter((field) => rect[field] !== undefined).map((field) => [field, rect[field]]));
        const next = { ...command };
        const started = {};
        if (Object.hasOwn(begun, command.id)) {
          for (const field of GESTURE_FIELDS) delete next[field];
          Object.assign(next, back(begun[command.id]));
          started[command.id] = true;
        }
        if (isObjectLike(command.restore)) {
          const restore = {};
          for (const [id, rect] of Object.entries(command.restore)) {
            if (Object.hasOwn(begun, id)) {
              restore[id] = back(begun[id]);
              started[id] = true;
            } else restore[id] = rect;
          }
          next.restore = restore;
        }
        command = Object.keys(started).length ? { ...next, gestureStart: started } : next;
      }
    } else if (command.gesture != null && PIPELINE_COMMANDS.includes(command.type) && record) {
      if (!starts.has(command.gesture) || command.intent?.phase === "start") {
        starts.delete(command.gesture);
        starts.set(command.gesture, Object.fromEntries(Object.entries(state.windows).map(([id, win]) => [id, Object.freeze({ ...win.placement })])));
        if (starts.size > MAX_GESTURE_STARTS) starts.delete(starts.keys().next().value);
      }
    }
    if (foreign) foreignCommands.add(command);
    return { command, foreign };
  };

  /** Commands whose data could not be copied (a refusal known before `update` runs: the one copy that was read is the one that failed). */
  const refusedCommands = new WeakMap();
  /** Where every window was when a gesture's first command arrived, by gesture token (newest last, at most `MAX_GESTURE_STARTS`). */
  const gestureStarts = new Map();

  /** Commands that carried another manager's window reference (they are copies, so a WeakSet can mark them). */
  const foreignCommands = new WeakSet();

  /** A prepared command against `state` as a finished result (`ok`, `outcome`, ...). */
  const evaluatePrepared = (command, state, options) => {
    if (foreignCommands.has(command)) return reject(state, command, "foreign-reference", options);
    if (unknownLayout(command)) return reject(state, command, "unknown-layout", options);
    const refused = refusedCommands.get(command);
    if (refused) return { ...reject(state, command, refused.reason, options, { detail: refused.detail }), events: [{ type: "command/rejected", command: command.type, id: command.id, reason: refused.reason, category: failureCategory(refused.reason), detail: refused.detail }] };
    return update(state, command, extensions, options);
  };

  const evaluate = (input, state, options, record = false) => {
    const { command } = prepare(input, state, record);
    return { command, out: evaluatePrepared(command, state, options) };
  };

  // While a callback runs on a staged manager, the real one refuses to change: a command sent to it would
  // bypass the stage (and could notify or render mid-simulation).
  let staging = null;
  // Set when a transaction starts: the gesture open until then is closed, so a reused token begins a new step.
  let gestureBarrier = false;
  // True while `dispose()` puts an open edit session's window back: that runs even inside a transaction callback.
  let tearingDown = false;
  const guard = (what) => {
    if (staging && !tearingDown) throw new TypeError(`wm.${what}() cannot run inside a simulate()/transaction() callback; use the staged manager the callback receives.`);
  };

  /**
   * What a command would do, without doing it: no history, render, effects or notification.
   * `simulate(command, state?, { context? })`; `simulate(fn, { context? })` runs `fn` on a staged manager
   * (see `transaction`) and never commits.
   */
  const simulate = (input, second, third) => {
    if (typeof input === "function") return runStaged(input, { commit: false, options: second });
    if (second !== undefined && (second === null || typeof second !== "object" || !("windows" in second))) {
      throw new TypeError("wm.simulate(command, state?, options?): the second argument is a state; pass options third.");
    }
    return evaluate(input, second === undefined ? getState() : second, third).out;
  };

  const GEOMETRY_COMMANDS = ["window/move", "window/resize", "window/detach"];
  /** Remember what a geometry command asked for and got, for `inspect` / `explain` (a companion's entry says which window moved it). */
  const noteGeometry = (command, out) => {
    if (!GEOMETRY_COMMANDS.includes(command?.type) || typeof command.id !== "string") return;
    const fields = {};
    for (const field of ["x", "y", "width", "height"]) if (command[field] !== undefined) fields[field] = command[field];
    const made = out.edits ?? [];
    lastGeometry.set(command.id, {
      command: command.type,
      fields,
      outcome: out.outcome,
      ...(out.ok ? {} : { reason: out.reason, category: out.category }),
      edits: made.filter((entry) => entry.id === command.id),
      ...(out.policies === undefined ? {} : { policies: out.policies }),
    });
    for (const entry of made) {
      if (entry.id === command.id) continue;
      const earlier = lastGeometry.get(entry.id);
      const mine = earlier?.via === command.id && earlier.sequence === made ? earlier : { command: command.type, fields: {}, outcome: out.outcome, edits: [], via: command.id, sequence: made };
      mine.fields[entry.field] = entry.requested;
      mine.edits.push(entry);
      lastGeometry.set(entry.id, mine);
    }
  };

  const dispatch = (input, options) => {
    guard("dispatch");
    if (disposed) return reject(getState(), input, "disposed", options);
    const { command, out } = evaluate(input, getState(), options, true);
    noteGeometry(command, out);
    const prior = getState();
    if (out.state !== getState()) {
      const last = entries[entries.length - 1];
      const token = command?.gesture;
      const closed = gestureBarrier;
      gestureBarrier = false;
      if (token != null && undone.length === 0 && !closed && last?.gesture === token) {
        // Same gesture: replace the present (the gesture's first command already
        // pushed the pre-gesture state) and extend the entry. An ignored command
        // carrying the open gesture's token joins the gesture too.
        history = { ...history, present: out.state, future: [] };
        entries[entries.length - 1] = { ...last, commands: coalesce(last.commands, command) };
        undone = [];
      } else if (skipsHistory(command)) {
        // Applied and logged, but not an undo step: `past` and `future` stay.
        if (undone.length > 0) {
          if (transient === 0) redoBase = getState();
          transient += 1;
        }
        history = { ...history, present: out.state };
        entries.push({ command, ignored: true });
      } else {
        history = historyOn ? record(history, out.state) : { ...history, present: out.state };
        // An edit session's first command: the state it started from, so the session can be made one step (or none) when it ends.
        if (token != null && edits.owns(token) && !runs.has(token)) runs.set(token, prior);
        entries.push(token != null ? { gesture: token, commands: [command], ...(gestureLabels.has(token) ? { name: gestureLabels.get(token) } : {}) } : { command });
        undone = [];
        transient = 0;
        redoBase = undefined;
      }
    }
    noteRules(getState());
    if (out.ok && command?.gesture != null && GESTURE_PHASES_BACK.includes(command.intent?.phase)) gestureStarts.delete(command.gesture);
    if (out.ok && out.state !== prior && GEOMETRY_COMMANDS.includes(command?.type)) edits.noteForeign(command, out);
    const wm = api;
    for (const effect of out.effects) {
      if (effect.type === "render") render(command);
      else onEffect?.(effect, wm);
    }
    // An unchanged result (same state) makes no undo step and no notification; a rejection still says why.
    if (out.ok && out.state === prior) {
      announceGesture(command, out);
      return out;
    }
    notify(out.events, command);
    if (onRejected) for (const event of out.events) if (event.type === "command/rejected") onRejected(event, command, wm);
    announceGesture(command, out);
    return out;
  };

  // Gesture listeners hear every dispatched command that carries a gesture `intent`, whatever came of it: a `commit`
  // that changes nothing leaves no notification, yet it is exactly what ends a gesture.
  const gestureListeners = new Set();
  const announceGesture = (command, out) => {
    if (disposed || gestureListeners.size === 0 || command === null || typeof command !== "object" || command.intent === null || typeof command.intent !== "object") return;
    for (const listener of [...gestureListeners]) if (gestureListeners.has(listener)) listener({ intent: command.intent, command, result: out });
  };

  const STAGED_OPTIONS = ["name", "context", "state"];
  const checkOptions = (options, commit) => {
    if (options === undefined) return {};
    if (options === null || typeof options !== "object" || Array.isArray(options)) throw new TypeError("Expected an options object.");
    for (const key of Object.keys(options)) if (!STAGED_OPTIONS.includes(key) || (key === "state" && commit)) throw new TypeError(`Unknown option "${key}".`);
    if (options.name !== undefined && (typeof options.name !== "string" || !options.name.trim() || options.name.length > 128)) throw new TypeError("Invalid transaction name.");
    if (options.context !== undefined && typeof options.context !== "boolean") throw new TypeError("context must be a boolean.");
    return options;
  };

  /**
   * The staged manager a callback receives: the same command methods as the manager, applied to a staged state
   * with nothing committed. A rejected step is returned to the callback (which may keep going); the first one
   * fails the whole run. It stops working when the run ends.
   */
  const stagedManager = (stage, isOpen) => {
    const open = () => {
      if (!isOpen()) throw new TypeError("This staged manager is only valid inside its simulate()/transaction() callback.");
    };
    const stagedDispatch = (input, extra) => {
      open();
      if (extra !== undefined) throw new TypeError("A staged dispatch takes no options; pass { context } to the transaction or simulate call.");
      const prepared = prepare(input, stage.state, true, stage.starts).command;
      const out = stage.apply(prepared);
      if (out.ok && prepared?.gesture != null && GESTURE_PHASES_BACK.includes(prepared.intent?.phase)) stage.starts.delete(prepared.gesture);
      noteRules(out.state);
      return out;
    };
    const stagedSimulate = (input, state = stage.state, options) => {
      open();
      return evaluate(input, state, options).out;
    };
    const hooks = { dispatch: stagedDispatch, simulate: stagedSimulate, getState: () => (open(), stage.state) };
    const unavailable = (what) => () => {
      throw new TypeError(`${what}() is not available inside a simulate()/transaction() callback.`);
    };
    const staged = {
      ...commandMethods(hooks),
      dispatch: stagedDispatch,
      simulate: stagedSimulate,
      getState: hooks.getState,
      get state() {
        return hooks.getState();
      },
      placement(target) {
        open();
        const t = resolveTarget(target);
        return t.foreign ? undefined : placementOf(stage.state, t.id);
      },
      ref: makeRef,
      get rules() {
        open();
        return stage.state.config.rules.map(ruleView);
      },
      rulesFor(target) {
        open();
        const t = resolveTarget(target);
        return t.foreign ? { ok: false, outcome: "rejected", reason: "foreign-reference", category: failureCategory("foreign-reference") } : rulesFor(stage.state, t.id);
      },
      get refs() {
        open();
        return Object.freeze(Object.keys(stage.state.windows).map(refFor));
      },
    };
    for (const name of ["undo", "redo", "load", "restoreState", "reset", "clone", "dispose", "own", "transaction", "batch", "beginEdit", "subscribe", "subscribeGestures", "observe", "observeWindow", "observeSelector", "subscribeWindow", "subscribeSelector", "snapshot", "rule"]) {
      staged[name] = unavailable(`wm.${name}`);
    }
    return Object.freeze(staged);
  };

  /** Run `fn` on a staged manager; `commit` keeps a successful result as one history step, one render and one notification. */
  const runStaged = (fn, { commit, options: given }) => {
    guard(commit ? "transaction" : "simulate");
    if (commit && disposed) return { ...reject(getState(), { type: "transaction" }, "disposed"), steps: [] };
    if (commit) gestureBarrier = true;
    if (typeof fn !== "function" || ["AsyncFunction", "GeneratorFunction", "AsyncGeneratorFunction"].includes(fn.constructor?.name)) throw new TypeError("Use a synchronous callback.");
    const options = checkOptions(given, commit);
    const base = options.state ?? getState();
    const stage = createStaging(base, (state, command) => evaluatePrepared(command, state), { context: options.context });
    // A staged run records gesture starts on its own copy; a committed transaction hands it back, a simulation drops it.
    stage.starts = new Map(gestureStarts);
    let open = true;
    const view = stagedManager(stage, () => open);
    staging = stage;
    stagedView = view;
    let out;
    try {
      const returned = fn(view);
      if (returned && typeof returned.then === "function") throw new TypeError("Use a synchronous callback: a transaction cannot wait.");
      out = stage.finish();
      // The callback disposed the manager: nothing it staged is kept.
      if (commit && disposed) return { ...reject(getState(), { type: "transaction" }, "disposed"), steps: [] };
    } finally {
      open = false;
      staging = null;
      stagedView = null;
    }
    if (!commit) return out;
    if (out.ok) {
      gestureStarts.clear();
      for (const [token, begun] of stage.starts) gestureStarts.set(token, begun);
    }
    return commitStaged(out, stage, options.name);
  };

  /** Keep a finished staged run: one history step, one render, one notification; or, when it failed, only the rejection. */
  const commitStaged = (out, stage, name) => {
    if (!out.ok) {
      notify(out.events, out.failed.command);
      if (onRejected) for (const event of out.events) onRejected(event, out.failed.command, api);
      return out;
    }
    if (out.steps.length === 0) return out;
    for (const step of out.steps) noteGeometry(step.command, step);
    for (const step of out.steps) if (step.ok && GEOMETRY_COMMANDS.includes(step.command?.type)) edits.noteForeign(step.command, step);
    const commands = stage.changed;
    const prior = getState();
    if (out.state !== prior) {
      if (commands.every(skipsHistory)) {
        // Every change is of an ignored kind: applied and logged, but not an undo step (see `dispatch`).
        if (undone.length > 0) {
          if (transient === 0) redoBase = getState();
          transient += commands.length;
        }
        history = { ...history, present: out.state };
        for (const command of commands) entries.push({ command, ignored: true });
      } else {
        history = historyOn ? record(history, out.state) : { ...history, present: out.state };
        entries.push({ commands, ...(name ? { name } : {}) });
        undone = [];
        transient = 0;
        redoBase = undefined;
      }
    }
    for (const effect of out.effects) {
      if (effect.type === "render") render(commands.some(isImmediate) ? { immediate: true } : undefined);
      else onEffect?.(effect, api);
    }
    if (out.state === prior) return out;
    notify(out.events, { type: "transaction", ...(name ? { name } : {}), commands: out.steps.map((step) => step.command) });
    return out;
  };

  /** Apply commands atomically: all of them or none. One undo step, one render, one notification. */
  const applyBatch = (commands, options) => {
    if (!Array.isArray(commands)) throw new TypeError("wm.batch(commands) takes an array of commands.");
    return runStaged((staged) => {
      for (const command of commands) if (!staged.dispatch(command).ok) break;
    }, { commit: true, options });
  };

  /**
   * Undo, redo and load replace the state without running `update`, so nothing
   * says where focus went. Report it the way a command would: the focus event
   * (`window/focused` or `window/blurred`) for subscribers, and a `focus`
   * effect for `onEffect`, so keyboard focus follows the restored WM focus.
   */
  const focusChange = (before, after) => {
    const previous = before.focus?.window ?? null;
    const id = after.focus?.window ?? null;
    if (previous === id) return [];
    onEffect?.({ type: "focus", id }, api);
    return [id ? { type: "window/focused", id, previous } : { type: "window/blurred", id: previous }];
  };

  /** One history step back (-1) or forward (1), without rendering or notifying. */
  const stepOnce = (fn, direction) => {
    if (!(direction < 0 ? canUndo(history) : canRedo(history))) return false;
    if (transient > 0) {
      // Drop the ignored changes made since the undo, so the step lands exactly.
      entries.splice(entries.length - transient);
      history = { ...history, present: redoBase };
      transient = 0;
      redoBase = undefined;
    }
    history = fn(history);
    if (direction < 0) {
      // A step and the ignored entries that followed it move aside together.
      const end = entries.findLastIndex((entry) => !entry.ignored);
      if (end !== -1) undone.unshift(entries.splice(end));
    }
    if (direction > 0 && undone.length) entries.push(...undone.shift());
    return true;
  };

  /** The commands a recorded step holds (a load marker holds none). */
  const stepCommands = (entry) => entry.commands ?? (entry.command ? [entry.command] : []);

  // Undo and redo words: a transaction's `name`, else the command catalog's title (several commands: the first
  // title, and how many other kinds there are).
  const titles = { ...COMMAND_CATALOG, ...catalog };
  const describe = (commands) => {
    const names = [...new Set(commands.map((command) => (command?.type === "history/checkpoint" && typeof command.label === "string" && command.label !== "" ? command.label : (titles[command?.type]?.title ?? String(command?.type)))))];
    return names.length === 0 ? "Change" : names.length === 1 ? names[0] : `${names[0]} (+${names.length - 1} more)`;
  };
  const labelOf = (entry) => (entry === undefined ? null : (entry.name ?? (entry.load !== undefined ? "Load state" : describe(stepCommands(entry)))));

  /**
   * How many history steps to take so the last (undo) or next (redo) step whose commands
   * satisfy `where` is included; 0 when there is none. Steps in between go with it.
   */
  const stepsTo = (direction, where) => {
    if (typeof where !== "function") return 1;
    if (direction < 0) {
      const steps = entries.filter((entry) => !entry.ignored);
      for (let i = steps.length - 1, n = 1; i >= 0; i -= 1, n += 1) {
        if (where(stepCommands(steps[i]))) return n;
      }
      return 0;
    }
    for (let i = 0; i < undone.length; i += 1) {
      if (where(stepCommands(undone[i][0]))) return i + 1;
    }
    return 0;
  };

  const travel = (fn, direction, where) => {
    const before = getState();
    if (disposed) return before;
    const steps = stepsTo(direction, where);
    let moved = 0;
    while (moved < steps && stepOnce(fn, direction)) moved += 1;
    if (moved === 0) return before;
    supersede();
    if (getState() !== before) {
      render();
      notify([{ type: "history/changed" }, ...focusChange(before, getState())], null);
    }
    return getState();
  };

  // Edit sessions: the state each one started from (before its first command), by gesture token.
  const runs = new Map();

  /**
   * An edit session ended (`mode` is "commit" or "cancel"): make its history one step, or none, however many unrelated
   * changes happened while it was open. The log from the session's first entry on is rebuilt from `before`, the state the
   * session started from: the unrelated entries in order, then (on commit) the session's own commands as ONE entry; every
   * snapshot is recomputed, and the result must reach the live state (it does for changes that do not touch what the
   * session touched). When it does not (an unrelated change overwrote a companion the session moved, say), the whole tail
   * becomes one step instead, so no step ever shows an uncommitted position. Always replays to the live state.
   */
  const settleRun = (token, mode) => {
    const before = runs.get(token);
    runs.delete(token);
    if (before === undefined || undone.length > 0 || transient > 0) return;
    const first = entries.findIndex((entry) => entry.gesture === token);
    if (first === -1) return;
    const tail = entries.slice(first);
    const mine = tail.filter((entry) => entry.gesture === token);
    const others = tail.filter((entry) => entry.gesture !== token);
    if (mode === "commit" && others.length === 0) return;
    const name = mine[0].name;
    const session = { gesture: token, commands: mine.flatMap(stepCommands), ...(name === undefined ? {} : { name }) };
    let rebuilt = mode === "commit" ? [...others, session] : others;
    // The state before each step of the new tail, and where it ends.
    let reached = before;
    const pre = [];
    for (const entry of rebuilt) {
      if (!entry.ignored) pre.push(reached);
      reached = replay(reached, stepCommands(entry), withPipeline);
    }
    // The state the rebuilt tail reaches is the live one (same value); it is kept as the present, so a cancel gives back the very state the session started from.
    let present = reached;
    if (!same(reached, getState())) {
      rebuilt = [{ gesture: token, commands: tail.flatMap(stepCommands), ...(name === undefined ? {} : { name }) }];
      pre.length = 0;
      pre.push(before);
      present = getState();
    }
    const steps = tail.filter((entry) => !entry.ignored).length;
    entries.splice(first, entries.length - first, ...rebuilt);
    if (historyOn) {
      const past = [...history.past.slice(0, Math.max(0, history.past.length - steps)), ...pre];
      while (past.length > history.limit) past.shift();
      history = { ...history, past, present };
    } else {
      history = { ...history, present };
    }
  };

  /** The state was replaced wholesale (undo, redo, load, reset): open edit sessions end and remembered requests no longer describe it. */
  const supersede = () => {
    edits.closeAll("superseded");
    lastGeometry.clear();
    // A gesture in flight is no longer known to have begun anywhere: its record is marked lost (not dropped, or the next command
    // with its token would record the present as the start).
    for (const token of gestureStarts.keys()) gestureStarts.set(token, null);
  };

  const edits = createEditSessions({ getState, dispatch: (command) => dispatch(command), labels: gestureLabels, settle: settleRun, ended: (token) => runs.delete(token) });

  /** The command methods (`wm.focus(...)`, `wm.move(...)`, ...), over any `dispatch`: the manager's or a staged one's. */
  const commandMethods = (hooks) => {
    const { dispatch } = hooks;
    const command = (type) => (id, rest = {}) => dispatch({ type, id, ...rest });
    return {
      create: (options) => dispatch({ ...options, type: "window/create" }),
      close: command("window/close"),
      focus: command("window/focus"),
      blur: () => dispatch({ type: "window/blur" }),
      focusNext: () => dispatch({ type: "focus/next" }),
      focusPrevious: () => dispatch({ type: "focus/previous" }),
      /** Focus the oldest urgent window (switching workspace if needed). */
      focusUrgent: () => dispatch({ type: "focus/urgent" }),
      raise: command("window/raise"),
      lower: command("window/lower"),
      /** `move(id, { x?, y? }, meta?)`: omitted fields keep their value (`"center"` allowed). */
      move: geometryMethod("move", hooks),
      /** `resize(id, { width?, height? }, meta?)`: native size limits apply. */
      resize: geometryMethod("resize", hooks),
      /** `edit(id, { x?, y?, width?, height? }, meta?)`: one atomic command for a mixed change. */
      edit: geometryMethod("edit", hooks),
      setMode: (id, mode) => dispatch({ type: "window/set-mode", id, mode }),
      toggleFloating: command("window/toggle-floating"),
      minimize: command("window/minimize"),
      maximize: command("window/maximize"),
      fullscreen: command("window/fullscreen"),
      restore: command("window/restore"),
      toggleMaximize: command("window/toggle-maximize"),
      toggleFullscreen: command("window/toggle-fullscreen"),
      /** GoldenLayout/Dockview-style pop-out; see `attachPopouts` for the actual browser window. */
      popOut: command("window/pop-out"),
      popIn: command("window/pop-in"),
      promote: command("window/promote"),
      swap: (id, target) => dispatch({ type: "window/swap", id, target }),
      /** Drop a tiled window onto another: zone "center" | "left" | "right" | "top" | "bottom". */
      drop: (id, target, zone, rest = {}) => dispatch({ ...rest, type: "window/drop", id, target, zone }),
      swapNext: (id) => dispatch({ type: "window/swap-next", id }),
      swapPrevious: (id) => dispatch({ type: "window/swap-previous", id }),
      moveBefore: (id, target) => dispatch({ type: "window/move-before", id, ...(target ? { target } : {}) }),
      moveAfter: (id, target) => dispatch({ type: "window/move-after", id, ...(target ? { target } : {}) }),
      setDraggable: (id, draggable) => dispatch({ type: "window/set-draggable", id, draggable }),
      /** Hand a continuous rule field a user's edit has been holding (`"draggable"` or `"constraints"`) back to the rules. */
      clearOverride: (id, field) => dispatch({ type: "window/release-override", id, field }),
      /** Mark (or clear) a window's urgency hint; `urgent` defaults to true. */
      setUrgent: (id, urgent = true) => dispatch({ type: "window/set-urgent", id, urgent }),
      moveToWorkspace: (id, workspace) => dispatch({ type: "window/move-to-workspace", id, workspace }),
      toScratchpad: command("window/to-scratchpad"),
      toggleScratchpad: (id) => dispatch({ type: "scratchpad/toggle", ...(id ? { id } : {}) }),
      setSticky: (id, sticky = true) => dispatch({ type: "window/set-sticky", id, sticky }),
      toggleSticky: command("window/toggle-sticky"),
      createWorkspace: (id, options = {}) => dispatch({ ...options, type: "workspace/create", id }),
      activateWorkspace: command("workspace/activate"),
      /** Create a new output (sway-style display/stage); see `output/create`. */
      createOutput: (id, options = {}) => dispatch({ ...options, type: "output/create", id }),
      /** Remove an output, moving its workspaces onto `options.fallback` (default: another output). */
      removeOutput: (id, options = {}) => dispatch({ ...options, type: "output/remove", id }),
      /** Focus another output; keyboard focus follows to a window on it, if any. */
      focusOutput: command("output/focus"),
      /** Move a workspace (and everything on it) onto another output. */
      moveWorkspaceToOutput: (id, output, options = {}) => dispatch({ ...options, type: "workspace/move-to-output", id, output }),
      setLayout: (layout, workspace) => dispatch({ type: "layout/set", layout, workspace }),
      setRatio: (ratio, options = {}) => dispatch({ ...options, type: "layout/set-ratio", ratio }),
      /** Resize a persisted split: `resizeSplit(path, { delta } | { weights }, options)`. */
      resizeSplit: (path, change = {}, options = {}) => dispatch({ ...options, ...change, type: "layout/resize-split", path }),
      /** xmonad `ToggleLayouts`: flip between two stored layouts (`a`/`b` optional after the first call). */
      toggleLayout: (a, b, workspace) => dispatch({ type: "layout/toggle", a, b, workspace }),
      /** Replace `config.rules` wholesale (rules given with an `id` keep it; the others get new ids). */
      setRules: (rules) => dispatch({ type: "rules/set", rules }),
      /** Replace (or, with `undefined`, clear) a window's `data`. */
      setData: (id, data, meta) => dispatch({ type: "window/set-data", id, data, ...metaOf(meta) }),
      /** Store plain JSON under a namespace of the extension-data slot (validated against its registration, if any). */
      setExtensionData: (namespace, value, meta) => dispatch({ type: "extension/set", namespace, value, ...metaOf(meta) }),
      /**
       * Record one undo step that changes nothing else (`history/checkpoint`): for a host that keeps its own undo
       * action for the step. `label` shows in `undoLabel`/`redoLabel`; `meta` takes `gesture`, `immediate`, `history`.
       */
      checkpoint: (label, meta) => dispatch({ type: "history/checkpoint", ...(label === undefined ? {} : { label }), ...metaOf(meta) }),
      /** Drop a namespace's data. */
      removeExtensionData: (namespace, meta) => dispatch({ type: "extension/remove", namespace, ...metaOf(meta) }),
      /**
       * A namespace's value (`undefined` when there is none), or with no argument `{ [namespace]: value }` for the whole slot.
       * Always a deep-frozen copy, never the live state: change data with `setExtensionData`.
       */
      extensionData: (namespace) => {
        const slot = hooks.getState().extensions ?? {};
        if (namespace !== undefined) return Object.hasOwn(slot, namespace) ? frozenCopy(slot[namespace].value) : undefined;
        return Object.freeze(Object.fromEntries(Object.entries(slot).map(([name, envelope]) => [name, frozenCopy(envelope.value)])));
      },
      /** Add one rule: `addRule(rule, { index? })`. On success the result also has `id` and the rule's `handle`. */
      addRule: (rule, options = {}) => {
        const out = dispatch({ type: "rule/add", rule, ...(options?.index === undefined ? {} : { index: options.index }) });
        const added = out.ok ? out.events.find((event) => event.type === "rule/added") : undefined;
        return added ? { ...out, id: added.id, handle: ruleCache.get(added.id) } : out;
      },
      /** Replace a rule's definition, keeping its id and place. */
      replaceRule: (target, rule) => dispatch({ type: "rule/replace", id: target, rule }),
      removeRule: (target) => dispatch({ type: "rule/remove", id: target }),
      enableRule: (target) => dispatch({ type: "rule/enable", id: target }),
      disableRule: (target) => dispatch({ type: "rule/disable", id: target }),
      toggleRule: (target) => dispatch({ type: "rule/toggle", id: target }),
      /** Move a rule so it sits at `index` in the list. */
      moveRule: (target, index) => dispatch({ type: "rule/move", id: target, index }),
    };
  };

  const api = {
    getState,
    get state() {
      return getState();
    },
    dispatch,
    simulate,
    transaction: (fn, options) => runStaged(fn, { commit: true, options }),
    batch: (commands, options) => (guard("batch"), applyBatch(commands, options)),
    /** The drop-interpreter registry in effect (DROPS plus the `drops` option). */
    drops: dropRegistry,
    /** The registered extension-data namespaces and their versions, as data (`[]` without the `extensionData` option). */
    get extensionNamespaces() {
      return registry.namespaces;
    },
    /** The geometry policies in effect, as data (name, kind, weight, order, hooks); empty without the `policies` option. */
    get policies() {
      return pipeline.describe();
    },
    /** Command handlers passed to `update` (the `extensions` option plus custom drops), for pure dry runs. */
    extensions,
    /**
     * `listener(state, events, command)` after every dispatch, undo, redo and load. Returns an idempotent unsubscribe
     * function; use `observe` for a disposable one.
     */
    subscribe(listener) {
      if (typeof listener !== "function") throw new TypeError("wm.subscribe(listener): the listener must be a function.");
      return detacher(observeAll(listener));
    },
    /**
     * `listener({ intent, command, result })` after every dispatched command that carries a gesture `intent` (see
     * `window/move`), changed, unchanged or rejected: the way to learn that a gesture ended (a `commit` that changes
     * nothing sends no notification). Returns an idempotent unsubscribe function.
     */
    subscribeGestures(listener) {
      if (typeof listener !== "function") throw new TypeError("wm.subscribeGestures(listener): the listener must be a function.");
      gestureListeners.add(listener);
      return () => gestureListeners.delete(listener);
    },
    /** `subscribe`, as a disposable: `{ dispose(), [Symbol.dispose](), closed, flush(), cancel() }`. Takes `{ initial?, schedule? }`. */
    observe: observeAll,
    /** One window by id or reference: `listener({ id, exists, window, previous, kind }, info)` when its record changes. */
    observeWindow: observeWindowOf,
    subscribeWindow: (target, listener, options) => detacher(observeWindowOf(target, listener, options)),
    /** A typed selection of state: `listener(value, previous, info)` when `selector(state)` changes (by `equals`). */
    observeSelector: observeSelectorOf,
    subscribeSelector: (selector, listener, options) => detacher(observeSelectorOf(selector, listener, options)),
    /** Derived presentation tree and compiled render tree for the current state. */
    present,
    render: (command) => (guard("render"), render(command)),
    /**
     * Attach, replace, or (passing no renderer) remove the renderer driving
     * a given output's stage, then render it immediately. Multiple outputs
     * are driven by calling this once per output id.
     */
    setRenderer(outputId, outputRenderer) {
      guard("setRenderer");
      if (disposed) return;
      if (outputRenderer) rendererMap.set(outputId, outputRenderer);
      else rendererMap.delete(outputId);
      render();
    },
    /** Realized geometry for a given output's renderer, if it can measure. */
    measureOutput: (outputId) => rendererMap.get(outputId)?.measure?.() ?? {},
    /** Commands applied since `origin` (for replay/sync); undone commands are excluded. */
    get log() {
      return entries.slice(lastLoad() + 1).flatMap((entry) => entry.commands ?? [entry.command]);
    },
    /** The state `log` replays from: the initial state, or the last loaded one. */
    get origin() {
      const index = lastLoad();
      return index === -1 ? initial : entries[index].load;
    },
    /** Realized geometry, if the renderer can measure. */
    measure: () => renderer?.measure?.() ?? {},

    ...commandMethods({ dispatch, simulate, getState }),
    /**
     * Start a programmatic interactive edit of a floating window (`{ kind, edge, label, axis, aspect, center, bypass }`):
     * `update` repeatedly, then `commit` (one labeled history step) or `cancel`. Returns the session, or a closed
     * session carrying the rejection (`ok: false`, `reason`). See docs/api/manager.md, "Edit sessions".
     */
    beginEdit(target, options) {
      guard("beginEdit");
      const t = resolveTarget(target);
      if (t.foreign) return edits.refuse(undefined, "foreign-reference");
      if (disposed) return edits.refuse(t.id, "disposed");
      return edits.begin(t.id, options);
    },
    /** The identity reference for a window id (same object every time); see `refs`. */
    ref: makeRef,
    /** References to every window in the current state, in state order. */
    get refs() {
      const current = getState();
      if (refsState !== current) {
        refsState = current;
        refsList = Object.freeze(Object.keys(current.windows).map(refFor));
      }
      return refsList;
    },
    /** A window's requested placement (its `x`/`y` may be `"center"` or a CSS length), or `undefined`. */
    placement(target) {
      const t = resolveTarget(target);
      return t.foreign ? undefined : placementOf(getState(), t.id);
    },
    /** A window's numeric rectangle in stage space (`measure()` first, then its placement), or why there is none. */
    rect(target, { stage, output } = {}) {
      const t = resolveTarget(target);
      if (t.foreign) return { ok: false, reason: "foreign-reference", category: failureCategory("foreign-reference") };
      // With several outputs, name the one whose renderer measured the window (default: the focused output's).
      // A render still waiting in the scheduler means the measurement predates the current state: say so.
      return windowGeometry(getState(), t.id, { measured: output === undefined ? api.measure() : api.measureOutput(output), stage, stale: committed < requested });
    },

    /**
     * Everything known about one window: requested vs accepted vs measured geometry (a stale or missing measurement is
     * said so), size limits and their sources, visibility, focus, blocking, matching rules and the policies of the last
     * edit. Pure data; the renderer's `measure()` is the only thing read at the edge. `{ output, stage }` as `rect`.
     */
    inspect(target, options = {}) {
      const module = explainer("inspect");
      const t = resolveTarget(target);
      if (t.foreign) return foreignRejection();
      return module.inspectWindow(getState(), t.id, explainContext(t.id, options, true));
    },
    /**
     * Why a window is where it is, shown, focusable and positioned as it is, as coded reasons per topic (`geometry`,
     * `visibility`, `focus`, `mode`, `rules`; `{ topic }` asks for one). Nothing is guessed.
     */
    explain(target, options = {}) {
      const module = explainer("explain");
      const t = resolveTarget(target);
      if (t.foreign) return foreignRejection();
      return module.explainWindow(getState(), t.id, { ...explainContext(t.id, options), ...(options.topic === undefined ? {} : { topic: options.topic }) });
    },
    /** The extension-data slot as facts (namespace, version, size, whether a registration covers it). Needs `createWindowManager({ explain })`. */
    inspectExtensions() {
      return explainer("inspectExtensions").inspectExtensions(getState(), { registered: registry.namespaces });
    },
    /** A dry run of a command and why it is (not) available, before dispatching it: `{ ok, dryRun, available, reason?, because, context }`. */
    explainCommand(input) {
      const module = explainer("explainCommand");
      const { command } = prepare(input);
      // The same checks as `dispatch`: a disposed manager takes no commands, so none is available.
      const out = disposed ? reject(getState(), command, "disposed") : evaluatePrepared(command, getState());
      return module.explainResult(getState(), command, out);
    },
    /**
     * Step back; `{ where(commands) }` goes back through the latest step whose commands satisfy it,
     * undoing any steps after it (so a host can undo layout changes only).
     */
    undo: (options = {}) => (guard("undo"), travel(undoHistory, -1, options?.where)),
    redo: (options = {}) => (guard("redo"), travel(redoHistory, 1, options?.where)),
    /** Is there an undo step whose commands satisfy `where`? */
    canUndoWhere: (where) => canUndo(history) && stepsTo(-1, where) > 0,
    canRedoWhere: (where) => canRedo(history) && stepsTo(1, where) > 0,
    /** The name of the step `undo()` would take back (a transaction's `name`, else the command's catalog title), or `null`. */
    get undoLabel() {
      return canUndo(history) ? labelOf(entries.findLast((entry) => !entry.ignored)) : null;
    },
    /** The name of the step `redo()` would bring back, or `null`. */
    get redoLabel() {
      return canRedo(history) && undone.length > 0 ? labelOf(undone[0][0]) : null;
    },
    get canUndo() {
      return canUndo(history);
    },
    get canRedo() {
      return canRedo(history);
    },

    /** Every rule as a view `{ id, index, enabled, priority, lifetime, match, set }`, in list order. */
    get rules() {
      return getState().config.rules.map(ruleView);
    },
    /** The handle for a rule id (the same object every time); see `addRule`. */
    rule: makeRuleHandle,
    /** Which rules touch a window: `{ ok, id, matching, effective, governed }`, or why not. */
    rulesFor(target) {
      const t = resolveTarget(target);
      return t.foreign ? { ok: false, outcome: "rejected", reason: "foreign-reference", category: failureCategory("foreign-reference") } : rulesFor(getState(), t.id);
    },

    /**
     * Hand a resource over to the manager: released by `dispose()`, last in first out (or right away if the manager
     * is already disposed). A function is called; otherwise `dispose()`, `[Symbol.dispose]()`, `detach()` or
     * `destroy()`, whichever the resource has. Returns the resource.
     */
    own(resource) {
      guard("own");
      const release =
        typeof resource === "function"
          ? resource
          : resource?.[Symbol.dispose]?.bind(resource) ?? resource?.dispose?.bind(resource) ?? resource?.detach?.bind(resource) ?? resource?.destroy?.bind(resource);
      if (typeof release !== "function") throw new TypeError("wm.own(resource): a function, or an object with dispose(), detach() or destroy().");
      if (disposed) release();
      else {
        owned.push(release);
        // A resource that is disposed early is forgotten, so a long-lived manager does not hold every one it ever owned.
        whenDisposed(resource, () => {
          const at = owned.indexOf(release);
          if (at !== -1) owned.splice(at, 1);
        });
      }
      return resource;
    },

    /**
     * The portable state as plain data: what `serialize()` holds, parsed. Never the mounted side (renderers,
     * surfaces, subscriptions, input), which does not travel. A function layout spec does not survive.
     */
    snapshot() {
      guard("snapshot");
      return snapshot(getState());
    },

    /**
     * A new, independent manager over the current state. It shares the immutable state (so a function layout spec
     * and every record survive) and the construction options that are configuration (`layouts`, `modifiers`,
     * `extensions`, `drops`, `history`, `catalog`), and nothing live: no renderer, scheduler, `onEffect`,
     * `onRejected`, subscription, log or undo history. Its `origin` is the state it was cloned at. `overrides` takes
     * any `createWindowManager` option (a fresh `renderer` or `schedule`, say).
     */
    clone(overrides = {}) {
      guard("clone");
      return createWindowManager({ layouts, modifiers, extensions: extraHandlers, policies, extensionData, companionDepth, explain, drops, history: historyOption, catalog, state: getState(), ...overrides });
    },

    /** Serialize the logical state (the WM topology is just data). */
    serialize: () => JSON.stringify(getState()),
    /**
     * Replace the logical state wholesale (restore a saved session). The
     * incoming state is migrated to the current version first; a state this
     * build cannot understand (parse failure, or a newer version than
     * `STATE_VERSION`) is rejected — a `state/load-rejected` event fires and
     * the manager's own state is left untouched.
     */
    load(state) {
      guard("load");
      if (disposed) return null;
      const parsed = parseIncoming(state);
      if (!parsed.ok) {
        notify([parsed.event], null);
        return null;
      }
      return install(parsed.state, "state/loaded").state;
    },

    /**
     * `load` with the standard result: `{ ok, outcome: "applied", state, events, effects }`, or a rejection (`reason`
     * `invalid-json`, `invalid-state`, `future-version` or `no-migration-path`; `category`) that leaves the manager
     * untouched (a `state/load-rejected` event is still notified, as `load` does). It starts a new `origin`.
     */
    restoreState(state) {
      guard("restoreState");
      if (disposed) return reject(getState(), { type: "state/restore" }, "disposed");
      const parsed = parseIncoming(state);
      if (!parsed.ok) {
        notify([parsed.event], null);
        return { ok: false, outcome: "rejected", state: getState(), events: [parsed.event], effects: [], reason: parsed.event.reason, category: failureCategory(parsed.event.reason, parsed.event.category), ...(parsed.event.detail === undefined ? {} : { detail: parsed.event.detail }) };
      }
      const { state: installed, events } = install(parsed.state, "state/loaded");
      return { ok: true, outcome: "applied", state: installed, events, effects: [], edits: [] };
    },

    /**
     * Go back to the baseline: `origin`, which is the state the manager was created with, or the last one
     * `load`/`restoreState` installed. By default (`history: "keep"`) that is one undo step, so it can be taken back; with
     * `history: "clear"` the undo history, the redo stack and the log are forgotten too and the baseline becomes the
     * only state there is. Different from emptying the desktop: closing every window leaves config, workspaces and
     * outputs as they are, and a reset puts all of them back. Already at the baseline (and nothing to forget) is `unchanged`.
     */
    reset(options = {}) {
      guard("reset");
      if (disposed) return reject(getState(), { type: "state/reset" }, "disposed");
      if (options === null || typeof options !== "object") throw new TypeError("wm.reset(options): options is an object.");
      const mode = options.history ?? "keep";
      if (mode !== "keep" && mode !== "clear") throw new TypeError('wm.reset({ history }): "keep" or "clear".');
      const baseline = api.origin;
      const before = getState();
      const moved = before !== baseline && !same(before, baseline);
      const forgets = mode === "clear" && (history.past.length > 0 || history.future.length > 0 || entries.length > 1 || undone.length > 0 || (entries.length === 1 && entries[0].load === undefined));
      if (!moved && !forgets) return { ok: true, outcome: "unchanged", state: before, events: [], effects: [], edits: [] };
      supersede();
      if (mode === "clear") {
        history = createHistory(baseline, { limit: historyLimit });
        entries = [{ load: baseline }];
        undone = [];
        transient = 0;
        redoBase = undefined;
      } else {
        history = historyOn ? record(history, baseline) : { ...history, present: baseline };
        entries.push({ load: baseline });
        undone = [];
        transient = 0;
        redoBase = undefined;
      }
      const events = [{ type: "state/reset", history: mode }, ...focusChange(before, baseline)];
      render();
      notify(events, null);
      return { ok: true, outcome: "applied", state: baseline, events, effects: [], edits: [] };
    },
  };

  /** A state, or JSON for one, migrated; or the `state/load-rejected` event saying why not. */
  const parseIncoming = (state) => {
    let parsed;
    try {
      parsed = typeof state === "string" ? JSON.parse(state) : state;
    } catch {
      return { ok: false, event: { type: "state/load-rejected", reason: "invalid-json" } };
    }
    const migrated = migrate(parsed);
    if (!migrated.ok) return { ok: false, event: { type: "state/load-rejected", reason: migrated.reason, version: migrated.version } };
    // Registered extension data is migrated and validated as part of the load: a bad or newer payload refuses all of it.
    const prepared = registry.prepare(migrated.state);
    return prepared.ok ? { ok: true, state: prepared.state } : { ok: false, event: { type: "state/load-rejected", reason: prepared.reason, category: prepared.category, detail: prepared.detail } };
  };

  /** Make `next` the present as a new baseline (a history step when history is on), render, notify. */
  const install = (given, type) => {
    const before = getState();
    // Continuous rule policies are brought in step first, so a restored state is consistent the moment it is installed.
    const { state: next, events: policyEvents, effects: policyEffects } = settlePolicies(given, policyRunner(extensions));
    supersede();
    noteRules(next);
    history = historyOn ? record(history, next) : { ...history, present: next };
    entries.push({ load: next });
    undone = [];
    transient = 0;
    redoBase = undefined;
    const events = [{ type }, ...policyEvents, ...focusChange(before, next)];
    render();
    // What the policies' handlers asked for besides drawing (focus is reported by `focusChange`).
    for (const effect of policyEffects) if (effect.type !== "render" && effect.type !== "focus") onEffect?.(effect, api);
    notify(events, null);
    return { state: next, events };
  };

  // `dispose()` / `[Symbol.dispose]()`: stop for good. Idempotent. Pending commits are dropped (the scheduler's own
  // `cancel()` is called when it has one), every observation is closed, owned resources are released last in first
  // out, and commands, loads and undo do nothing from then on (dispatch is rejected `disposed`). Reads and `simulate`
  // keep working. The renderers given to it are the caller's: they are detached, not destroyed.
  makeDisposable(api, () => {
    // An unfinished edit session is cancelled while the manager can still put its window back.
    tearingDown = true;
    try {
      edits.closeAll("disposed", { restore: true });
    } finally {
      tearingDown = false;
      disposed = true;
    }
    if (typeof lastToken?.cancel === "function") lastToken.cancel();
    for (const sub of subs) sub.close();
    subs.clear();
    rendererMap.clear();
    const failures = [];
    for (const release of owned.splice(0).reverse()) {
      try {
        release();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, "Several owned resources failed to dispose.");
  });

  // The same for a state the manager was created over: what its settled policies asked for (focus included, as there
  // is no earlier state to compare with) reaches `onEffect` once, now that the manager exists.
  for (const effect of settled.effects) if (effect.type !== "render") onEffect?.(effect, api);

  return api;
};
