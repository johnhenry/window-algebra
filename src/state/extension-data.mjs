/**
 * The extension-data slot: `state.extensions` is `{ [namespace]: JSONValue }`, a place for a package that layers
 * something on top of the window manager (links between windows, say) to keep its own plain, serializable data in the
 * state, where it gets history, the log, replay, undo, snapshots and `diffStates` like everything else. Nothing here
 * knows what the data means. `state.extensionVersions` records the schema version each value was written at (absent
 * means 0), which is what a registered `migrate(fromVersion, value)` needs.
 *
 * Pure (no DOM, clock or manager). Two halves:
 *
 * - the helpers the core handlers use (`validNamespace`, `jsonProblem`, `copyJSON`), and
 * - `createExtensionData(registrations)`: the registry a manager (or `replay`, `createState`) is given. A registration is
 *   `{ version, validate(value) → true | { reason, detail? }, migrate?(fromVersion, value) → value }`. It validates what is
 *   set, brings a loaded or replayed state's data up to `version` (`prepare`), and refuses a whole state whose payload is
 *   bad (`invalid-extension-data`) or newer than the registration knows (`future-extension-version`), both category
 *   `invalid`. Data for a namespace nobody registered is kept untouched and never validated.
 */

/** The most a namespace's value may take as JSON, in bytes. */
export const MAX_EXTENSION_BYTES = 262144;
/** The longest a namespace name may be. */
export const MAX_NAMESPACE_LENGTH = 128;
/** The deepest a value may nest (which also stops a cycle). */
const MAX_DEPTH = 64;

const isPlain = (value) => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/** A namespace is a non-empty string of at most `MAX_NAMESPACE_LENGTH` characters that is not an `Object.prototype` key. */
export const validNamespace = (namespace) => typeof namespace === "string" && namespace.length > 0 && namespace.length <= MAX_NAMESPACE_LENGTH && !(namespace in Object.prototype);

/**
 * Why `value` is not storable, or `undefined` when it is: plain JSON only (null, booleans, finite numbers, strings,
 * arrays and plain objects, no `undefined`, no `__proto__` key), at most `MAX_DEPTH` deep and `MAX_EXTENSION_BYTES` long.
 * Returns `{ reason: "not-json" | "too-deep" | "too-large", path? }`.
 */
export const jsonProblem = (value) => {
  const walk = (item, depth, path) => {
    if (depth > MAX_DEPTH) return { reason: "too-deep", path };
    if (item === null || typeof item === "boolean" || typeof item === "string") return undefined;
    if (typeof item === "number") return Number.isFinite(item) ? undefined : { reason: "not-json", path };
    if (Array.isArray(item)) {
      for (let i = 0; i < item.length; i += 1) {
        if (!(i in item)) return { reason: "not-json", path: [...path, i] };
        const found = walk(item[i], depth + 1, [...path, i]);
        if (found) return found;
      }
      return undefined;
    }
    if (!isPlain(item)) return { reason: "not-json", path };
    for (const key of Object.keys(item)) {
      if (key === "__proto__") return { reason: "not-json", path: [...path, key] };
      const found = walk(item[key], depth + 1, [...path, key]);
      if (found) return found;
    }
    return undefined;
  };
  const found = walk(value, 0, []);
  if (found) return found;
  if (new TextEncoder().encode(JSON.stringify(value)).length > MAX_EXTENSION_BYTES) return { reason: "too-large" };
  return undefined;
};

/** A deep copy of plain JSON (the caller's object can never reach the state, and the state never reaches it). */
export const copyJSON = (value) => {
  if (Array.isArray(value)) return value.map(copyJSON);
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copyJSON(item)]));
  return value;
};

/** A refusal as the fields of a `command/rejected` event / a load rejection. */
const refusal = (reason, detail) => ({ ok: false, reason, category: "invalid", detail });

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const REGISTRY = Symbol("window-algebra extension data registry");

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

const checkWith = (entry, value) => {
  const problem = jsonProblem(value);
  if (problem) return refusal("invalid-extension-data", { namespace: entry?.namespace, ...problem });
  if (!entry) return { ok: true };
  let verdict;
  try {
    verdict = entry.validate(copyJSON(value));
  } catch {
    return refusal("invalid-extension-data", { namespace: entry.namespace, reason: "validate-threw" });
  }
  if (verdict === true) return { ok: true };
  if (isObject(verdict) && typeof verdict.reason === "string" && verdict.reason) {
    const given = isObject(verdict.detail) ? verdict.detail : {};
    return refusal("invalid-extension-data", { namespace: entry.namespace, reason: verdict.reason, ...given });
  }
  return refusal("invalid-extension-data", { namespace: entry.namespace, reason: "validate-refused" });
};

/**
 * The registry for a set of registrations (or the same registry, when one is passed). `{ has, get, namespaces, check,
 * prepare, handlers }`.
 */
export const createExtensionData = (given) => {
  if (given && typeof given.prepare === "function" && typeof given.check === "function" && given[REGISTRY]) return given;
  const entries = normalize(given === undefined ? {} : given);
  const registry = {
    [REGISTRY]: true,
    /** Is this namespace registered? */
    has: (namespace) => entries.has(namespace),
    /** `[{ namespace, version }]`, in registration order. */
    namespaces: Object.freeze([...entries.values()].map(({ namespace, version }) => Object.freeze({ namespace, version }))),
    size: entries.size,
    /** `{ ok: true, version? }` when `value` may be stored under `namespace` now, else a refusal `{ ok: false, reason, category, detail }`. */
    check(namespace, value) {
      const entry = entries.get(namespace);
      const verdict = checkWith(entry, value);
      return verdict.ok && entry ? { ok: true, version: entry.version } : verdict;
    },
    /**
     * `state` with every registered namespace's data brought to its version and validated: `{ ok: true, state }` (the same
     * reference when nothing needed to change), or a refusal (`invalid-extension-data` / `future-extension-version`).
     */
    prepare(state) {
      if (entries.size === 0 || !isObject(state?.extensions)) return { ok: true, state };
      let extensions = state.extensions;
      let versions = state.extensionVersions;
      for (const entry of entries.values()) {
        if (!Object.hasOwn(state.extensions, entry.namespace)) continue;
        const stored = state.extensions[entry.namespace];
        const from = state.extensionVersions?.[entry.namespace] ?? 0;
        if (!Number.isInteger(from) || from < 0) return refusal("invalid-extension-data", { namespace: entry.namespace, reason: "bad-version", version: from });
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
        const verdict = checkWith(entry, value);
        if (!verdict.ok) return verdict;
        if (from < entry.version) {
          extensions = { ...extensions, [entry.namespace]: copyJSON(value) };
          versions = { ...(versions ?? {}), [entry.namespace]: entry.version };
        }
      }
      return extensions === state.extensions ? { ok: true, state } : { ok: true, state: { ...state, extensions, extensionVersions: versions } };
    },
    /**
     * Handlers for `extension/set` over `base(state, command)` (the built-in): a registered namespace's value is validated
     * and stamped with its registration's version first; anything else goes straight to the built-in.
     */
    handlers: (base) => ({
      "extension/set": (state, command) => {
        const entry = entries.get(command?.namespace);
        const run = (given) => {
          const out = base(state, given);
          return { state: out.state, events: out.events ?? [], effects: out.effects ?? [], edits: out.edits ?? [] };
        };
        if (!entry) return run(command);
        const verdict = checkWith(entry, command.value);
        if (!verdict.ok) {
          return { state, events: [{ type: "command/rejected", command: command.type, id: command.id, reason: verdict.reason, category: verdict.category, detail: verdict.detail }], effects: [] };
        }
        return run({ ...command, version: entry.version });
      },
    }),
  };
  return Object.freeze(registry);
};
