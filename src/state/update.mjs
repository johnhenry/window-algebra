/**
 * The pure core: `update(state, command) → { state, events, effects }`.
 *
 * - A *command* expresses intent: { type: "window/focus", id }.
 * - *Events* record what actually happened: { type: "window/focused", id, previous }.
 *   Policy may redirect or reject a command (for example, focus goes to a modal
 *   dialog instead; a duplicate id is rejected), so events can differ from commands.
 * - *Effects* are values describing work for the effectful shell:
 *   { type: "render" }, { type: "focus", id }.
 *
 * `update` never touches the DOM, timers, randomness, or the clock. Ids are
 * supplied by the caller.
 */
import { LAYERS, ROLES, STATUSES, createWindowRecord, createWorkspace, createOutput } from "./create.mjs";
import { constrainSize } from "../geometry/rect.mjs";
import { bspInsert, bspRemove, bspSetRatio, bspRotate, bspNodeAt, bspSetRatioAt, bspReconcile, bspIds, bspResolveShown } from "../layouts/bsp.mjs";
import { treeFrom, treeFromBsp, treeSetSizesAt, treeReconcile, treeIds, treeResolveShown } from "../layouts/tree.mjs";
import { modalTarget, descendantsOf, focusable, isVisible, isBlocked, isDescendantOf, isSticky, fullscreenWindow, visibleWindows, shownTiledIds } from "./queries.mjs";
import { dropHandlers, swapWindows, DRAG_MODES, isDroppable } from "./drops.mjs";
import { validRules, validRule, foldRuleSets, effectiveRules, assignRuleIds, findRule, CONTINUOUS_FIELDS, SET_FIELDS as RULE_SET_FIELDS } from "./rules.mjs";
import { reconcilePolicies, claimsOf } from "./policy.mjs";
import { migrate } from "./migrate.mjs";
import { validModifiers } from "./modifiers.mjs";
import { finish, failureCategory, reject, edit, FORCE } from "./outcome.mjs";
import { validIntent } from "./gesture.mjs";
import { validNamespace, snapshotJSON, limitProblem, createExtensionData, errorFor } from "./extension-data.mjs";
import { same } from "./diff.mjs";

const RENDER = Object.freeze({ type: "render" });

const MODES = Object.freeze(["tiled", "floating"]);

const result = (state, events = [], effects = []) => ({ state, events, effects });
const rejected = (state, command, reason) =>
  result(state, [{ type: "command/rejected", command: command.type, id: command.id, reason }]);

/** A refusal that names its category and detail (see `finish`); `category` is `invalid`, except a limit (`conflict`). */
const refused = (state, command, reason, detail) =>
  result(state, [{ type: "command/rejected", command: command.type, id: command.id, reason, category: failureCategory(reason), detail }]);

/** The extension slot of a state, or `{}` when it is not an object (a state that skipped validation: a string is never spread). */
const slotOf = (state) => (state.extensions !== null && typeof state.extensions === "object" && !Array.isArray(state.extensions) ? state.extensions : {});

const without = (list, id) => list.filter((item) => item !== id);

const isFiniteNumber = (value) => typeof value === "number" && Number.isFinite(value);
/** A position coordinate: a finite number, or "center" (which `place` understands). */
const isCoordinate = (value) => isFiniteNumber(value) || value === "center";
/** A size: a finite, non-negative number. */
const isExtent = (value) => isFiniteNumber(value) && value >= 0;
const optional = (value, test) => value === undefined || test(value);

/** Layout types whose single `ratio` (or BSP's per-split ratio) `layout/set-ratio` can set. */
const RATIO_LAYOUTS = Object.freeze(["master-stack", "spiral", "bsp"]);

const CONSTRAINT_EXTENTS = ["minWidth", "minHeight", "maxWidth", "maxHeight", "baseWidth", "baseHeight"];
const CONSTRAINT_STEPS = ["widthIncrement", "heightIncrement"];
const validAspectRatio = (value) =>
  (isFiniteNumber(value) && value > 0) ||
  (isPlainObject(value) && optional(value.min, (v) => isFiniteNumber(v) && v > 0) && optional(value.max, (v) => isFiniteNumber(v) && v > 0) && (value.min !== undefined || value.max !== undefined));
/** Constraints are a plain object of the documented keys; `undefined`/`null` values clear a key. */
const validConstraints = (constraints) =>
  isPlainObject(constraints) &&
  Object.entries(constraints).every(([key, value]) => {
    if (value === undefined || value === null) return CONSTRAINT_EXTENTS.includes(key) || CONSTRAINT_STEPS.includes(key) || key === "aspectRatio";
    if (CONSTRAINT_EXTENTS.includes(key)) return key.startsWith("max") ? isFiniteNumber(value) ? value >= 0 : value === Infinity : isExtent(value);
    if (CONSTRAINT_STEPS.includes(key)) return isFiniteNumber(value) && value > 0;
    if (key === "aspectRatio") return validAspectRatio(value);
    return false;
  });

const CONFIG_KEYS = Object.freeze(["focusRaises", "gap", "inset", "defaultPlacement", "drag", "rules", "urgency", "snap", "direction", "bounds"]);

const setWindow = (state, id, patch) => ({
  ...state,
  windows: { ...state.windows, [id]: { ...state.windows[id], ...patch } },
});

const setWorkspace = (state, id, patch) => ({
  ...state,
  workspaces: { ...state.workspaces, [id]: { ...state.workspaces[id], ...patch } },
});

const setLayout = (state, workspaceId, fn) => {
  const ws = state.workspaces[workspaceId];
  return setWorkspace(state, workspaceId, { layout: fn(ws.layout) });
};

/** A layout spec is a function, or an object with a string `type` and (optionally) a valid `modifiers` list. */
const isValidLayoutSpec = (layout) =>
  Boolean(layout) &&
  (typeof layout === "function" || (typeof layout.type === "string" && (layout.modifiers === undefined || validModifiers(layout.modifiers))));

/** Seed a BSP spec without a tree from the workspace's current tiled order. */
const seedBspTree = (state, ws, layout) => {
  if (layout.type !== "bsp" || layout.tree) return layout;
  const tiled = ws.windows.filter((id) => isTiled(state.windows[id]));
  return { ...layout, tree: tiled.reduce((tree, id) => bspInsert(tree, { id }), null) };
};

/** Seed a docking-tree spec without a tree from the workspace's current tiled order. */
const seedTree = (state, ws, layout) => {
  if (layout.type !== "tree" || layout.tree !== undefined) return layout;
  const tiled = ws.windows.filter((id) => isTiled(state.windows[id]));
  return { ...layout, tree: treeFrom(tiled) };
};

const raiseOne = (state, id) => {
  const layer = state.windows[id].layer;
  return { ...state, stack: { ...state.stack, [layer]: [...without(state.stack[layer], id), id] } };
};

/**
 * Raise a window within its layer, and its descendants (dialogs, sheets,
 * popovers) above it: a child is never painted beneath its parent, and an
 * anchored child must follow its anchor for CSS anchor positioning to apply.
 */
const raiseInStack = (state, id) => {
  const rank = new Map(LAYERS.flatMap((layer) => state.stack[layer] ?? []).map((wid, i) => [wid, i]));
  const children = descendantsOf(state, id).sort((a, b) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0));
  return [id, ...children].reduce(raiseOne, state);
};

const lowerInStack = (state, id) => {
  const layer = state.windows[id].layer;
  return { ...state, stack: { ...state.stack, [layer]: [id, ...without(state.stack[layer], id)] } };
};

const removeFromStack = (state, id) => ({
  ...state,
  stack: Object.fromEntries(LAYERS.map((layer) => [layer, without(state.stack[layer] ?? [], id)])),
});

/** Is a window part of the tiled arrangement (and therefore of a BSP tree)? */
const isTiled = (win) => win.role === "window" && win.mode === "tiled";

const bspAdd = (state, win, target) =>
  isTiled(win) && state.workspaces[win.workspace]?.layout?.type === "bsp"
    ? setLayout(state, win.workspace, (layout) => ({
        ...layout,
        tree: bspInsert(layout.tree ?? null, { id: win.id, target }),
      }))
    : state;

const bspDrop = (state, workspaceId, id) =>
  state.workspaces[workspaceId]?.layout?.type === "bsp"
    ? setLayout(state, workspaceId, (layout) => ({ ...layout, tree: bspRemove(layout.tree ?? null, id) }))
    : state;

/**
 * Why a window can never take focus: it (or an ancestor) is hidden in the
 * scratchpad or popped out into another browser window, so there is nothing
 * to focus. `null` when focusing may succeed.
 */
const unfocusableReason = (state, id) => {
  for (let win = state.windows[modalTarget(state, id)]; win; win = win.parent ? state.windows[win.parent] : undefined) {
    if (win.workspace === null) return "not-on-workspace";
    if (win.status === "popped-out") return "popped-out";
  }
  return null;
};

/**
 * Apply focus, following policy: modal redirection, output/workspace switch,
 * restore, raise. Returns `null` (nothing changes) when the target would not
 * be visible afterwards: focus is only ever given to a window that is shown.
 * `exitFullscreen` lets an explicit request for a window hidden beneath a
 * fullscreen one end that fullscreen; without it such a window is not focused.
 */
const focusOrNull = (state, requested, { exitFullscreen = false } = {}) => {
  const target = modalTarget(state, requested);
  if (unfocusableReason(state, requested)) return null;
  const previous = state.focus.window;
  let next = state;
  const events = [];
  const win = next.windows[target];
  const ws = win.workspace != null ? next.workspaces[win.workspace] : undefined;
  const outputId = ws?.output;
  // Focusing a window on another output switches which output is focused,
  // the same way focusing one on another workspace switches the workspace.
  if (ws && outputId !== next.focusedOutput) {
    events.push({ type: "output/focused", id: outputId, previous: next.focusedOutput });
    next = { ...next, focusedOutput: outputId, activeWorkspace: next.outputs[outputId].activeWorkspace };
  }
  // A sticky window is visible on every workspace already, so focusing it
  // never needs to switch which workspace is active.
  if (win.workspace !== next.activeWorkspace && !isSticky(next, win)) {
    events.push({ type: "workspace/activated", id: win.workspace, previous: next.activeWorkspace });
    next = {
      ...next,
      activeWorkspace: win.workspace,
      ...(outputId
        ? { outputs: { ...next.outputs, [outputId]: { ...next.outputs[outputId], activeWorkspace: win.workspace } } }
        : {}),
    };
  }
  // Restore the target, and any minimized ancestor it hangs off.
  for (let w = next.windows[target]; w; w = w.parent ? next.windows[w.parent] : undefined) {
    if (w.status !== "minimized") continue;
    next = setWindow(next, w.id, { status: "normal" });
    events.push({ type: "window/restored", id: w.id });
  }
  // A fullscreen window covers everything but its own descendants.
  for (let covering = fullscreenWindow(next, outputId ?? next.focusedOutput); covering; covering = fullscreenWindow(next, outputId ?? next.focusedOutput)) {
    if (covering.id === target || isDescendantOf(next, target, covering.id)) break;
    if (!exitFullscreen) return null;
    next = setWindow(next, covering.id, { status: "normal" });
    events.push({ type: "window/status-changed", id: covering.id, status: "normal", previous: "fullscreen" });
  }
  if (!isVisible(next, target)) return null;
  if (next.config.focusRaises) next = raiseInStack(next, target);
  if (next.config.urgency?.clearOnFocus !== false && next.urgent.includes(target)) {
    next = { ...next, urgent: without(next.urgent, target) };
    events.push({ type: "window/urgent-changed", id: target, urgent: false });
  }
  next = {
    ...next,
    focus: { window: target, history: [...without(next.focus.history, target), target] },
  };
  if (target !== requested) events.push({ type: "focus/redirected", requested, id: target });
  if (target !== previous) events.push({ type: "window/focused", id: target, previous });
  return result(next, events, [RENDER, { type: "focus", id: target }]);
};

/** `focusOrNull`, but an unfocusable target is simply left alone. */
const applyFocus = (state, requested, options) => focusOrNull(state, requested, options) ?? result(state);

/** Focus on behalf of a command that names its target: unfocusable means rejected. */
const focusCommand = (state, command, id) =>
  focusOrNull(state, id, { exitFullscreen: true }) ??
  rejected(state, command, unfocusableReason(state, id) ?? "not-visible");

/**
 * Put a window and all its descendants on a workspace, whatever workspace (or
 * the scratchpad) they were on. Moving a scratchpad window onto a workspace
 * directly pulls it out of the scratchpad for good.
 */
const moveFamilyTo = (state, win, target) => {
  let next = state;
  for (const id of [win.id, ...descendantsOf(state, win.id)]) {
    const from = next.windows[id].workspace;
    // A hidden scratchpad window (workspace: null) belongs to no workspace yet.
    if (from !== null) {
      next = setWorkspace(next, from, { windows: without(next.workspaces[from].windows, id) });
      next = bspDrop(next, from, id);
    }
    next = setWindow(next, id, { workspace: target });
    next = setWorkspace(next, target, { windows: [...next.workspaces[target].windows, id] });
    next = bspAdd(next, next.windows[id]);
  }
  if (win.scratchpad) {
    const { scratchpad: _scratchpad, ...rest } = next.windows[win.id];
    next = {
      ...next,
      windows: { ...next.windows, [win.id]: rest },
      lastScratchpad: next.lastScratchpad === win.id ? null : next.lastScratchpad,
    };
  }
  return next;
};

/** After the focused window disappears, focus the most recent remaining focusable window. */
const refocus = (state) => {
  if (state.focus.window && isVisible(state, state.focus.window)) return result(state);
  const candidates = new Set(focusable(state));
  const history = state.focus.history.filter((id) => state.windows[id]);
  const fallback = [...history].reverse().find((id) => candidates.has(id));
  const cleaned = { ...state, focus: { window: null, history } };
  if (fallback) return applyFocus(cleaned, fallback);
  return result(cleaned, state.focus.window ? [{ type: "window/blurred", id: state.focus.window }] : [], [
    { type: "focus", id: null },
  ]);
};

/**
 * Apply a folded rule `set` patch to a freshly built window record, skipping
 * any field the create command set explicitly (those always win over rules).
 * `placement` and `constraints` merge one level deep; `constraints` is
 * re-clamped against the window's placement afterwards.
 */
const applyRulePatch = (win, patch, command) => {
  let next = win;
  for (const key of RULE_SET_FIELDS) {
    if (patch[key] === undefined) continue;
    if (Object.prototype.hasOwnProperty.call(command, key)) continue;
    if (key === "placement") next = { ...next, placement: { ...next.placement, ...patch.placement } };
    else if (key === "constraints") next = { ...next, constraints: { ...next.constraints, ...patch.constraints } };
    else if (key === "draggable") {
      if (patch.draggable === false) next = { ...next, draggable: false };
      else {
        const { draggable: _drop, ...rest } = next;
        next = rest;
      }
    } else next = { ...next, [key]: patch[key] };
  }
  if (patch.constraints !== undefined && !Object.prototype.hasOwnProperty.call(command, "constraints")) {
    next = { ...next, placement: { ...next.placement, ...constrainSize(next.placement, next.constraints) } };
  }
  return next;
};

const samePlacement = (a, b) => ["x", "y", "width", "height"].every((key) => Object.is(a[key], b[key]));

/** Requested versus accepted geometry for the fields a command set. */
const geometryEdits = (id, command, placement) =>
  ["x", "y", "width", "height"].filter((key) => command[key] !== undefined && command[key] !== null).map((key) => edit(id, key, command[key], placement[key]));

const merge = (a, b) => result(b.state, [...a.events, ...b.events], [...a.effects, ...b.effects]);

/** Install a new `config.rules` list (and the id counter), saying what happened and that the list changed. */
const setRules = (state, rules, events, seq = state.ruleSeq ?? 0) =>
  result({ ...state, config: { ...state.config, rules }, ruleSeq: seq }, [...events, { type: "rules/changed", rules }], [RENDER]);

const toggleRule = (state, command, enabled) => {
  const at = findRule(state, command.id);
  if (at === -1) return rejected(state, command, "unknown-rule");
  const old = state.config.rules[at];
  if ((old.enabled !== false) === enabled) return result(state);
  const { enabled: _was, ...rest } = old;
  const rule = enabled ? rest : { ...rest, enabled: false };
  return setRules(state, state.config.rules.map((r, i) => (i === at ? rule : r)), [{ type: enabled ? "rule/enabled" : "rule/disabled", id: command.id, index: at }]);
};

const handlers = {
  "window/create"(state, command) {
    const { id } = command;
    if (typeof id !== "string" || !id) return rejected(state, command, "missing-id");
    if (state.windows[id]) return rejected(state, command, "duplicate-id");
    if (command.parent != null && !state.windows[command.parent]) return rejected(state, command, "unknown-parent");
    if (command.parent != null && state.windows[command.parent].workspace === null) return rejected(state, command, "hidden-parent");
    if (command.role !== undefined && !ROLES.includes(command.role)) return rejected(state, command, "unknown-role");
    if (command.layer !== undefined && !LAYERS.includes(command.layer)) return rejected(state, command, "unknown-layer");
    if (command.mode !== undefined && !MODES.includes(command.mode)) return rejected(state, command, "unknown-mode");
    let win = createWindowRecord(command, state);
    // Creation defaults: the enabled rules that match, lowest priority first. Continuous rules are kept by
    // `reconcilePolicies` after the command; a field (a placement key) this command set itself is never theirs.
    const appliedRules = effectiveRules(state, win, { lifetime: "creation" });
    if (appliedRules.length) win = applyRulePatch(win, foldRuleSets(state, appliedRules), command);
    // What the command set itself is the user's, whichever rules exist now or later (placement: key by key).
    const claims = claimsOf(command);
    if (claims) win = { ...win, policy: claims };
    if (!state.workspaces[win.workspace]) return rejected(state, command, "unknown-workspace");
    // A modal dialog on another workspace than its parent would block a window the user can see with a dialog they cannot.
    if (win.modal && win.parent && state.windows[win.parent].workspace !== win.workspace) {
      return rejected(state, command, "parent-on-other-workspace");
    }
    let next = { ...state, windows: { ...state.windows, [id]: win } };
    next = setWorkspace(next, win.workspace, { windows: [...next.workspaces[win.workspace].windows, id] });
    next = bspAdd(next, win, state.focus.window);
    next = { ...next, stack: { ...next.stack, [win.layer]: [...next.stack[win.layer], id] } };
    const createdEvent = { type: "window/created", id };
    if (appliedRules.length) {
      createdEvent.rules = appliedRules;
      createdEvent.ruleIds = appliedRules.map((index) => state.config.rules[index].id);
    }
    const created = result(next, [createdEvent], [RENDER]);
    if (command.focus === false || win.workspace !== next.activeWorkspace) return created;
    return merge(created, applyFocus(next, id));
  },

  "window/close"(state, command) {
    const { id } = command;
    if (!state.windows[id]) return rejected(state, command, "unknown-window");
    const doomed = [...descendantsOf(state, id).reverse(), id];
    let next = state;
    for (const victim of doomed) {
      const ws = next.windows[victim].workspace;
      // A hidden scratchpad window (workspace: null) belongs to no workspace.
      if (ws !== null) {
        next = setWorkspace(next, ws, { windows: without(next.workspaces[ws].windows, victim) });
        next = bspDrop(next, ws, victim);
      }
      next = removeFromStack(next, victim);
      const { [victim]: _removed, ...windows } = next.windows;
      next = {
        ...next,
        windows,
        focus: {
          window: next.focus.window === victim ? null : next.focus.window,
          history: without(next.focus.history, victim),
        },
        lastScratchpad: next.lastScratchpad === victim ? null : next.lastScratchpad,
        urgent: without(next.urgent, victim),
      };
    }
    const closed = result(
      next,
      doomed.map((victim) => ({ type: "window/closed", id: victim })),
      [RENDER],
    );
    return merge(closed, refocus(next));
  },

  "window/focus"(state, command) {
    if (!state.windows[command.id]) return rejected(state, command, "unknown-window");
    return focusCommand(state, command, command.id);
  },

  "window/blur"(state) {
    if (!state.focus.window) return result(state);
    const previous = state.focus.window;
    return result({ ...state, focus: { ...state.focus, window: null } }, [{ type: "window/blurred", id: previous }], [
      RENDER,
      { type: "focus", id: null },
    ]);
  },

  "focus/next"(state) {
    return cycleFocus(state, 1);
  },

  "focus/previous"(state) {
    return cycleFocus(state, -1);
  },

  /**
   * Focus the oldest urgent window (EWMH/X11-style urgency hint), switching
   * workspace if needed. Clearing the hint is a side effect of `applyFocus`
   * (see `config.urgency.clearOnFocus`).
   */
  "focus/urgent"(state, command) {
    const id = state.urgent.find((wid) => state.windows[wid] && !unfocusableReason(state, wid));
    if (!id) return rejected(state, command, "no-urgent-window");
    return focusCommand(state, command, id);
  },

  /**
   * Mark or clear a window's urgency hint. Urgency clears automatically when
   * the window gains focus, unless `config.urgency.clearOnFocus` is false.
   */
  "window/set-urgent"(state, command) {
    const { id } = command;
    if (!state.windows[id]) return rejected(state, command, "unknown-window");
    const urgent = command.urgent === undefined ? true : command.urgent;
    if (typeof urgent !== "boolean") return rejected(state, command, "invalid-urgent");
    if (state.urgent.includes(id) === urgent) return result(state);
    const next = { ...state, urgent: urgent ? [...state.urgent, id] : without(state.urgent, id) };
    return result(next, [{ type: "window/urgent-changed", id, urgent }], [RENDER]);
  },

  "window/raise"(state, command) {
    if (!state.windows[command.id]) return rejected(state, command, "unknown-window");
    return result(raiseInStack(state, command.id), [{ type: "window/raised", id: command.id }], [RENDER]);
  },

  "window/lower"(state, command) {
    if (!state.windows[command.id]) return rejected(state, command, "unknown-window");
    return result(lowerInStack(state, command.id), [{ type: "window/lowered", id: command.id }], [RENDER]);
  },

  "window/set-layer"(state, command) {
    const { id, layer } = command;
    if (!state.windows[id]) return rejected(state, command, "unknown-window");
    if (!LAYERS.includes(layer)) return rejected(state, command, "unknown-layer");
    // Descendants that shared the window's old layer travel with it (keeping their relative order), so a
    // child is never left painted beneath its parent. A child in a different layer was placed there on purpose.
    const old = state.windows[id].layer;
    const rank = new Map(LAYERS.flatMap((l) => state.stack[l] ?? []).map((wid, i) => [wid, i]));
    const moving = [id, ...descendantsOf(state, id).filter((wid) => state.windows[wid].layer === old).sort((a, b) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0))];
    let next = state;
    for (const wid of moving) {
      next = removeFromStack(next, wid);
      next = setWindow(next, wid, { layer });
      next = { ...next, stack: { ...next.stack, [layer]: [...next.stack[layer], wid] } };
    }
    return result(next, [{ type: "window/layer-changed", id, layer }], [RENDER]);
  },

  /**
   * Requested geometry. Stored regardless of mode; derive only honours it
   * when the window is floating. The manager may say no by ignoring it.
   */
  "window/move"(state, command) {
    const win = state.windows[command.id];
    if (!win) return rejected(state, command, "unknown-window");
    if (!optional(command.x, isCoordinate) || !optional(command.y, isCoordinate)) return rejected(state, command, "invalid-geometry");
    if (!optional(command.intent, validIntent)) return rejected(state, command, "invalid-intent");
    const placement = { ...win.placement, x: command.x ?? win.placement.x, y: command.y ?? win.placement.y };
    const edits = ["x", "y"].filter((key) => command[key] !== undefined).map((key) => edit(win.id, key, command[key], placement[key]));
    // A move to where the window already is changes nothing: no event and no render (a gesture's commit often is one).
    if (samePlacement(placement, win.placement)) return { ...result(state), edits };
    return { ...result(setWindow(state, win.id, { placement }), [{ type: "window/moved", id: win.id, placement }], [RENDER]), edits };
  },

  "window/resize"(state, command) {
    const win = state.windows[command.id];
    if (!win) return rejected(state, command, "unknown-window");
    if (!optional(command.width, isExtent) || !optional(command.height, isExtent) || !optional(command.x, isCoordinate) || !optional(command.y, isCoordinate)) {
      return rejected(state, command, "invalid-geometry");
    }
    if (!optional(command.intent, validIntent)) return rejected(state, command, "invalid-intent");
    const sizeValue = constrainSize(
      { width: command.width ?? win.placement.width, height: command.height ?? win.placement.height },
      win.constraints,
    );
    const placement = {
      ...win.placement,
      ...sizeValue,
      x: command.x ?? win.placement.x,
      y: command.y ?? win.placement.y,
    };
    if (samePlacement(placement, win.placement)) return { ...result(state), edits: geometryEdits(win.id, command, placement) };
    // One event, even when `x`/`y` changed too (a mixed edit, a resize from a left or top edge): its `placement`
    // is the whole new placement, position included. Emitting `window/moved` as well would double-notify drags.
    return { ...result(setWindow(state, win.id, { placement }), [{ type: "window/resized", id: win.id, placement }], [RENDER]), edits: geometryEdits(win.id, command, placement) };
  },

  "window/set-mode"(state, command) {
    const win = state.windows[command.id];
    if (!win) return rejected(state, command, "unknown-window");
    if (!MODES.includes(command.mode)) return rejected(state, command, "unknown-mode");
    if (win.mode === command.mode) return result(state);
    let next = setWindow(state, win.id, { mode: command.mode });
    next =
      command.mode === "tiled" ? bspAdd(next, next.windows[win.id], state.focus.window) : bspDrop(next, win.workspace, win.id);
    return result(next, [{ type: "window/mode-changed", id: win.id, mode: command.mode }], [RENDER]);
  },

  /**
   * Pop a tiled window out of the layout as a floating window at a position
   * (the drag-to-float gesture): one command, one undo step. Width and height
   * default to the window's stored floating size.
   */
  "window/detach"(state, command) {
    const win = state.windows[command.id];
    if (!win) return rejected(state, command, "unknown-window");
    if (state.config.drag?.toFloating === "off") return rejected(state, command, "drag-disabled");
    if (win.draggable === false) return rejected(state, command, "not-draggable");
    if (!isDroppable(state, win)) return rejected(state, command, "not-tiled");
    if (isBlocked(state, win.id)) return rejected(state, command, "blocked");
    const sizeValue = constrainSize(
      { width: command.width ?? win.placement.width, height: command.height ?? win.placement.height },
      win.constraints,
    );
    const placement = { ...win.placement, ...sizeValue, x: command.x ?? win.placement.x, y: command.y ?? win.placement.y };
    let next = setWindow(state, win.id, { mode: "floating", placement });
    next = bspDrop(next, win.workspace, win.id);
    next = raiseInStack(next, win.id);
    return { ...result(next, [{ type: "window/detached", id: win.id, placement }], [RENDER]), edits: geometryEdits(win.id, command, placement) };
  },

  "window/toggle-floating"(state, command) {
    const win = state.windows[command.id];
    if (!win) return rejected(state, command, "unknown-window");
    return handlers["window/set-mode"](state, { ...command, mode: win.mode === "tiled" ? "floating" : "tiled" });
  },

  "window/minimize"(state, command) {
    return setStatus(state, command, "minimized");
  },
  "window/maximize"(state, command) {
    return setStatus(state, command, "maximized");
  },
  "window/fullscreen"(state, command) {
    return setStatus(state, command, "fullscreen");
  },
  "window/restore"(state, command) {
    return setStatus(state, command, "normal");
  },
  /** Maximize, or restore a window that is already maximized. */
  "window/toggle-maximize"(state, command) {
    const win = state.windows[command.id];
    if (!win) return rejected(state, command, "unknown-window");
    return setStatus(state, command, win.status === "maximized" ? "normal" : "maximized");
  },
  /** Fullscreen, or restore a window that is already fullscreen. */
  "window/toggle-fullscreen"(state, command) {
    const win = state.windows[command.id];
    if (!win) return rejected(state, command, "unknown-window");
    return setStatus(state, command, win.status === "fullscreen" ? "normal" : "fullscreen");
  },
  /** Flip `sticky` (see `window/set-sticky`). */
  "window/toggle-sticky"(state, command) {
    const win = state.windows[command.id];
    if (!win) return rejected(state, command, "unknown-window");
    return handlers["window/set-sticky"](state, { ...command, sticky: !win.sticky });
  },

  /**
   * GoldenLayout/Dockview-style pop-out: leave the layout for a separate
   * browser window, like `window/minimize` (see `isVisible`/`isBlocked`,
   * "visible elsewhere") but distinct so the browser shell
   * (`browser/popouts.mjs`, `attachPopouts`) can tell the two apart and
   * actually open/close the popup. Refused while a modal child blocks the
   * window, same as `window/detach`; already popped out is a no-op.
   */
  "window/pop-out"(state, command) {
    const win = state.windows[command.id];
    if (!win) return rejected(state, command, "unknown-window");
    if (win.status === "popped-out") return result(state);
    if (isBlocked(state, win.id)) return rejected(state, command, "blocked");
    const next = setWindow(state, win.id, { status: "popped-out" });
    const changed = result(
      next,
      [{ type: "window/status-changed", id: win.id, status: "popped-out", previous: win.status }],
      [RENDER],
    );
    return merge(changed, refocus(next));
  },

  /**
   * Reverse of `window/pop-out`. Like `window/restore` and every other status
   * setter, a window that is not popped out is a no-op (it used to be
   * rejected with `not-popped-out`). Unlike `window/restore` it only ever
   * undoes a pop-out: a minimized or maximized window is left alone.
   */
  "window/pop-in"(state, command) {
    const win = state.windows[command.id];
    if (!win) return rejected(state, command, "unknown-window");
    if (win.status !== "popped-out") return result(state);
    const next = setWindow(state, win.id, { status: "normal" });
    return result(next, [{ type: "window/status-changed", id: win.id, status: "normal", previous: "popped-out" }], [RENDER]);
  },

  /**
   * Set (or, with `data: undefined`, clear) a window's `data`: the opaque payload `window/create` takes. Here it must be plain
   * JSON (the same rules, size cap and one-pass copy as extension data), so a state stays serializable; an equal value changes nothing.
   */
  "window/set-data"(state, command) {
    const win = state.windows[command.id];
    if (!win) return rejected(state, command, "unknown-window");
    const { data: old, ...rest } = win;
    if (command.data === undefined) return Object.hasOwn(win, "data") ? result({ ...state, windows: { ...state.windows, [win.id]: rest } }, [{ type: "window/data-changed", id: win.id }]) : result(state);
    const checked = snapshotJSON(command.data);
    if (!checked.ok) return refused(state, command, "invalid-window-data", { id: win.id, ...checked.problem });
    if (Object.hasOwn(win, "data") && same(old, checked.value)) return result(state);
    return result({ ...state, windows: { ...state.windows, [win.id]: { ...rest, data: checked.value } } }, [{ type: "window/data-changed", id: win.id }]);
  },

  "window/set-title"(state, command) {
    if (!state.windows[command.id]) return rejected(state, command, "unknown-window");
    return result(setWindow(state, command.id, { title: String(command.title ?? "") }), [
      { type: "window/retitled", id: command.id, title: command.title },
    ], [RENDER]);
  },

  /**
   * Hand a field a user's edit has been holding back to the continuous rules again (`{ id, field }`). The rules
   * take it at once if they still match; nothing else ever lifts an override. `unchanged` when the field is not overridden.
   */
  "window/release-override"(state, command) {
    const win = state.windows[command.id];
    if (!win) return rejected(state, command, "unknown-window");
    if (!CONTINUOUS_FIELDS.includes(command.field)) return rejected(state, command, "invalid-field");
    const held = win.policy?.[command.field];
    if (!held?.overridden && !held?.claimed) return result(state);
    // A ruled lease that only carries claimed keys keeps the rule's part; an override or a bare claim goes.
    const { claimed: _keys, ...ruledPart } = held;
    const keepLease = !held.overridden && held.rule !== undefined ? { ...win.policy, [command.field]: ruledPart } : null;
    const { [command.field]: _released, ...rest } = win.policy;
    const policy = keepLease ?? rest;
    const { policy: _old, ...plain } = win;
    const next = { ...state, windows: { ...state.windows, [win.id]: Object.keys(policy).length ? { ...plain, policy } : plain } };
    return result(next, [{ type: "window/override-released", id: win.id, field: command.field }], [RENDER]);
  },

  "window/set-constraints"(state, command) {
    const win = state.windows[command.id];
    if (!win) return rejected(state, command, "unknown-window");
    if (!validConstraints(command.constraints)) return rejected(state, command, "invalid-constraints");
    const constraints = { ...win.constraints, ...command.constraints };
    const placement = { ...win.placement, ...constrainSize(win.placement, constraints) };
    return result(setWindow(state, win.id, { constraints, placement }), [
      { type: "window/constrained", id: win.id, constraints },
    ], [RENDER]);
  },

  /** Swap two windows' positions in the workspace order (and BSP tree). */
  "window/swap"(state, command) {
    const { id, target } = command;
    const wa = state.windows[id];
    const wb = state.windows[target];
    if (!wa || !wb) return rejected(state, command, "unknown-window");
    if (wa.workspace === null || wb.workspace === null) return rejected(state, command, "not-on-workspace");
    if (wa.workspace !== wb.workspace) return rejected(state, command, "different-workspaces");
    if (id === target) return result(state);
    const next = swapWindows(state, id, target);
    return result(next, [{ type: "window/swapped", id, target }], [RENDER]);
  },

  /** Move a window to the front of the workspace order (the master position). */
  "window/promote"(state, command) {
    const win = state.windows[command.id];
    if (!win) return rejected(state, command, "unknown-window");
    const ws = state.workspaces[win.workspace];
    // A window hidden in the scratchpad has no workspace (and so no master slot).
    if (!ws) return rejected(state, command, "not-on-workspace");
    const tiled = ws.windows.filter((id) => isTiled(state.windows[id]));
    if (tiled[0] === win.id || !isTiled(win)) return result(state);
    return handlers["window/swap"](state, { type: "window/swap", id: win.id, target: tiled[0] });
  },

  "window/move-to-workspace"(state, command) {
    const win = state.windows[command.id];
    if (!win) return rejected(state, command, "unknown-window");
    const target = command.workspace;
    if (!state.workspaces[target]) return rejected(state, command, "unknown-workspace");
    // A child follows its parent; moving it alone would strand a dialog away from the window it blocks.
    if (win.parent) return rejected(state, command, "has-parent");
    if (win.workspace === target) return result(state);
    const next = moveFamilyTo(state, win, target);
    const moved = result(next, [{ type: "window/workspace-changed", id: win.id, workspace: target }], [RENDER]);
    // follow: go with the window (activate its new workspace and focus it).
    if (command.follow) return merge(moved, applyFocus(next, win.id, { exitFullscreen: true }));
    return merge(moved, refocus(next));
  },

  /**
   * i3-style scratchpad: hide a window off every workspace. It keeps its
   * `workspace` as `null` (belonging to no workspace) while hidden, is
   * marked `scratchpad: true` for as long as it remains one (shown or
   * hidden), and forced to floating mode so a later `scratchpad/toggle`
   * always shows it as a floating window. Already-hidden is a no-op.
   */
  "window/to-scratchpad"(state, command) {
    const { id } = command;
    const win = state.windows[id];
    if (!win) return rejected(state, command, "unknown-window");
    if (win.parent) return rejected(state, command, "has-parent");
    if (win.workspace === null) return result(state);
    const from = win.workspace;
    let next = setWorkspace(state, from, { windows: without(state.workspaces[from].windows, id) });
    next = bspDrop(next, from, id);
    next = setWindow(next, id, { scratchpad: true, mode: "floating", workspace: null });
    next = { ...next, lastScratchpad: id };
    const hidden = result(next, [{ type: "scratchpad/hidden", id }], [RENDER]);
    return merge(hidden, refocus(next));
  },

  /**
   * Show the last (or given) scratchpad window floating and centered on the
   * active workspace, focusing it; toggling the same window again hides it
   * back into the scratchpad. `id` must already be a scratchpad window
   * (sent there with `window/to-scratchpad`); with no `id`, the most
   * recently shown-or-hidden scratchpad window is used.
   */
  "scratchpad/toggle"(state, command) {
    const id = command.id ?? state.lastScratchpad;
    if (id == null) return rejected(state, command, "empty-scratchpad");
    const win = state.windows[id];
    if (!win) return rejected(state, command, "unknown-window");
    if (!win.scratchpad) return rejected(state, command, "not-scratchpad");
    let next = { ...state, lastScratchpad: id };
    if (win.workspace === null) {
      // Show: float it, centered, on the active workspace.
      const ws = next.activeWorkspace;
      next = moveFamilyTo(next, { ...win, scratchpad: false }, ws);
      next = setWindow(next, id, { placement: { ...win.placement, x: "center", y: "center" } });
      const shown = result(next, [{ type: "scratchpad/shown", id }], [RENDER]);
      return merge(shown, applyFocus(next, id, { exitFullscreen: true }));
    }
    // Hide: wherever it currently is.
    const ws = win.workspace;
    next = setWorkspace(next, ws, { windows: without(next.workspaces[ws].windows, id) });
    next = bspDrop(next, ws, id);
    next = setWindow(next, id, { workspace: null });
    const wasHidden = result(next, [{ type: "scratchpad/hidden", id }], [RENDER]);
    return merge(wasHidden, refocus(next));
  },

  /**
   * The inverse of `window/to-scratchpad`: the window stops being a scratchpad
   * window. A hidden one is placed on the active workspace and focused (it
   * keeps its floating mode); a shown one just loses the flag. Rejected with
   * `not-scratchpad` for a window that is not one.
   */
  "window/from-scratchpad"(state, command) {
    const { id } = command;
    const win = state.windows[id];
    if (!win) return rejected(state, command, "unknown-window");
    if (!win.scratchpad) return rejected(state, command, "not-scratchpad");
    const events = [{ type: "scratchpad/removed", id }];
    if (win.workspace === null) {
      const next = moveFamilyTo(state, win, state.activeWorkspace);
      return merge(result(next, events, [RENDER]), applyFocus(next, id, { exitFullscreen: true }));
    }
    const { scratchpad: _scratchpad, ...rest } = win;
    const next = { ...state, windows: { ...state.windows, [id]: rest }, lastScratchpad: state.lastScratchpad === id ? null : state.lastScratchpad };
    return result(next, events, [RENDER]);
  },

  /**
   * EWMH-style sticky: visible on every workspace, keeping its stacking.
   * Only the exception (`sticky: true`) is stored.
   */
  "window/set-sticky"(state, command) {
    const { id } = command;
    const win = state.windows[id];
    if (!win) return rejected(state, command, "unknown-window");
    const sticky = command.sticky === undefined ? true : command.sticky;
    if (typeof sticky !== "boolean") return rejected(state, command, "invalid-sticky");
    if (Boolean(win.sticky) === sticky) return result(state);
    let next;
    if (sticky) {
      next = setWindow(state, id, { sticky: true });
    } else {
      const { sticky: _sticky, ...rest } = win;
      next = { ...state, windows: { ...state.windows, [id]: rest } };
    }
    const events = [{ type: "window/sticky-changed", id, sticky }];
    // A fullscreen window made sticky is now on the screen of the workspace being looked at: it takes the
    // screen (and focus) exactly as if it had just gone fullscreen there.
    if (sticky && win.status === "fullscreen" && isVisible(next, id)) {
      const taken = takeScreen(next, next.windows[id]);
      return merge(result(taken.state, [...events, ...taken.events], [RENDER]), applyFocus(taken.state, id));
    }
    const changed = result(next, events, [RENDER]);
    return merge(changed, refocus(next));
  },

  "workspace/create"(state, command) {
    const { id } = command;
    if (typeof id !== "string" || !id) return rejected(state, command, "missing-id");
    if (state.workspaces[id]) return rejected(state, command, "duplicate-id");
    const outputId = command.output ?? state.focusedOutput;
    if (!state.outputs[outputId]) return rejected(state, command, "unknown-output");
    const ws = createWorkspace({ id, layout: command.layout ?? state.workspaces[state.activeWorkspace].layout, output: outputId });
    // A layout copied from the active workspace must not carry that workspace's windows: drop its tree and
    // every stored size or ratio, which describe those windows. (An explicit `command.layout` is taken as given.)
    if (command.layout === undefined && typeof ws.layout === "object") {
      const { tree: _tree, sizes: _sizes, ratios: _ratios, toggleLayouts: _toggle, ...rest } = ws.layout;
      ws.layout = rest.type === "bsp" ? { ...rest, tree: null } : rest;
    } else if (ws.layout.type === "bsp") ws.layout = { ...ws.layout, tree: null };
    let next = {
      ...state,
      workspaces: { ...state.workspaces, [id]: ws },
      workspaceOrder: [...state.workspaceOrder, id],
      outputs: {
        ...state.outputs,
        [outputId]: { ...state.outputs[outputId], workspaces: [...state.outputs[outputId].workspaces, id] },
      },
    };
    const created = result(next, [{ type: "workspace/created", id, output: outputId }], [RENDER]);
    return command.activate ? merge(created, handlers["workspace/activate"](next, { type: "workspace/activate", id })) : created;
  },

  /**
   * Change a workspace's id to `to`, updating every reference to it: its
   * windows, `workspaceOrder`, its output's list and active workspace, and
   * `activeWorkspace`. (`config.rules` that name the old id in `set.workspace`
   * are left as written.)
   */
  "workspace/rename"(state, command) {
    const { id, to } = command;
    const ws = state.workspaces[id];
    if (!ws) return rejected(state, command, "unknown-workspace");
    if (typeof to !== "string" || !to) return rejected(state, command, "missing-id");
    if (to === id) return result(state);
    if (state.workspaces[to]) return rejected(state, command, "duplicate-id");
    const swap = (wid) => (wid === id ? to : wid);
    const workspaces = Object.fromEntries(Object.entries(state.workspaces).map(([wid, w]) => [swap(wid), wid === id ? { ...w, id: to } : w]));
    const windows = Object.fromEntries(Object.entries(state.windows).map(([wid, win]) => [wid, win.workspace === id ? { ...win, workspace: to } : win]));
    const outputs = Object.fromEntries(
      Object.entries(state.outputs).map(([oid, out]) => [oid, { ...out, workspaces: out.workspaces.map(swap), activeWorkspace: swap(out.activeWorkspace) }]),
    );
    const next = { ...state, workspaces, windows, outputs, workspaceOrder: state.workspaceOrder.map(swap), activeWorkspace: swap(state.activeWorkspace) };
    return result(next, [{ type: "workspace/renamed", id, to }], [RENDER]);
  },

  /**
   * Move a workspace to position `index` (0-based, clamped) among its output's
   * workspaces. `workspaceOrder` follows: the output's workspaces keep
   * occupying the same slots of it, in their new order.
   */
  "workspace/reorder"(state, command) {
    const { id, index } = command;
    const ws = state.workspaces[id];
    if (!ws) return rejected(state, command, "unknown-workspace");
    if (!Number.isInteger(index) || index < 0) return rejected(state, command, "invalid-index");
    const output = state.outputs[ws.output];
    const target = Math.min(index, output.workspaces.length - 1);
    if (output.workspaces.indexOf(id) === target) return result(state);
    const list = without(output.workspaces, id);
    list.splice(target, 0, id);
    const mine = new Set(output.workspaces);
    const queue = [...list];
    const workspaceOrder = state.workspaceOrder.map((wid) => (mine.has(wid) ? queue.shift() : wid));
    const next = { ...state, workspaceOrder, outputs: { ...state.outputs, [ws.output]: { ...output, workspaces: list } } };
    return result(next, [{ type: "workspace/reordered", id, index: target }], [RENDER]);
  },

  /** Activate a workspace, switching (and focusing) its output too if it belongs to another one. */
  "workspace/activate"(state, command) {
    const ws = state.workspaces[command.id];
    if (!ws) return rejected(state, command, "unknown-workspace");
    const outputId = ws.output;
    const focusedThere = state.focusedOutput === outputId;
    const activeThere = state.outputs[outputId].activeWorkspace === command.id;
    if (focusedThere && activeThere) return result(state);
    const events = [];
    let next = state;
    if (!focusedThere) {
      events.push({ type: "output/focused", id: outputId, previous: state.focusedOutput });
      next = { ...next, focusedOutput: outputId };
    }
    if (!activeThere) {
      events.push({ type: "workspace/activated", id: command.id, previous: state.outputs[outputId].activeWorkspace });
      next = { ...next, outputs: { ...next.outputs, [outputId]: { ...next.outputs[outputId], activeWorkspace: command.id } } };
    }
    next = { ...next, activeWorkspace: command.id };
    return merge(result(next, events, [RENDER]), refocus({ ...next, focus: { ...next.focus, window: null } }));
  },

  "workspace/remove"(state, command) {
    const { id } = command;
    const ws = state.workspaces[id];
    if (!ws) return rejected(state, command, "unknown-workspace");
    if (state.workspaceOrder.length === 1) return rejected(state, command, "last-workspace");
    if (state.outputs[ws.output].workspaces.length === 1) return rejected(state, command, "last-workspace-on-output");
    const fallback = command.fallback ?? state.workspaceOrder.find((wid) => wid !== id);
    if (!state.workspaces[fallback] || fallback === id) return rejected(state, command, "unknown-workspace");
    const localFallback = state.outputs[ws.output].workspaces.find((wid) => wid !== id);
    let next = state;
    for (const winId of state.workspaces[id].windows) {
      const win = next.windows[winId];
      // Move top-level windows (their descendants follow), and also children whose
      // parent lives on another workspace: nothing else would move them, and they
      // would be left pointing at the removed workspace.
      const parentHere = win?.parent && next.windows[win.parent]?.workspace === id;
      if (win?.workspace === id && !parentHere) {
        next = moveFamilyTo(next, win, fallback);
      }
    }
    const { [id]: _gone, ...workspaces } = next.workspaces;
    const outputId = ws.output;
    next = {
      ...next,
      workspaces,
      workspaceOrder: without(next.workspaceOrder, id),
      activeWorkspace: next.activeWorkspace === id ? localFallback : next.activeWorkspace,
      outputs: {
        ...next.outputs,
        [outputId]: {
          ...next.outputs[outputId],
          workspaces: without(next.outputs[outputId].workspaces, id),
          activeWorkspace: next.outputs[outputId].activeWorkspace === id ? localFallback : next.outputs[outputId].activeWorkspace,
        },
      },
    };
    return merge(result(next, [{ type: "workspace/removed", id, fallback }], [RENDER]), refocus(next));
  },

  /**
   * Move a workspace (and everything on it) to another output. Rejected when
   * it is the only workspace its current output has (an output always keeps
   * at least one). `activate` also focuses it (and so its new output) after
   * the move.
   */
  "workspace/move-to-output"(state, command) {
    const { id } = command;
    const ws = state.workspaces[id];
    if (!ws) return rejected(state, command, "unknown-workspace");
    const target = command.output;
    if (!state.outputs[target]) return rejected(state, command, "unknown-output");
    if (ws.output === target) return result(state);
    const source = state.outputs[ws.output];
    if (source.workspaces.length === 1) return rejected(state, command, "last-workspace-on-output");
    const localFallback = source.workspaces.find((wid) => wid !== id);
    let next = setWorkspace(state, id, { output: target });
    next = {
      ...next,
      outputs: {
        ...next.outputs,
        [ws.output]: {
          ...source,
          workspaces: without(source.workspaces, id),
          activeWorkspace: source.activeWorkspace === id ? localFallback : source.activeWorkspace,
        },
        [target]: { ...next.outputs[target], workspaces: [...next.outputs[target].workspaces, id] },
      },
    };
    if (next.focusedOutput === ws.output && next.activeWorkspace === id) {
      next = { ...next, activeWorkspace: localFallback };
    }
    const moved = result(next, [{ type: "workspace/moved-to-output", id, output: target, from: ws.output }], [RENDER]);
    if (command.activate) return merge(moved, handlers["workspace/activate"](next, { type: "workspace/activate", id }));
    return merge(moved, refocus(next));
  },

  /**
   * Replace a workspace's layout spec. A BSP spec without a tree is seeded
   * from the current order. `layout.modifiers` (see `state/modifiers.mjs`),
   * when present, must be a list of `{ type, ... }` objects.
   */
  "layout/set"(state, command) {
    const wsId = command.workspace ?? state.activeWorkspace;
    const ws = state.workspaces[wsId];
    if (!ws) return rejected(state, command, "unknown-workspace");
    if (!isValidLayoutSpec(command.layout)) return rejected(state, command, "invalid-layout");
    const layout = seedTree(state, ws, seedBspTree(state, ws, command.layout));
    return result(setWorkspace(state, wsId, { layout }), [{ type: "layout/changed", workspace: wsId, layout }], [RENDER]);
  },

  /**
   * Convert the current layout to a docking tree, so a user can start from
   * any layout: BSP's binary tree maps over exactly (`treeFromBsp`,
   * preserving every split's ratio); columns/rows become a single row/column
   * with their stored sizes carried over; master-stack becomes a row of two
   * columns (or a single column below `masterCount`); tabs/monocle become a
   * `tabs` container; anything else (spiral, grid, floating, a function
   * spec) falls back to a flat row of the current tiled order.
   */
  "layout/to-tree"(state, command) {
    const wsId = command.workspace ?? state.activeWorkspace;
    const ws = state.workspaces[wsId];
    if (!ws) return rejected(state, command, "unknown-workspace");
    // What is rendered: a minimized window has no slot in columns/rows/master-stack/..., so it has no leaf here
    // (and the stored `sizes` are parallel to the rendered windows). A BSP tree does store its slot: keep it.
    const ids = shownTiledIds(state, wsId);
    const spec = ws.layout;
    const type = spec && typeof spec === "object" ? spec.type : null;
    let tree;
    if (type === "bsp") {
      tree = treeFromBsp(bspReconcile(spec.tree, ws.windows.filter((id) => isTiled(state.windows[id]))));
    } else if (type === "columns" || type === "rows") {
      const container = type === "columns" ? "row" : "column";
      const stored = spec.sizes?.[""];
      const sizes = Array.isArray(stored) && stored.length === ids.length ? stored : undefined;
      tree = ids.length > 1 ? { type: container, children: [...ids], ...(sizes ? { sizes } : {}) } : treeFrom(ids);
    } else if (type === "master-stack") {
      const masterCount = Math.max(1, Number.isInteger(spec.masterCount) ? spec.masterCount : 1);
      if (ids.length <= masterCount) {
        tree = treeFrom(ids, { type: "column" });
      } else {
        const masters = ids.slice(0, masterCount);
        const rest = ids.slice(masterCount);
        const masterNode = masters.length === 1 ? masters[0] : { type: "column", children: masters };
        const restNode = rest.length === 1 ? rest[0] : { type: "column", children: rest };
        const ratio = typeof spec.ratio === "number" ? spec.ratio : 0.5;
        const side = spec.side === "right" ? "right" : "left";
        tree = {
          type: "row",
          children: side === "right" ? [restNode, masterNode] : [masterNode, restNode],
          sizes: side === "right" ? [1 - ratio, ratio] : [ratio, 1 - ratio],
        };
      }
    } else if (type === "tabs" || type === "monocle") {
      tree = treeFrom(ids, { type: "tabs" });
    } else {
      tree = treeFrom(ids, { type: "row" });
    }
    const layout = { type: "tree", tree };
    return result(setWorkspace(state, wsId, { layout }), [{ type: "layout/changed", workspace: wsId, layout }], [RENDER]);
  },

  /** Adjust a ratio: master-stack/spiral use `ratio`; BSP targets the split containing `id`. */
  "layout/set-ratio"(state, command) {
    const wsId = command.workspace ?? state.activeWorkspace;
    const ws = state.workspaces[wsId];
    if (!ws) return rejected(state, command, "unknown-workspace");
    if (typeof ws.layout !== "object" || !RATIO_LAYOUTS.includes(ws.layout.type)) return rejected(state, command, "not-resizable");
    if (!isFiniteNumber(command.ratio)) return rejected(state, command, "invalid-ratio");
    const ratio = Math.min(0.95, Math.max(0.05, command.ratio));
    const next =
      ws.layout.type === "bsp"
        ? setLayout(state, wsId, (layout) => ({
            ...layout,
            tree: bspSetRatio(layout.tree, command.id ?? state.focus.window, ratio),
          }))
        : setLayout(state, wsId, (layout) => ({ ...layout, ratio }));
    return result(next, [{ type: "layout/ratio-changed", workspace: wsId, ratio }], [RENDER]);
  },

  /** BSP only: flip the split containing `id` between horizontal and vertical. */
  "layout/rotate-split"(state, command) {
    const wsId = command.workspace ?? state.activeWorkspace;
    const ws = state.workspaces[wsId];
    if (!ws || ws.layout.type !== "bsp") return rejected(state, command, "not-bsp");
    const next = setLayout(state, wsId, (layout) => ({ ...layout, tree: bspRotate(layout.tree, command.id ?? state.focus.window) }));
    return result(next, [{ type: "layout/split-rotated", workspace: wsId }], [RENDER]);
  },

  /**
   * Resize a persisted split, addressed by `path` (layout-specific — see
   * docs/PRD.md, "Split sizing"): `""` for columns/rows/master-stack, a
   * "0"/"1" string locating a BSP split (`bspNodeAt`), a depth string for
   * spiral. `weights` ([a, b], or one entry per child for columns/rows)
   * replaces the split's sizes outright; `delta` nudges the current ratio
   * (master-stack/bsp/spiral) or the pair at `index`/`index + 1`
   * (columns/rows, which must already have stored sizes to nudge — resize
   * with `weights` first). Pure and validated: an unresizable layout, an
   * unknown path, or a malformed value is rejected, never thrown.
   */
  "layout/resize-split"(state, command) {
    const wsId = command.workspace ?? state.activeWorkspace;
    const ws = state.workspaces[wsId];
    if (!ws) return rejected(state, command, "unknown-workspace");
    const spec = ws.layout;
    if (!spec || typeof spec !== "object" || typeof spec.type !== "string") {
      return rejected(state, command, "not-resizable");
    }
    const path = typeof command.path === "string" ? command.path : "";
    const hasDelta = typeof command.delta === "number" && Number.isFinite(command.delta);
    const hasWeights = Array.isArray(command.weights);
    if (hasWeights && (command.weights.length < 2 || !command.weights.every((w) => typeof w === "number" && Number.isFinite(w) && w > 0))) {
      return rejected(state, command, "invalid-weights");
    }
    if (!hasDelta && !hasWeights) return rejected(state, command, "missing-value");

    const clampRatio = (value) => Math.min(0.95, Math.max(0.05, value));
    const ratioFromPair = (a, b) => (a + b > 0 ? clampRatio(a / (a + b)) : 0.5);

    let layout;
    if (spec.type === "master-stack") {
      if (path !== "") return rejected(state, command, "unknown-split");
      const side = spec.side === "right" ? "right" : "left";
      const current = typeof spec.ratio === "number" ? spec.ratio : 0.5;
      let ratio;
      if (hasWeights) {
        const [a, b] = command.weights;
        ratio = side === "right" ? ratioFromPair(b, a) : ratioFromPair(a, b);
      } else {
        ratio = clampRatio(current + (side === "right" ? -command.delta : command.delta));
      }
      layout = { ...spec, ratio };
    } else if (spec.type === "bsp") {
      if (!/^[01]*$/.test(path)) return rejected(state, command, "invalid-path");
      // `path` addresses the rendered tree (minimized leaves collapse their split); resolve it in the stored one.
      const shown = new Set(shownTiledIds(state, wsId));
      const stored = spec.tree ?? null;
      const base = bspReconcile(stored, [...bspIds(stored), ...shown]);
      const storedPath = bspResolveShown(base, shown, path);
      const node = storedPath === null ? null : bspNodeAt(base, storedPath);
      if (!node) return rejected(state, command, "unknown-split");
      const ratio = hasWeights ? ratioFromPair(command.weights[0], command.weights[1]) : clampRatio(node.ratio + command.delta);
      layout = { ...spec, tree: bspSetRatioAt(base, storedPath, ratio) };
    } else if (spec.type === "spiral") {
      const depth = Number(path);
      if (path === "" || !Number.isInteger(depth) || depth < 0) return rejected(state, command, "invalid-path");
      const ratios = Array.isArray(spec.ratios) ? spec.ratios.slice() : [];
      const current = typeof ratios[depth] === "number" ? ratios[depth] : typeof spec.ratio === "number" ? spec.ratio : 0.5;
      ratios[depth] = hasWeights ? ratioFromPair(command.weights[0], command.weights[1]) : clampRatio(current + command.delta);
      layout = { ...spec, ratios };
    } else if (spec.type === "columns" || spec.type === "rows") {
      if (path !== "") return rejected(state, command, "unknown-split");
      const stored = Array.isArray(spec.sizes?.[""]) ? spec.sizes[""] : null;
      const index = Number.isInteger(command.index) ? command.index : 0;
      if (index < 0) return rejected(state, command, "invalid-index");
      let weights;
      if (hasWeights) {
        weights = command.weights.slice();
      } else {
        if (!stored || index + 1 >= stored.length) return rejected(state, command, "missing-weights");
        weights = stored.slice();
        const total = weights[index] + weights[index + 1];
        const min = total * 0.05;
        const a = Math.min(total - min, Math.max(min, weights[index] + command.delta));
        weights[index] = a;
        weights[index + 1] = total - a;
      }
      layout = { ...spec, sizes: { ...(spec.sizes ?? {}), "": weights } };
    } else if (spec.type === "tree") {
      if (!/^(\d+(,\d+)*)?$/.test(path)) return rejected(state, command, "invalid-path");
      // `path` and `weights` describe the rendered children (dormant leaves, such as a minimized window's, are not
      // rendered and have no splitter); resolve them against the stored container and leave dormant children's weights alone.
      const shown = new Set(shownTiledIds(state, wsId));
      const stored = spec.tree ?? null;
      const base = treeReconcile(stored, [...treeIds(stored), ...shown]);
      const target = treeResolveShown(base, shown, path);
      if (!target || target.node.type === "tabs") return rejected(state, command, "unknown-split");
      const { node } = target;
      const total = node.children.length;
      const n = target.shown.length;
      const index = Number.isInteger(command.index) ? command.index : 0;
      const current = Array.isArray(node.sizes) && node.sizes.length === total && node.sizes.every((w) => typeof w === "number" && Number.isFinite(w) && w > 0) ? node.sizes : new Array(total).fill(1);
      const visibleWeights = target.shown.map((i) => current[i]);
      let weights;
      if (hasWeights) {
        if (command.weights.length !== n) return rejected(state, command, "invalid-weights");
        weights = command.weights.slice();
      } else {
        if (index < 0 || index + 1 >= n) return rejected(state, command, "invalid-index");
        weights = visibleWeights;
        const sum = weights[index] + weights[index + 1];
        const min = sum * 0.05;
        const a = Math.min(sum - min, Math.max(min, weights[index] + command.delta));
        weights[index] = a;
        weights[index + 1] = sum - a;
      }
      const merged = current.slice();
      target.shown.forEach((storedIndex, k) => (merged[storedIndex] = weights[k]));
      layout = { ...spec, tree: treeSetSizesAt(base, target.path, merged) };
    } else {
      return rejected(state, command, "not-resizable");
    }
    const next = setLayout(state, wsId, () => layout);
    return result(next, [{ type: "layout/split-resized", workspace: wsId, path }], [RENDER]);
  },

  /**
   * xmonad-style `ToggleLayouts a b`: flip a workspace between two stored
   * layout specs. `a`/`b` are optional after the first call — omitted, the
   * pair last given (`workspace.toggleLayouts`) is reused, so a bound key can
   * dispatch `{ type: "layout/toggle" }` with no arguments every time. The
   * current layout is compared to `a` by `type` alone (ratios, BSP trees,
   * modifiers, … may have drifted since); anything not `a` switches to `a`.
   */
  "layout/toggle"(state, command) {
    const wsId = command.workspace ?? state.activeWorkspace;
    const ws = state.workspaces[wsId];
    if (!ws) return rejected(state, command, "unknown-workspace");
    const stored = ws.toggleLayouts;
    const a = command.a ?? stored?.[0];
    const b = command.b ?? stored?.[1];
    if (!isValidLayoutSpec(a) || !isValidLayoutSpec(b)) return rejected(state, command, "invalid-layout");
    const sameType = (x, y) => (typeof x === "function" || typeof y === "function" ? x === y : x.type === y.type);
    const target = sameType(ws.layout, a) ? b : a;
    const layout = seedTree(state, ws, seedBspTree(state, ws, target));
    const next = setWorkspace(state, wsId, { layout, toggleLayouts: [a, b] });
    return result(next, [{ type: "layout/toggled", workspace: wsId, layout }], [RENDER]);
  },

  /**
   * Store plain JSON under `namespace` in `state.extensions` as the envelope `{ version, value }` (`{ namespace, value,
   * version? }`; `version` is the schema version of the value, 0 when absent, kept for a registered `migrate`: a manager with a
   * registration for the namespace validates the value and stamps its own version, one without ignores a caller's). The value is
   * checked and copied in one pass and that copy is what is stored. Setting what is already there changes nothing (no event). Never
   * touches rules, config or windows; the slot holds at most 64 namespaces and 2 MB (`limit-exceeded`).
   */
  "extension/set"(state, command) {
    const { namespace, value, version = 0 } = command;
    if (!validNamespace(namespace)) return refused(state, command, "invalid-namespace", { namespace: typeof namespace === "string" ? namespace : String(namespace) });
    if (!(Number.isInteger(version) && version >= 0)) return refused(state, command, "invalid-extension-data", { namespace, reason: "bad-version" });
    const checked = snapshotJSON(value);
    if (!checked.ok) return refused(state, command, "invalid-extension-data", { namespace, ...checked.problem });
    const slot = slotOf(state);
    const held = Object.hasOwn(slot, namespace) ? slot[namespace] : undefined;
    if (held && held.version === version && same(held.value, checked.value)) return result(state);
    const over = limitProblem(slot, namespace, checked.bytes);
    if (over) return refused(state, command, over.reason, over.detail);
    return result({ ...state, extensions: { ...slot, [namespace]: { version, value: checked.value } } }, [{ type: "extension/changed", namespace }]);
  },

  /** Drop a namespace's envelope. Removing what is not there changes nothing. */
  "extension/remove"(state, command) {
    const { namespace } = command;
    if (!validNamespace(namespace)) return refused(state, command, "invalid-namespace", { namespace: typeof namespace === "string" ? namespace : String(namespace) });
    if (!Object.hasOwn(slotOf(state), namespace)) return result(state);
    const { [namespace]: _gone, ...extensions } = state.extensions;
    return result({ ...state, extensions }, [{ type: "extension/changed", namespace }]);
  },

  /** Shallow patch; plain-object values (drag, defaultPlacement) merge one level deep. */
  "config/set"(state, command) {
    const { type: _type, ruleSeq: floor, ...patch } = command;
    if (Object.keys(patch).some((key) => !CONFIG_KEYS.includes(key))) return rejected(state, command, "invalid-config");
    if (patch.focusRaises !== undefined && typeof patch.focusRaises !== "boolean") return rejected(state, command, "invalid-config");
    if (patch.direction !== undefined && patch.direction !== "ltr" && patch.direction !== "rtl") return rejected(state, command, "invalid-config");
    if (patch.bounds !== undefined && patch.bounds !== "stage" && patch.bounds !== "none") return rejected(state, command, "invalid-config");
    if (!optional(patch.gap, isExtent) || !optional(patch.inset, isExtent)) return rejected(state, command, "invalid-config");
    const placement = patch.defaultPlacement;
    if (placement !== undefined) {
      if (!isPlainObject(placement)) return rejected(state, command, "invalid-config");
      if (!Object.keys(placement).every((key) => ["x", "y", "width", "height"].includes(key))) return rejected(state, command, "invalid-config");
      if (!optional(placement.x, isCoordinate) || !optional(placement.y, isCoordinate)) return rejected(state, command, "invalid-config");
      if (!optional(placement.width, isExtent) || !optional(placement.height, isExtent)) return rejected(state, command, "invalid-config");
    }
    const drag = patch.drag;
    if (drag !== undefined) {
      if (!isPlainObject(drag)) return rejected(state, command, "invalid-config");
      if (drag.tiled !== undefined && !DRAG_MODES.includes(drag.tiled)) return rejected(state, command, "invalid-config");
      if (drag.tooSmall !== undefined && drag.tooSmall !== "allow" && drag.tooSmall !== "reject") return rejected(state, command, "invalid-config");
      if (drag.edgeZone !== undefined && !(Number(drag.edgeZone) >= 0 && Number(drag.edgeZone) <= 0.5)) return rejected(state, command, "invalid-config");
      if (drag.toFloating !== undefined && !["modifier", "threshold", "off"].includes(drag.toFloating)) return rejected(state, command, "invalid-config");
      if (drag.toTiled !== undefined && !["modifier", "always", "off"].includes(drag.toTiled)) return rejected(state, command, "invalid-config");
    }
    if (patch.rules !== undefined && !validRules(patch.rules)) return rejected(state, command, "invalid-config");
    const urgency = patch.urgency;
    if (urgency !== undefined) {
      if (!isPlainObject(urgency)) return rejected(state, command, "invalid-config");
      if (urgency.clearOnFocus !== undefined && typeof urgency.clearOnFocus !== "boolean") return rejected(state, command, "invalid-config");
    }
    const snap = patch.snap;
    if (snap !== undefined) {
      if (!isPlainObject(snap)) return rejected(state, command, "invalid-config");
      if (snap.edges !== undefined && typeof snap.edges !== "boolean") return rejected(state, command, "invalid-config");
      if (snap.threshold !== undefined && !(Number(snap.threshold) >= 0)) return rejected(state, command, "invalid-config");
      if (snap.magnet !== undefined && !(Number(snap.magnet) >= 0)) return rejected(state, command, "invalid-config");
      if (snap.zones !== undefined && !["halves-quarters", "halves", "quarters", "off"].includes(snap.zones)) return rejected(state, command, "invalid-config");
    }
    const config = { ...state.config };
    for (const [key, value] of Object.entries(patch)) {
      config[key] = isPlainObject(value) && isPlainObject(config[key]) ? { ...config[key], ...value } : value;
    }
    let next = { ...state, config };
    if (patch.rules !== undefined) {
      const assigned = assignRuleIds(state, patch.rules, floor);
      if (assigned.reason) return rejected(state, command, assigned.reason);
      next = { ...next, config: { ...config, rules: assigned.rules }, ruleSeq: assigned.seq };
    }
    // `patch` is what was asked for; the stored rules (with their ids) are in `rules/changed`.
    return result(next, [{ type: "config/changed", patch }, ...(patch.rules === undefined ? [] : [{ type: "rules/changed", rules: next.config.rules }])], [RENDER]);
  },

  /** Replace `config.rules` wholesale. Shorthand for `config/set` with just `rules`. */
  "rules/set"(state, command) {
    const { rules } = command;
    if (!validRules(rules)) return rejected(state, command, "invalid-rules");
    const assigned = assignRuleIds(state, rules, command.ruleSeq);
    if (assigned.reason) return rejected(state, command, assigned.reason);
    return setRules(state, assigned.rules, [], assigned.seq);
  },

  /** Add one rule (`{ rule, index? }`; default: at the end). The id is `rule.id`, or the next generated one. */
  "rule/add"(state, command) {
    const { rule, index } = command;
    if (!validRule(rule)) return rejected(state, command, "invalid-rule");
    const list = state.config.rules;
    if (index !== undefined && !(Number.isInteger(index) && index >= 0 && index <= list.length)) return rejected(state, command, "invalid-index");
    if (rule.id !== undefined && findRule(state, rule.id) !== -1) return rejected(state, command, "duplicate-rule-id");
    const at = index ?? list.length;
    const assigned = assignRuleIds(state, [...list.slice(0, at), rule, ...list.slice(at)], command.ruleSeq);
    return setRules(state, assigned.rules, [{ type: "rule/added", id: assigned.rules[at].id, index: at }], assigned.seq);
  },

  /** Replace one rule's definition, keeping its id and place (`enabled` stays as it was unless the new rule says). */
  "rule/replace"(state, command) {
    const { id, rule } = command;
    const at = findRule(state, id);
    if (at === -1) return rejected(state, command, "unknown-rule");
    if (!validRule(rule) || (rule.id !== undefined && rule.id !== id)) return rejected(state, command, "invalid-rule");
    const old = state.config.rules[at];
    const { enabled = old.enabled !== false, ...rest } = rule;
    const [replaced] = assignRuleIds(state, [{ ...rest, enabled, id }]).rules;
    return setRules(state, state.config.rules.map((r, i) => (i === at ? replaced : r)), [{ type: "rule/replaced", id, index: at }]);
  },

  "rule/remove"(state, command) {
    const at = findRule(state, command.id);
    if (at === -1) return rejected(state, command, "unknown-rule");
    return setRules(state, state.config.rules.filter((_, i) => i !== at), [{ type: "rule/removed", id: command.id, index: at }]);
  },

  "rule/enable"(state, command) {
    return toggleRule(state, command, true);
  },
  "rule/disable"(state, command) {
    return toggleRule(state, command, false);
  },
  "rule/toggle"(state, command) {
    const at = findRule(state, command.id);
    if (at === -1) return rejected(state, command, "unknown-rule");
    return toggleRule(state, command, state.config.rules[at].enabled === false);
  },

  /** Move a rule to another place in the list (`{ id, index }`, the index it ends up at). */
  "rule/move"(state, command) {
    const { id, index } = command;
    const at = findRule(state, id);
    if (at === -1) return rejected(state, command, "unknown-rule");
    const list = state.config.rules;
    if (!(Number.isInteger(index) && index >= 0 && index < list.length)) return rejected(state, command, "invalid-index");
    if (index === at) return result(state);
    const rest = list.filter((_, i) => i !== at);
    return setRules(state, [...rest.slice(0, index), list[at], ...rest.slice(index)], [{ type: "rule/moved", id, index, previous: at }]);
  },

  /**
   * Create a new output (sway-style display/stage): its own workspace(s),
   * disjoint from every other output. `workspaces` (ids, or `{ id, layout }`
   * objects, like `createState`) defaults to a single `"<id>-1"` workspace.
   * `focus: true` also focuses the new output (see `output/focus`).
   */
  "output/create"(state, command) {
    const { id } = command;
    if (typeof id !== "string" || !id) return rejected(state, command, "missing-id");
    if (state.outputs[id]) return rejected(state, command, "duplicate-id");
    const specs = command.workspaces ?? [`${id}-1`];
    if (!Array.isArray(specs) || specs.length === 0) return rejected(state, command, "missing-workspaces");
    const list = [];
    for (const spec of specs) {
      const wsId = typeof spec === "string" ? spec : spec?.id;
      if (typeof wsId !== "string" || !wsId) return rejected(state, command, "missing-id");
      if (state.workspaces[wsId] || list.some((ws) => ws.id === wsId)) return rejected(state, command, "duplicate-id");
      list.push(createWorkspace(typeof spec === "string" ? { id: spec, output: id } : { ...spec, output: id }));
    }
    let next = {
      ...state,
      workspaces: { ...state.workspaces, ...Object.fromEntries(list.map((ws) => [ws.id, ws])) },
      workspaceOrder: [...state.workspaceOrder, ...list.map((ws) => ws.id)],
      outputs: { ...state.outputs, [id]: createOutput({ id, workspaces: list.map((ws) => ws.id) }) },
      outputOrder: [...state.outputOrder, id],
    };
    const created = result(next, [{ type: "output/created", id, workspaces: list.map((ws) => ws.id) }], [RENDER]);
    return command.focus ? merge(created, handlers["output/focus"](next, { type: "output/focus", id })) : created;
  },

  /**
   * Remove an output, moving all of its workspaces (and their windows) onto
   * `fallback` (default: another existing output). Rejected when it is the
   * only output (there is always at least one).
   */
  "output/remove"(state, command) {
    const { id } = command;
    if (!state.outputs[id]) return rejected(state, command, "unknown-output");
    if (state.outputOrder.length === 1) return rejected(state, command, "last-output");
    const fallback = command.fallback ?? state.outputOrder.find((oid) => oid !== id);
    if (!state.outputs[fallback] || fallback === id) return rejected(state, command, "unknown-output");
    const moving = state.outputs[id].workspaces;
    const workspaces = { ...state.workspaces };
    for (const wsId of moving) workspaces[wsId] = { ...workspaces[wsId], output: fallback };
    const fbOutput = state.outputs[fallback];
    let next = {
      ...state,
      workspaces,
      outputs: { ...state.outputs, [fallback]: { ...fbOutput, workspaces: [...fbOutput.workspaces, ...moving] } },
    };
    const { [id]: _gone, ...outputs } = next.outputs;
    next = { ...next, outputs, outputOrder: without(next.outputOrder, id) };
    if (next.focusedOutput === id) {
      next = { ...next, focusedOutput: fallback, activeWorkspace: next.outputs[fallback].activeWorkspace };
    }
    const removed = result(next, [{ type: "output/removed", id, fallback, workspaces: moving }], [RENDER]);
    return merge(removed, refocus(next));
  },

  /** Move an output to position `index` (0-based, clamped) in `outputOrder`, which focus cycling follows. */
  "output/reorder"(state, command) {
    const { id, index } = command;
    if (!state.outputs[id]) return rejected(state, command, "unknown-output");
    if (!Number.isInteger(index) || index < 0) return rejected(state, command, "invalid-index");
    const target = Math.min(index, state.outputOrder.length - 1);
    if (state.outputOrder.indexOf(id) === target) return result(state);
    const outputOrder = without(state.outputOrder, id);
    outputOrder.splice(target, 0, id);
    return result({ ...state, outputOrder }, [{ type: "output/reordered", id, index: target }], [RENDER]);
  },

  /**
   * Focus another output: the source of `workspace/activated`'s cross-output
   * counterpart. Keyboard focus follows to a focusable window on the newly
   * focused output's active workspace when the current focus isn't already
   * there (most-recently-focused first, like `refocus`), else it clears.
   */
  "output/focus"(state, command) {
    const { id } = command;
    if (!state.outputs[id]) return rejected(state, command, "unknown-output");
    if (state.focusedOutput === id) return result(state);
    const previous = state.focusedOutput;
    const next = { ...state, focusedOutput: id, activeWorkspace: state.outputs[id].activeWorkspace };
    const focused = result(next, [{ type: "output/focused", id, previous }], [RENDER]);
    const focusWin = next.focus.window ? next.windows[next.focus.window] : null;
    const focusedWs = focusWin?.workspace != null ? next.workspaces[focusWin.workspace] : undefined;
    if (focusedWs?.output === id) return focused;
    const candidates = focusable(next, id);
    if (candidates.length === 0) {
      if (!next.focus.window) return focused;
      const blurred = { ...next, focus: { ...next.focus, window: null } };
      return merge(focused, result(blurred, [{ type: "window/blurred", id: next.focus.window }], [{ type: "focus", id: null }]));
    }
    const history = next.focus.history.filter((wid) => next.windows[wid]);
    const pick = [...history].reverse().find((wid) => candidates.includes(wid)) ?? candidates[candidates.length - 1];
    return merge(focused, applyFocus(next, pick));
  },

  ...dropHandlers(),

  /**
   * An explicit undo step that changes nothing else. The result is a new (shallow-copied) state object with the same
   * content: that identity change is what makes it `applied`, so the manager records a step and notifies, where every other
   * command that changes nothing is `unchanged` and leaves no step. `label` (a non-blank string of at most 128 characters) is read by `undoLabel`.
   */
  "history/checkpoint"(state, command) {
    const { label } = command;
    // Like a transaction name: a non-blank string of at most 128 characters. The detail never echoes the value (it may not stringify).
    if (label !== undefined && (typeof label !== "string" || !label.trim() || label.length > 128)) {
      return refused(state, command, "invalid-label", { labelType: typeof label, ...(typeof label === "string" ? { length: label.length } : {}) });
    }
    return { ...result({ ...state }, [{ type: "history/checkpointed", ...(label === undefined ? {} : { label }) }]), [FORCE]: true };
  },
};

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Cycle focus among focusable windows, wrapping across outputs: every
 * output's own focusable windows, concatenated in `outputOrder`. A single
 * output degenerates to cycling within it, as before.
 */
function cycleFocus(state, direction) {
  const entries = state.outputOrder.flatMap((oid) => focusable(state, oid).map((wid) => ({ wid, oid })));
  if (entries.length === 0) return result(state);
  const index = entries.findIndex((entry) => entry.wid === state.focus.window);
  const nextIndex = index === -1 ? 0 : (index + direction + entries.length) % entries.length;
  const target = entries[nextIndex];
  if (target.oid === state.focusedOutput) return applyFocus(state, target.wid);
  const switched = { ...state, focusedOutput: target.oid, activeWorkspace: state.outputs[target.oid].activeWorkspace };
  const outputEvent = result(switched, [{ type: "output/focused", id: target.oid, previous: state.focusedOutput }], [RENDER]);
  return merge(outputEvent, applyFocus(switched, target.wid));
}

/**
 * One fullscreen window per output: when `win` is (now) fullscreen and shown,
 * every other fullscreen window shown on its output goes back to normal.
 * Returns the new state and the `window/status-changed` events it caused.
 */
function takeScreen(state, win) {
  const outputId = state.workspaces[win.workspace]?.output;
  let next = state;
  const events = [];
  if (outputId !== undefined && isVisible(next, win.id)) {
    for (const other of visibleWindows(next, outputId)) {
      if (other.id === win.id || other.status !== "fullscreen") continue;
      next = setWindow(next, other.id, { status: "normal" });
      events.push({ type: "window/status-changed", id: other.id, status: "normal", previous: "fullscreen" });
    }
  }
  return { state: next, events };
}

function setStatus(state, command, status) {
  const win = state.windows[command.id];
  if (!win) return rejected(state, command, "unknown-window");
  if (!STATUSES.includes(status)) return rejected(state, command, "unknown-status");
  if (win.status === status) return result(state);
  // A hidden scratchpad window has no screen to take: it would stay fullscreen beside the one that has it.
  if (status === "fullscreen" && win.workspace === null) return rejected(state, command, "not-on-workspace");
  let next = setWindow(state, win.id, { status });
  const events = [{ type: `window/status-changed`, id: win.id, status, previous: win.status }];
  if (status === "fullscreen") {
    const taken = takeScreen(next, next.windows[win.id]);
    next = taken.state;
    events.push(...taken.events);
  }
  const changed = result(next, events, [RENDER]);
  if (status === "minimized") return merge(changed, refocus(next));
  // Taking over the screen takes focus with it (only when the window is on screen to begin with).
  if ((status === "fullscreen" || status === "maximized") && isVisible(next, win.id)) return merge(changed, applyFocus(next, win.id));
  return changed;
}

/**
 * Command fields that name a window, workspace or output. A name that is also
 * an `Object.prototype` key (`__proto__`, `constructor`, ...) would make a
 * plain `state.windows[id]` lookup find an inherited non-window, so those
 * names are refused up front.
 */
const NAME_FIELDS = ["id", "target", "to", "parent", "workspace", "output", "fallback", "namespace"];
/** An id-bearing field that is present but not a string: refused, never coerced through `toString`. */
const badName = (value, strict) => value !== undefined && value !== null && typeof value !== "string" && (strict || typeof value === "object" || typeof value === "function");
/** `id` and `target` must be strings; `parent` and `anchor.to` must not be objects (a bad primitive there is `unknown-parent`). */
const hasNonStringName = (command) =>
  badName(command.id, true) || badName(command.target, true) || badName(command.parent, false) || badName(command.anchor?.to, false);
const hasReservedName = (command) => NAME_FIELDS.some((field) => typeof command[field] === "string" && command[field] in Object.prototype);

/** Names of all built-in commands. */
export const COMMANDS = Object.freeze(Object.keys(handlers));

/**
 * Apply one command. Unknown commands are rejected, never thrown.
 * `extensions` may add or override handlers: { "my/command": (state, cmd) => ({ state, events, effects, edits? }) }.
 * `options.context` adds the typed `change` summary (a `diffStates` diff plus requested/adjusted/affected windows).
 *
 * The result is `{ ok, outcome, state, events, effects, edits }` (accepted) or
 * `{ ok: false, outcome: "rejected", state, events, effects: [], reason, category }`; see `outcome.mjs`.
 */
export const update = (state, command, extensions, options) => {
  if (!command || typeof command.type !== "string") {
    return reject(state, { type: String(command?.type) }, "invalid-command", options);
  }
  // Own keys only: a type such as "toString" or "constructor" is not a handler inherited from Object.prototype.
  const extension = extensions && Object.hasOwn(extensions, command.type) ? extensions[command.type] : undefined;
  const handler = extension ?? (Object.hasOwn(handlers, command.type) ? handlers[command.type] : undefined);
  if (!handler) return reject(state, command, "unknown-command", options);
  if (hasNonStringName(command) || hasReservedName(command)) return reject(state, command, "invalid-id", options);
  if (handler === extension) {
    // An extension handler is user code: a throw (or a result that is not `{ state, ... }`) becomes a rejection.
    try {
      const out = handler(state, command);
      if (out === null || typeof out !== "object" || out.state === null || typeof out.state !== "object") throw new TypeError("handler result");
      return finish(state, command, joint(state, policed(state, out, extensions, command), extensions, command), options);
    } catch {
      return reject(state, command, "handler-threw", options);
    }
  }
  return finish(state, command, joint(state, policed(state, handlers[command.type](state, command), extensions, command), extensions, command), options);
};

/**
 * The key under which the geometry policy pipeline puts its joint check in the extensions map (a symbol, so it is never a
 * command type): `update` calls it after every accepted command (and after continuous rule policies have run), and it may
 * turn the result into a rejection. See `createGeometryPipeline`.
 */
export const JOINT = Symbol.for("window-algebra.joint");

/** Give the pipeline's joint check (`extensions[JOINT]`) the finished command; a throw is the policy's `policy-threw` handled inside it. */
const joint = (before, out, extensions, command) => {
  const check = extensions?.[JOINT];
  if (check === undefined || quiet > 0 || out.state === before || out.events?.some((event) => event.type === "command/rejected")) return out;
  return check(before, out, command) ?? out;
};

/**
 * Runs a command the way `update` would (the host's extension first, then the built-in handler; the manager's
 * extensions include the geometry pipeline), for a structural policy: `{ state, events, effects }`, never throwing
 * (a throw is a `handler-threw` rejection). While it runs no policy reconciles, so a policy never nests inside itself.
 */
let quiet = 0;
export const policyRunner = (extensions) => (state, command) => {
  const handler = extensions?.[command.type] ?? handlers[command.type];
  quiet++;
  try {
    const out = handler(state, command);
    if (out === null || typeof out !== "object" || out.state === null || typeof out.state !== "object") throw new TypeError("handler result");
    return { ...out, events: out.events ?? [] };
  } catch {
    return { state, events: [{ type: "command/rejected", command: command.type, id: command.id, reason: "handler-threw", category: "failed" }], effects: [] };
  } finally {
    quiet--;
  }
};

/** After an accepted command, keep continuous rule policies in step (a no-op unless some exist or the rules changed). */
const policed = (before, out, extensions, command) => {
  if (quiet > 0 || out.state === before || out.events?.some((event) => event.type === "command/rejected")) return out;
  const policy = reconcilePolicies(before, out.state, policyRunner(extensions), command);
  return policy ? { ...out, state: policy.state, events: [...(out.events ?? []), ...policy.events], effects: [...(out.effects ?? []), ...policy.effects, RENDER] } : out;
};

/** `update` returning only the next state. */
export const reduce = (state, command, extensions) => update(state, command, extensions).state;

/**
 * Replay a list of commands from an initial state (event-log style). The
 * starting state is migrated first, so replaying from an older saved origin
 * still lands on the same state a fresh `createState()` origin would.
 * A state migrate rejects (a future version, or no migration path) is
 * replayed as given, since there is nothing sound to upgrade it to.
 */
export const replay = (state, commands, extensions, options) => {
  const migrated = migrate(state);
  let start = migrated.ok ? migrated.state : state;
  // Registered extension data is brought to its version too. A start that cannot be prepared (a bad or newer payload, a
  // malformed slot) is refused with a `WindowAlgebraError` (`reason`, `category`, `detail`), never replayed as given.
  if (migrated.ok && options?.extensionData !== undefined) {
    const prepared = createExtensionData(options.extensionData).prepare(start);
    if (!prepared.ok) throw errorFor("replay()", prepared);
    start = prepared.state;
  }
  return commands.reduce((acc, cmd) => reduce(acc, cmd, extensions), start);
};
