/**
 * Declarative window rules (xmonad ManageHooks / i3 for_window / EWMH window
 * types): `config.rules` is an ordered array of
 *
 *   { id, match: { role?, id?, idPrefix?, title?, titleRegex?, app?, parent? },
 *     set:   { mode?, layer?, workspace?, placement?, status?, draggable?, constraints?, anchor? },
 *     enabled?, priority?, lifetime? }
 *
 * - `id` is the rule's stable handle (assigned by the core when absent as `rule-<n>`; a generated id is not handed
 *   out again by the counter, `state.ruleSeq`, which only goes up. Undo, `reset` and `load` can take a state's counter
 *   back; the manager keeps a high-water mark over all of them, see `docs/api/manager.md`).
 * - `enabled` (default true): a disabled rule stays in the list and matches nothing it would apply.
 * - `priority` (default 0): rules apply from the lowest priority to the highest, so a higher one wins field by
 *   field; equal priorities keep list order (a later rule wins a tie).
 * - `lifetime`: `"creation"` (default) applies once, to a window as it is created (a default); `"continuous"`
 *   is a policy kept while the window matches (see `policy.mjs`; its `set` is limited to `CONTINUOUS_FIELDS`).
 *
 * Within one rule's `match`, every present field must agree (AND); a rule with no `match` (or an empty one)
 * matches every window. Whatever fields the create command sets explicitly always win over any rule.
 *
 * Rules stay JSON-serializable: `titleRegex` is a regex *source* string, not
 * a `RegExp` instance, and is compiled fresh each time it is tested.
 */
import { LAYERS, ROLES, STATUSES } from "./create.mjs";

/** Recognised `match` keys. */
export const MATCH_FIELDS = Object.freeze(["role", "id", "idPrefix", "title", "titleRegex", "app", "parent"]);
/** The `set` keys a `"continuous"` rule may hold: the plain record fields (draggable, constraints, anchor) and the structural ones (workspace, mode, layer, status, placement), which a policy changes through the same handlers a command uses. */
export const CONTINUOUS_FIELDS = Object.freeze(["draggable", "constraints", "workspace", "mode", "layer", "status", "placement", "anchor"]);
/** Rule lifetimes. */
export const LIFETIMES = Object.freeze(["creation", "continuous"]);
/** Recognised `set` keys — the same window fields a rule may override. */
export const SET_FIELDS = Object.freeze(["mode", "layer", "workspace", "placement", "status", "draggable", "constraints", "anchor"]);

const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

const compileRegex = (source) => {
  try {
    return new RegExp(source);
  } catch {
    return null;
  }
};

/** Does one rule's `match` accept this window? Absent fields are ignored. */
const matches = (match, win) => {
  if (!match) return true;
  if (match.role !== undefined && win.role !== match.role) return false;
  if (match.id !== undefined && win.id !== match.id) return false;
  if (match.idPrefix !== undefined && !(win.id ?? "").startsWith(match.idPrefix)) return false;
  if (match.title !== undefined && win.title !== match.title) return false;
  if (match.titleRegex !== undefined) {
    const re = compileRegex(match.titleRegex);
    if (!re || !re.test(win.title ?? "")) return false;
  }
  if (match.app !== undefined && win.app !== match.app) return false;
  if (match.parent !== undefined && win.parent !== match.parent) return false;
  return true;
};

/**
 * Indices of `state.config.rules` whose `match` accepts `win`, in rule
 * order. Pure; never throws — a malformed `titleRegex` simply fails to match.
 */
export const matchRules = (state, win) =>
  (state.config.rules ?? []).reduce((acc, rule, index) => (isPlainObject(rule) && matches(rule.match, win) ? [...acc, index] : acc), []);

const validRuleId = (id) => typeof id === "string" && id !== "" && !(id in Object.prototype);

const COORD = (v) => (typeof v === "number" && Number.isFinite(v)) || v === "center";
const EXTENT = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;
/** A continuous placement is applied through `window/resize`: only its four keys, each a value that command accepts. */
const validContinuousValues = (set) => {
  if (set.placement !== undefined) {
    for (const [key, value] of Object.entries(set.placement)) {
      if (key === "x" || key === "y" ? !COORD(value) : key === "width" || key === "height" ? !EXTENT(value) : true) return false;
    }
  }
  if (set.anchor && set.anchor.to !== undefined && (typeof set.anchor.to !== "string" || set.anchor.to in Object.prototype)) return false;
  return true;
};

const isValidRule = (rule) => {
  if (!isPlainObject(rule)) return false;
  const { match, set, id, enabled, priority, lifetime, ...rest } = rule;
  if (Object.keys(rest).length > 0) return false;
  if (id !== undefined && !validRuleId(id)) return false;
  if (enabled !== undefined && typeof enabled !== "boolean") return false;
  if (priority !== undefined && !(typeof priority === "number" && Number.isFinite(priority))) return false;
  if (lifetime !== undefined && !LIFETIMES.includes(lifetime)) return false;
  if (lifetime === "continuous" && set !== undefined && isPlainObject(set) && Object.keys(set).some((key) => !CONTINUOUS_FIELDS.includes(key))) return false;
  if (lifetime === "continuous" && isPlainObject(set) && !validContinuousValues(set)) return false;
  if (match !== undefined) {
    if (!isPlainObject(match)) return false;
    for (const key of Object.keys(match)) if (!MATCH_FIELDS.includes(key)) return false;
    if (match.role !== undefined && !ROLES.includes(match.role)) return false;
    if (match.titleRegex !== undefined && (typeof match.titleRegex !== "string" || !compileRegex(match.titleRegex))) return false;
    for (const key of ["id", "idPrefix", "title", "app", "parent"]) {
      if (match[key] !== undefined && typeof match[key] !== "string") return false;
    }
  }
  if (set !== undefined) {
    if (!isPlainObject(set)) return false;
    for (const key of Object.keys(set)) if (!SET_FIELDS.includes(key)) return false;
    if (set.mode !== undefined && set.mode !== "tiled" && set.mode !== "floating") return false;
    if (set.layer !== undefined && !LAYERS.includes(set.layer)) return false;
    if (set.status !== undefined && !STATUSES.includes(set.status)) return false;
    if (set.workspace !== undefined && typeof set.workspace !== "string") return false;
    if (set.draggable !== undefined && typeof set.draggable !== "boolean") return false;
    if (set.placement !== undefined && !isPlainObject(set.placement)) return false;
    if (set.constraints !== undefined && !isPlainObject(set.constraints)) return false;
    if (set.anchor !== undefined && set.anchor !== null && !isPlainObject(set.anchor)) return false;
  }
  return true;
};

/** Is `rules` a well-formed, JSON-serializable rule list? (Ids are optional here; the core assigns them.) */
export const validRules = (rules) => Array.isArray(rules) && rules.every(isValidRule);
/** Is `rule` one well-formed rule? */
export const validRule = isValidRule;

/** A rule in its stored form: defaults (`enabled: true`, `priority: 0`, `lifetime: "creation"`) are not stored. */
const canonical = (rule, id) => {
  const { id: _given, enabled, priority, lifetime, ...rest } = rule;
  return {
    id,
    ...rest,
    ...(enabled === false ? { enabled: false } : {}),
    ...(priority ? { priority } : {}),
    ...(lifetime === "continuous" ? { lifetime } : {}),
  };
};

/** The explicit ids in `rules` that are repeated, if any. */
const hasDuplicateIds = (rules) => {
  const seen = new Set();
  for (const rule of rules) {
    if (rule.id === undefined) continue;
    if (seen.has(rule.id)) return true;
    seen.add(rule.id);
  }
  return false;
};

/** The `n` of a `rule-<n>` id, else 0. */
const suffixOf = (id) => {
  const match = typeof id === "string" ? /^rule-(\d+)$/.exec(id) : null;
  return match ? Number(match[1]) : 0;
};

/** The largest generated-looking number among `rules`' ids (the manager's high-water mark reads this too). */
export const highestRuleNumber = (rules) => (rules ?? []).reduce((high, rule) => Math.max(high, suffixOf(rule?.id)), 0);

/**
 * Give every rule an id and its canonical form. Rules with an id keep it (that is how a bulk replacement keeps a
 * handle valid); the others get `rule-<n>`, counting up from the largest of the state's `ruleSeq`, `floor` (the
 * `ruleSeq` a command carries: the manager's high-water mark) and any `rule-<n>` id given explicitly, so a removed
 * rule's id, generated or chosen, is not handed out again by the counter. Returns `{ rules, seq }`, or
 * `{ reason }` for repeated ids.
 */
export const assignRuleIds = (state, rules, floor = 0) => {
  if (hasDuplicateIds(rules)) return { reason: "duplicate-rule-id" };
  const taken = new Set(rules.filter((rule) => rule.id !== undefined).map((rule) => rule.id));
  let seq = Math.max(state.ruleSeq ?? 0, Number.isInteger(floor) && floor > 0 ? floor : 0, highestRuleNumber(rules));
  const out = rules.map((rule) => {
    if (rule.id !== undefined) return canonical(rule, rule.id);
    let id;
    do id = `rule-${++seq}`;
    while (taken.has(id));
    taken.add(id);
    return canonical(rule, id);
  });
  return { rules: out, seq };
};

/** One rule as a plain view with every default spelled out. */
export const ruleView = (rule, index) => ({
  id: rule.id,
  index,
  enabled: rule.enabled !== false,
  priority: rule.priority ?? 0,
  lifetime: rule.lifetime ?? "creation",
  match: rule.match ?? {},
  set: rule.set ?? {},
});

/** Every rule as a view, in list order. */
export const listRules = (state) => (state.config.rules ?? []).map(ruleView);

/** The index of the rule with this id, or -1. */
export const findRule = (state, id) => (state.config.rules ?? []).findIndex((rule) => rule?.id === id);

/** Does the list hold an enabled continuous rule? */
export const hasContinuous = (rules) => (rules ?? []).some((rule) => rule?.lifetime === "continuous" && rule.enabled !== false);

/** Indices in application order: lowest priority first (the highest wins), ties in list order. */
const inOrder = (rules, indices) => [...indices].sort((a, b) => (rules[a].priority ?? 0) - (rules[b].priority ?? 0) || a - b);

/**
 * The rules that would act on `win`: enabled, matching, in application order (indices into `config.rules`).
 * `lifetime` narrows to `"creation"` or `"continuous"`. This is `matchRules` minus the disabled ones, ordered.
 */
export const effectiveRules = (state, win, { lifetime } = {}) => {
  const rules = state.config.rules ?? [];
  const wanted = matchRules(state, win).filter((index) => rules[index].enabled !== false && (lifetime === undefined || (rules[index].lifetime ?? "creation") === lifetime));
  return inOrder(rules, wanted);
};

/**
 * Fold matched rules' `set` patches into one object, later rules overriding
 * earlier ones field-by-field; `placement` and `constraints` merge one level
 * deep across rules, the same way `config/set` merges plain objects.
 */
export const foldRuleSets = (state, indices) =>
  indices.reduce((patch, index) => {
    const set = state.config.rules[index]?.set;
    if (!set) return patch;
    const next = { ...patch };
    for (const [key, value] of Object.entries(set)) {
      next[key] = isPlainObject(value) && isPlainObject(next[key]) ? { ...next[key], ...value } : value;
    }
    return next;
  }, {});

/** Recognised `set` keys that a create command may also set explicitly (rules never override those). */
export const explicitlySet = (command, key) => Object.prototype.hasOwnProperty.call(command, key);
