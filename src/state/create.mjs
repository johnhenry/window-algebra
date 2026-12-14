/**
 * The logical (intent) state of the windowing world. Plain, serializable data.
 */
import { validRules, assignRuleIds } from "./rules.mjs";
import { validNamespace, jsonProblem, copyJSON, createExtensionData } from "./extension-data.mjs";

/** Stacking layers, bottom to top. Ordering within a layer lives in `state.stack`. */
export const LAYERS = Object.freeze(["background", "normal", "top", "modal", "popover", "notification", "system"]);

/** Semantic roles. Policy (derive) decides how each is presented. */
export const ROLES = Object.freeze(["window", "dialog", "sheet", "popover", "menu", "tooltip", "panel", "notification"]);

export const STATUSES = Object.freeze(["normal", "minimized", "maximized", "fullscreen", "popped-out"]);

/**
 * The current state shape's version. Bump this and add a step to `MIGRATIONS`
 * (see `state/migrate.mjs`) whenever a change to the state shape needs one.
 */
export const STATE_VERSION = 4;

/** The id of the output every state starts with (sway-style: single output until more are created). */
export const DEFAULT_OUTPUT = "primary";

export const DEFAULT_CONFIG = Object.freeze({
  /** Focusing a window also raises it within its layer. */
  focusRaises: true,
  /**
   * Reading direction of the stage: "ltr" or "rtl". Under "rtl" every
   * horizontal arrangement mirrors (see docs/api/layouts.md, "Right-to-left"):
   * the first child of a row sits on the right, `place`'s left/right and an
   * anchor's left/right sides mean inline-start/inline-end, floating `x` is
   * measured from the right edge, drop zones and keyboard arrows are mirrored.
   * May be missing on a saved state: read it as "ltr".
   */
  direction: "ltr",
  /**
   * What bounds floating windows: "stage" (default) or "none". Under "none"
   * the stage is an unbounded canvas (a pannable, zoomable world): floating
   * windows keep any coordinates, negative or far outside the stage's box,
   * and nothing clamps them into it; there are no snap zones (no half,
   * quarter or drag-to-top-edge maximize, whatever `snap.edges` says), the
   * stage edges do not attract under magnetism (other windows still do), a
   * tiled window dragged out as floating lands at the pointer unclamped, and
   * `compile` lets the root overflow (`data-wm-bounds="none"`). May be
   * missing on a saved state: read it as "stage" (`boundsOf(state)`).
   */
  bounds: "stage",
  /** Gap between tiled siblings (px), 0 for none. */
  gap: 0,
  /** Inset around the tiled area (px), 0 for none. */
  inset: 0,
  /** Default placement for newly created floating windows. */
  defaultPlacement: { x: 40, y: 40, width: 480, height: 320 },
  /**
   * Dragging windows within layouts.
   * - tiled: "swap-or-insert" | "swap" | "insert" | "off" — which drops a tiled
   *   window may make (a layout spec's own `drag` overrides it)
   * - edgeZone: fraction of a target's width/height that counts as an edge
   * - preview: show where every window would land while dragging
   * - tooSmall: "allow" | "reject" — refuse drops whose resulting slot violates
   *   min/max constraints (needs the geometry estimate the adapter supplies)
   * - toFloating: "modifier" | "threshold" | "off" — how a dragged tiled window
   *   detaches as floating (modifier held, or dragged outside the layout)
   * - toTiled: "modifier" | "always" | "off" — when a dragged floating window
   *   may be dropped into the layout
   * - crossWorkspace: dropping on a [data-wm-workspace-target] moves the window there
   * - follow: ...and activates that workspace
   */
  drag: Object.freeze({
    tiled: "swap-or-insert",
    edgeZone: 0.25,
    preview: true,
    tooSmall: "allow",
    toFloating: "modifier",
    toTiled: "modifier",
    crossWorkspace: true,
    follow: false,
  }),
  /**
   * Declarative window rules, applied in order at `window/create`; see
   * `rules.mjs`. Settable wholesale (`rules/set`) or via `config/set`.
   */
  rules: Object.freeze([]),
  /**
   * EWMH/X11-style urgency hints.
   * - clearOnFocus: focusing an urgent window clears its urgency automatically.
   */
  urgency: Object.freeze({
    clearOnFocus: true,
  }),
  /**
   * Snap zones and magnetism for floating windows (Windows Snap / macOS
   * tiling / WM magnetism). See `interaction/snap.mjs` for the pure helpers
   * this configures.
   * - edges: while dragging a floating window, approaching a stage edge or
   *   corner previews and (on release) applies a half/quarter/maximize
   *   placement.
   * - threshold: how close (px) to a stage edge/corner counts as "near".
   * - magnet: floating move/resize snaps edges to other visible windows'
   *   edges and the stage within this many px (0 disables magnetism).
   * - zones: "halves-quarters" (default) | "halves" | "quarters" | "off".
   */
  snap: Object.freeze({
    edges: true,
    threshold: 16,
    magnet: 8,
    zones: "halves-quarters",
  }),
});

const emptyStack = () => Object.fromEntries(LAYERS.map((layer) => [layer, []]));

export const createWorkspace = ({ id, layout = { type: "master-stack", ratio: 0.5 }, windows = [], output = DEFAULT_OUTPUT }) => ({
  id,
  windows: [...windows],
  layout,
  output,
});

/**
 * Create an output record: sway-style outputs (multiple displays/stages).
 * Workspaces belong to an output; each output tracks which of its own
 * workspaces is currently active.
 */
export const createOutput = ({ id, workspaces = [], activeWorkspace }) => ({
  id,
  workspaces: [...workspaces],
  activeWorkspace: activeWorkspace ?? workspaces[0],
});

/**
 * Create an initial state.
 *
 * @param {object} [options]
 * @param {Array<string|object>} [options.workspaces] workspace ids or `{ id, layout }` objects
 * @param {object} [options.layout] default layout spec for workspaces given by id
 * @param {object} [options.config] overrides for DEFAULT_CONFIG
 * @param {object} [options.extensions] initial extension data, `{ [namespace]: JSONValue }` (see `state/extension-data.mjs`)
 * @param {object} [options.extensionData] registrations (`{ [namespace]: { version, validate, migrate? } }`) the data is
 *   validated against and stamped with; a malformed value throws `TypeError`
 */
export const createState = ({ workspaces = ["main"], layout, config = {}, extensions, extensionData } = {}) => {
  const list = workspaces.map((ws) =>
    typeof ws === "string"
      ? createWorkspace({ id: ws, layout, output: DEFAULT_OUTPUT })
      : createWorkspace({ layout, output: DEFAULT_OUTPUT, ...ws }),
  );
  if (list.length === 0) throw new TypeError("createState(): at least one workspace is required.");
  const output = createOutput({ id: DEFAULT_OUTPUT, workspaces: list.map((ws) => ws.id) });
  // Rules given here get their ids the same way `rules/set` gives them.
  const ruled = config.rules === undefined ? undefined : numberRules(config.rules);
  const slot = seedExtensions(extensions, extensionData);
  return {
    version: STATE_VERSION,
    config: {
      ...DEFAULT_CONFIG,
      ...config,
      drag: { ...DEFAULT_CONFIG.drag, ...config.drag },
      urgency: { ...DEFAULT_CONFIG.urgency, ...config.urgency },
      snap: { ...DEFAULT_CONFIG.snap, ...config.snap },
      ...(ruled ? { rules: ruled.rules } : {}),
    },
    /** Counter behind generated rule ids (`rule-<n>`); only goes up within a state's history (the manager's high-water mark covers undo, reset and load). */
    ruleSeq: ruled ? ruled.seq : 0,
    windows: {},
    workspaces: Object.fromEntries(list.map((ws) => [ws.id, ws])),
    workspaceOrder: list.map((ws) => ws.id),
    activeWorkspace: list[0].id,
    /**
     * Outputs (id → { workspaces, activeWorkspace }): sway-style multiple
     * displays/stages. Every state starts with one default output holding
     * all its workspaces. `activeWorkspace` above always mirrors
     * `outputs[focusedOutput].activeWorkspace`, kept for single-output code
     * that only ever cared about "the" active workspace.
     */
    outputs: { [DEFAULT_OUTPUT]: output },
    outputOrder: [DEFAULT_OUTPUT],
    /** The output that currently has input focus; drives `activeWorkspace`. */
    focusedOutput: DEFAULT_OUTPUT,
    focus: { window: null, history: [] },
    stack: emptyStack(),
    // The most recently hidden-to or shown-from scratchpad window id, used as
    // the default target of `scratchpad/toggle {}` (no id given).
    lastScratchpad: null,
    /** Ids of windows currently marked urgent, oldest first. */
    urgent: [],
    /** Extension data, `{ [namespace]: JSONValue }`: plain data a package keeps in the state (see `state/extension-data.mjs`). */
    extensions: slot.extensions,
    /** The schema version each extension value was written at (absent: 0). */
    extensionVersions: slot.extensionVersions,
  };
};

/** The slot for `createState({ extensions, extensionData })`: copied, checked, and stamped for registered namespaces. */
const seedExtensions = (given, registrations) => {
  if (given === undefined) return { extensions: {}, extensionVersions: {} };
  if (given === null || typeof given !== "object" || Array.isArray(given)) throw new TypeError("createState(): extensions must be an object keyed by namespace.");
  const registry = registrations === undefined ? undefined : createExtensionData(registrations);
  const extensions = {};
  const extensionVersions = {};
  for (const [namespace, value] of Object.entries(given)) {
    if (!validNamespace(namespace)) throw new TypeError(`createState(): "${namespace}" is not a valid extension namespace.`);
    const verdict = registry?.has(namespace) ? registry.check(namespace, value) : { ok: jsonProblem(value) === undefined, reason: "invalid-extension-data", detail: jsonProblem(value) };
    if (!verdict.ok) throw new TypeError(`createState(): extensions["${namespace}"]: ${verdict.reason}${verdict.detail?.reason ? ` (${verdict.detail.reason})` : ""}.`);
    extensions[namespace] = copyJSON(value);
    if (verdict.version) extensionVersions[namespace] = verdict.version;
  }
  return { extensions, extensionVersions };
};

/** Ids and canonical form for a rule list given to `createState` (the same as `rules/set`; a malformed list throws). */
const numberRules = (rules) => {
  if (!Array.isArray(rules)) throw new TypeError("createState(): config.rules must be an array.");
  if (!validRules(rules)) throw new TypeError("createState(): config.rules holds a malformed rule (unknown keys, bad values, or a continuous rule that sets more than draggable/constraints).");
  const assigned = assignRuleIds({ ruleSeq: 0 }, rules);
  if (assigned.reason) throw new TypeError("createState(): config.rules has a repeated rule id.");
  return assigned;
};

/** Normalise a window description into a full window record. */
export const createWindowRecord = (
  {
    id,
    title = "",
    role = "window",
    parent = null,
    modal = false,
    mode,
    placement,
    constraints = {},
    layer,
    anchor = null,
    workspace,
    data,
    draggable,
    app,
  },
  state,
) => {
  const defaultMode = role === "window" ? "tiled" : "floating";
  const defaultLayer =
    role === "notification"
      ? "notification"
      : role === "popover" || role === "menu" || role === "tooltip"
        ? "popover"
        : modal
          ? "modal"
          : role === "panel"
            ? "top"
            : "normal";
  const record = {
    id,
    title,
    role,
    parent,
    modal: Boolean(modal),
    mode: mode ?? defaultMode,
    placement: { ...state.config.defaultPlacement, ...(placement ?? {}) },
    constraints: { ...constraints },
    status: "normal",
    layer: layer ?? defaultLayer,
    anchor,
    workspace: workspace ?? (parent && state.windows[parent]?.workspace) ?? state.activeWorkspace,
  };
  if (data !== undefined) record.data = data;
  // Only the exception is stored: windows are draggable unless pinned.
  if (draggable === false) record.draggable = false;
  // An app/window-class identifier for rule matching (EWMH WM_CLASS-like); not otherwise used.
  if (app !== undefined) record.app = app;
  return record;
};
