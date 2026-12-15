/**
 * The extension-data slot: `state.extensions` is `{ [namespace]: { version, value } }`, a place for a package that layers
 * something on top of the window manager (links between windows, say) to keep its own plain, serializable data in the
 * state, where it gets history, the log, replay, undo, snapshots and `diffStates` like everything else. Nothing here
 * knows what the data means. Each namespace is one atomic envelope: `value` is the data, `version` the schema version it
 * was written at (0 when nothing registered one), which is what a registered `migrate(fromVersion, value)` needs.
 *
 * Pure (no DOM, clock or manager). Three parts:
 *
 * - the helpers the core handlers use: `validNamespace`, `snapshotJSON` (check and copy a value in ONE pass, under node and
 *   byte budgets, so what is validated is exactly what is stored), `slotProblem` (is a whole slot well formed?),
 * - `WindowAlgebraError`, what a constructor (or `replay`) throws for a refusal, and
 * - `createExtensionData(registrations)`: the registry a manager (or `replay`, `createState`) is given. A registration is
 *   `{ version, validate(value) → true | { reason, detail? }, migrate?(fromVersion, value) → value }`. It validates what is
 *   set, brings a loaded or replayed state's data up to `version` (`prepare`), and refuses a whole state whose payload is
 *   bad (`invalid-extension-data`) or newer than the registration knows (`future-extension-version`), both category
 *   `invalid`. Data for a namespace nobody registered is kept untouched and never validated (its shape is still checked).
 */

import { failureCategory } from "./outcome.mjs";

/** The most a namespace's value may take as JSON, in bytes. */
export const MAX_EXTENSION_BYTES = 262144;
/** The longest a namespace name may be. */
export const MAX_NAMESPACE_LENGTH = 128;
/** The most namespaces the slot may hold. */
export const MAX_EXTENSION_NAMESPACES = 64;
/** The most the whole slot may take as JSON, in bytes. */
export const MAX_EXTENSION_SLOT_BYTES = 2097152;
/** The deepest a value may nest (which also stops a cycle). */
const MAX_DEPTH = 64;
/** The most values (every object, array, string, number...) one walk visits, so a shared-reference blowup stops early. */
const MAX_NODES = 200000;

const isPlain = (value) => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/** A namespace is a non-empty string of at most `MAX_NAMESPACE_LENGTH` characters that is not an `Object.prototype` key. */
export const validNamespace = (namespace) => typeof namespace === "string" && namespace.length > 0 && namespace.length <= MAX_NAMESPACE_LENGTH && !(namespace in Object.prototype);

const encoder = new TextEncoder();
const byteLength = (text) => encoder.encode(text).length;

/** Values this module made (deep-frozen copies), and their size in bytes; both are never walked a second time. */
const made = new WeakSet();
const sizes = new WeakMap();

/** The size of a stored value as JSON, in bytes (cached for values this module made). */
export const sizeOf = (value) => {
  if (value === null || typeof value !== "object") return byteLength(JSON.stringify(value));
  let size = sizes.get(value);
  if (size === undefined) {
    size = byteLength(JSON.stringify(value));
    sizes.set(value, size);
  }
  return size;
};

/**
 * Check `value` and copy it in one pass: `{ ok: true, value, bytes }` where `value` is a deep-frozen plain copy (every
 * property is read exactly once, so a getter cannot answer differently to the check and to the store), or
 * `{ ok: false, problem: { reason: "not-json" | "too-deep" | "too-large", path? } }`.
 *
 * Plain JSON only: null, booleans, finite numbers, strings, arrays and plain objects (prototype `Object.prototype` or
 * `null`) with no `undefined`, no holes, no own `__proto__` key; at most `MAX_DEPTH` deep, `MAX_NODES` values and
 * `MAX_EXTENSION_BYTES` as JSON. Own enumerable string keys are kept; symbol keys and non-enumerable properties are dropped.
 */
export const snapshotJSON = (value, limit = MAX_EXTENSION_BYTES) => {
  if (made.has(value)) return { ok: true, value, bytes: sizeOf(value) };
  const path = [];
  let nodes = 0;
  let bytes = 0;
  const problem = (reason) => ({ ok: false, problem: { reason, ...(reason === "not-json" || reason === "too-deep" ? { path: [...path] } : {}) } });
  const walk = (item, depth) => {
    nodes += 1;
    if (nodes > MAX_NODES) return problem("too-large");
    if (depth > MAX_DEPTH) return problem("too-deep");
    if (item === null || typeof item === "boolean") {
      bytes += 4;
      return { ok: true, value: item };
    }
    if (typeof item === "string") {
      bytes += item.length + 2;
      return bytes > limit ? problem("too-large") : { ok: true, value: item };
    }
    if (typeof item === "number") {
      bytes += 1;
      return Number.isFinite(item) ? { ok: true, value: item } : problem("not-json");
    }
    if (Array.isArray(item)) {
      const out = [];
      const length = item.length;
      for (let i = 0; i < length; i += 1) {
        path.push(i);
        if (!(i in item)) return problem("not-json");
        const got = walk(item[i], depth + 1);
        if (!got.ok) return got;
        out.push(got.value);
        path.pop();
        bytes += 1;
        if (bytes > limit) return problem("too-large");
      }
      return { ok: true, value: Object.freeze(out) };
    }
    if (!isPlain(item)) return problem("not-json");
    const out = {};
    for (const key of Object.keys(item)) {
      path.push(key);
      if (key === "__proto__") return problem("not-json");
      bytes += key.length + 4;
      if (bytes > limit) return problem("too-large");
      const got = walk(item[key], depth + 1);
      if (!got.ok) return got;
      out[key] = got.value;
      path.pop();
    }
    return { ok: true, value: Object.freeze(out) };
  };
  const got = walk(value, 0);
  if (!got.ok) return got;
  // The running count is a lower bound (a character can take up to 3 bytes); the exact size settles it.
  const exact = byteLength(JSON.stringify(got.value));
  if (exact > limit) return { ok: false, problem: { reason: "too-large" } };
  if (got.value !== null && typeof got.value === "object") {
    made.add(got.value);
    sizes.set(got.value, exact);
  }
  return { ok: true, value: got.value, bytes: exact };
};

/** Why `value` is not storable, or `undefined` when it is (`{ reason, path? }`); see `snapshotJSON`. */
export const jsonProblem = (value) => {
  const got = snapshotJSON(value);
  return got.ok ? undefined : got.problem;
};

/** A deep, mutable copy of plain JSON (what a registration's `validate` and `migrate` are handed: they may do what they like to it). */
export const copyJSON = (value) => {
  if (Array.isArray(value)) return value.map(copyJSON);
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copyJSON(item)]));
  return value;
};

const frozenViews = new WeakMap();
/** A deep-frozen view of stored JSON, never the stored object itself (cached per stored value; one this module froze is returned as it is). */
export const frozenCopy = (value) => {
  if (value === null || typeof value !== "object" || made.has(value)) return value;
  let view = frozenViews.get(value);
  if (!view) {
    const got = snapshotJSON(value, Infinity);
    view = got.ok ? got.value : value;
    frozenViews.set(value, view);
  }
  return view;
};

/** A refusal as the fields of a `command/rejected` event / a load rejection. */
const refusal = (reason, detail) => ({ ok: false, reason, category: failureCategory(reason), detail });

/**
 * What a constructor (`createWindowManager({ state })`, `createState`) or `replay` throws when it is given something it
 * refuses: a `TypeError` carrying the same `reason`, `category` and `detail` a rejected load would have.
 */
export class WindowAlgebraError extends TypeError {
  constructor(message, { reason, category = "invalid", detail } = {}) {
    super(message);
    this.name = "WindowAlgebraError";
    this.reason = reason;
    this.category = category;
    this.detail = detail;
  }
}

/** The error for a refusal (`{ reason, category, detail }`), with a message that says which namespace and why. */
export const errorFor = (where, verdict) =>
  new WindowAlgebraError(`${where}: ${verdict.reason}${verdict.detail?.namespace === undefined ? "" : ` for extension data "${verdict.detail.namespace}"`}${verdict.detail?.reason ? ` (${verdict.detail.reason})` : ""}.`, verdict);

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const REGISTRY = Symbol("window-algebra extension data registry");

/**
 * Is `extensions` (a whole slot, as a state carries it) well formed? `undefined` when it is, else a refusal: a slot that is
 * not a plain object, a bad namespace, an envelope that is not exactly `{ version, value }` or has a bad version is
 * `invalid-state` (category invalid); a value that is not storable JSON is `invalid-extension-data`; more than
 * `MAX_EXTENSION_NAMESPACES` namespaces or `MAX_EXTENSION_SLOT_BYTES` in all is `limit-exceeded`. An absent slot (undefined) reads as empty.
 */
export const slotProblem = (extensions) => {
  if (extensions === undefined) return undefined;
  if (!isPlain(extensions)) return refusal("invalid-state", { reason: "extensions-not-an-object" });
  const names = Object.keys(extensions);
  if (names.length > MAX_EXTENSION_NAMESPACES) return refusal("limit-exceeded", { limit: "namespaces", max: MAX_EXTENSION_NAMESPACES, count: names.length });
  let total = 0;
  for (const namespace of names) {
    if (!validNamespace(namespace)) return refusal("invalid-state", { reason: "bad-namespace", namespace });
    const envelope = extensions[namespace];
    if (!isPlain(envelope) || !Object.hasOwn(envelope, "version") || !Object.hasOwn(envelope, "value") || Object.keys(envelope).length !== 2) return refusal("invalid-state", { reason: "bad-envelope", namespace });
    if (!Number.isInteger(envelope.version) || envelope.version < 0) return refusal("invalid-state", { reason: "bad-version", namespace, version: typeof envelope.version === "number" ? envelope.version : String(envelope.version) });
    const got = snapshotJSON(envelope.value);
    if (!got.ok) return refusal("invalid-extension-data", { namespace, ...got.problem });
    total += got.bytes;
    if (total > MAX_EXTENSION_SLOT_BYTES) return refusal("limit-exceeded", { limit: "bytes", max: MAX_EXTENSION_SLOT_BYTES });
  }
  return undefined;
};

/** Would storing `bytes` more under `namespace` break a limit? `undefined`, or the `limit-exceeded` refusal. */
export const limitProblem = (slot, namespace, bytes) => {
  const existing = isPlain(slot) ? slot : {};
  const has = Object.hasOwn(existing, namespace);
  if (!has && Object.keys(existing).length >= MAX_EXTENSION_NAMESPACES) return refusal("limit-exceeded", { namespace, limit: "namespaces", max: MAX_EXTENSION_NAMESPACES });
  let total = bytes;
  for (const key of Object.keys(existing)) if (key !== namespace) total += sizeOf(existing[key]?.value);
  if (total > MAX_EXTENSION_SLOT_BYTES) return refusal("limit-exceeded", { namespace, limit: "bytes", max: MAX_EXTENSION_SLOT_BYTES });
  return undefined;
};

/** Validate a registration map; programmer errors throw `TypeError` (this runs when a manager is built). */
const normalize = (given) => {
  if (!isObject(given)) throw new TypeError("extensionData must be an object keyed by namespace.");
  const entries = new Map();
  for (const [namespace, item] of Object.entries(given)) {
    if (!validNamespace(namespace)) throw new TypeError(`extensionData: "${namespace}" is not a valid namespace (a non-empty string of at most ${MAX_NAMESPACE_LENGTH} characters).`);
    if (!isObject(item)) throw new TypeError(`extensionData["${namespace}"] must be an object { version, validate, migrate? }.`);
    if (!Number.isInteger(item.version) || item.version < 0) throw new TypeError(`extensionData["${namespace}"].version must be a non-negative integer.`);
    if (typeof item.validate !== "function") throw new TypeError(`extensionData["${namespace}"].validate must be a function.`);
    if (item.migrate !== undefined && typeof item.migrate !== "function") throw new TypeError(`extensionData["${namespace}"].migrate must be a function.`);
    entries.set(namespace, Object.freeze({ namespace, version: item.version, validate: item.validate, ...(item.migrate ? { migrate: item.migrate } : {}) }));
  }
  return entries;
};

/** Run a registration's `validate` on a copy of `value`: `{ ok: true }` or the refusal (reserved detail fields win over what `validate` adds). */
const validateWith = (entry, value) => {
  let verdict;
  try {
    verdict = entry.validate(copyJSON(value));
  } catch {
    return refusal("invalid-extension-data", { namespace: entry.namespace, reason: "validate-threw" });
  }
  if (verdict === true) return { ok: true };
  if (isObject(verdict) && typeof verdict.reason === "string" && verdict.reason) {
    const given = isObject(verdict.detail) ? verdict.detail : {};
    return refusal("invalid-extension-data", { ...given, namespace: entry.namespace, reason: verdict.reason });
  }
  return refusal("invalid-extension-data", { namespace: entry.namespace, reason: "validate-refused" });
};

/**
 * The registry for a set of registrations (or the same registry, when one is passed). `{ has, version, namespaces, size,
 * check, prepare, handlers }`.
 */
export const createExtensionData = (given) => {
  if (given && typeof given.prepare === "function" && typeof given.check === "function" && given[REGISTRY]) return given;
  const entries = normalize(given === undefined ? {} : given);
  const registry = {
    [REGISTRY]: true,
    /** Is this namespace registered? */
    has: (namespace) => entries.has(namespace),
    /** The registered version of a namespace, or `undefined`. */
    version: (namespace) => entries.get(namespace)?.version,
    /** `[{ namespace, version }]`, in registration order. */
    namespaces: Object.freeze([...entries.values()].map(({ namespace, version }) => Object.freeze({ namespace, version }))),
    size: entries.size,
    /**
     * `{ ok: true, value, version }` when `value` may be stored under `namespace` now (`value` is the deep-frozen copy that was
     * checked and is what to store; `version` is the registration's, 0 for an unregistered namespace), else a refusal
     * `{ ok: false, reason, category, detail }`.
     */
    check(namespace, value) {
      const got = snapshotJSON(value);
      if (!got.ok) return refusal("invalid-extension-data", { namespace, ...got.problem });
      const entry = entries.get(namespace);
      if (!entry) return { ok: true, value: got.value, version: 0 };
      const verdict = validateWith(entry, got.value);
      return verdict.ok ? { ok: true, value: got.value, version: entry.version } : verdict;
    },
    /**
     * `state` with its slot checked (see `slotProblem`) and every registered namespace's data brought to its version and
     * validated: `{ ok: true, state }` (the same reference when nothing needed to change), or a refusal
     * (`invalid-state`, `invalid-extension-data`, `future-extension-version`, `limit-exceeded`).
     */
    prepare(state) {
      const problem = slotProblem(state?.extensions);
      if (problem) return problem;
      if (entries.size === 0 || state?.extensions === undefined) return { ok: true, state };
      let extensions = state.extensions;
      for (const entry of entries.values()) {
        if (!Object.hasOwn(state.extensions, entry.namespace)) continue;
        const { version: from, value: stored } = state.extensions[entry.namespace];
        if (from > entry.version) return refusal("future-extension-version", { namespace: entry.namespace, version: from, supported: entry.version });
        let value = stored;
        if (from < entry.version) {
          if (!entry.migrate) return refusal("invalid-extension-data", { namespace: entry.namespace, reason: "no-migration", version: from, supported: entry.version });
          try {
            value = entry.migrate(from, copyJSON(stored));
          } catch {
            return refusal("invalid-extension-data", { namespace: entry.namespace, reason: "migrate-threw", version: from });
          }
          if (value === undefined) return refusal("invalid-extension-data", { namespace: entry.namespace, reason: "migrate-returned-nothing", version: from });
        }
        const checked = registry.check(entry.namespace, value);
        if (!checked.ok) return checked;
        if (from < entry.version) extensions = { ...extensions, [entry.namespace]: { version: entry.version, value: checked.value } };
      }
      if (extensions === state.extensions) return { ok: true, state };
      // The migrations may have changed sizes: the slot as a whole still has to fit.
      const after = slotProblem(extensions);
      return after ? after : { ok: true, state: { ...state, extensions } };
    },
    /**
     * Handlers for `extension/set` over `base(state, command)` (the built-in): a registered namespace's value is validated
     * first (the copy that was validated is the copy that is stored); anything else goes straight to the built-in.
     */
    handlers: (base) => ({
      "extension/set": (state, command) => {
        const entry = entries.get(command?.namespace);
        const run = (given) => {
          const out = base(state, given);
          return { state: out.state, events: out.events ?? [], effects: out.effects ?? [], edits: out.edits ?? [] };
        };
        if (!entry) return run(command);
        const checked = registry.check(entry.namespace, command.value);
        if (!checked.ok) {
          return { state, events: [{ type: "command/rejected", command: command.type, id: command.id, reason: checked.reason, category: checked.category, detail: checked.detail }], effects: [] };
        }
        return run({ ...command, value: checked.value, version: entry.version });
      },
    }),
  };
  return Object.freeze(registry);
};
