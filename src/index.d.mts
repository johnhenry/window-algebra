/**
 * @johnhenry/window-algebra: everything pure (the layout algebra, transforms,
 * derived layouts, geometry, interaction math, state, commands, queries,
 * history, compile, the command palette's catalog) plus `createWindowManager`.
 * Runs in Node, workers and browsers.
 */
import type { LayoutNode, ViewNode } from "./types/tree.mjs";
import type { WindowInspection, WindowExplanation, TopicExplanation, CommandExplanation, ExplainTopic, UnknownWindow, ExplainModule, ExtensionInspection } from "./explain.d.mts";
import type {
  JSONValue,
  ExtensionEnvelope,
  Bounds,
  BuiltInLayoutSpec,
  Config,
  Constraints,
  CreateStateOptions,
  Direction,
  DragMode,
  DropOp,
  DropZone,
  Layer,
  LayoutContext,
  LayoutInterpreter,
  LayoutModifier,
  LayoutSpec,
  Mode,
  OutputRecord,
  Placement,
  Point,
  Rect,
  Role,
  Rule,
  RuleLifetime,
  ContinuousField,
  RuleView,
  GovernedField,
  Size,
  State,
  Status,
  WindowInput,
  WindowRecord,
  WorkspaceInput,
  WorkspaceRecord,
} from "./types/state.mjs";
import type { Command, CommandMeta, CommandOf, CommandType, CustomCommand, GestureIntent, GesturePhase, GestureKind, GestureSource, GestureEdge, MagnetData } from "./types/commands.mjs";
import type { Effect, Event, ManagerEvent, UpdateEvent } from "./types/events.mjs";
import type { PresentationContext, RenderNode } from "./types/render.mjs";
import type { Disposer } from "./types/lifecycle.mjs";

export * from "./types/state.mjs";
export * from "./types/commands.mjs";
export * from "./types/events.mjs";
export * from "./types/tree.mjs";
export * from "./types/render.mjs";
export * from "./types/lifecycle.mjs";

// ------------------------------------------------------------------ algebra, transforms, layouts, css
export * from "./algebra/nodes.mjs";
export * from "./algebra/transforms.mjs";
export * from "./layouts/index.mjs";
export { compile, toHTML, styleText, tracks, px, anchorName, BASE_CSS, RULES_CSS, CHROME_CSS, THEME_CSS, THEME_TOKENS, SPLITTER_SIZE, tabId, panelId } from "./css/compile.mjs";
export type { ThemeToken } from "./css/compile.mjs";

// ------------------------------------------------------------------ geometry and interaction (pure)
export * as geometry from "./geometry/rect.mjs";

// ------------------------------------------------------------------ placement versus resolved rectangles

/** Why a window has no numeric rectangle: see `windowGeometry`. Every such failure has `category: "missing"`. */
export type GeometryUnavailableReason = "unknown-window" | "not-shown" | "tiled" | "css-positioned" | "css-placement" | "no-stage" | "foreign-reference";
export const GEOMETRY_UNAVAILABLE_REASONS: readonly GeometryUnavailableReason[];
/** Where a resolved rectangle came from. */
export type GeometrySource = "measured" | "placement" | "stage";
/**
 * A numeric rectangle, or an explicit statement that none can be known without measuring. `stale: true` says a
 * measurement was ignored because it predates the current state (a render is still pending).
 */
export type ResolvedRect =
  | { ok: true; rect: Rect; source: GeometrySource; space?: CoordinateSpace; stale?: true }
  | { ok: false; reason: GeometryUnavailableReason; category: "missing"; detail?: string; rect?: undefined; source?: undefined; space?: undefined; stale?: true };
/** The requested placement of a window (a CSS length or `"center"` allowed in `x`/`y`), or `undefined` for an unknown id. */
export function placementOf(state: State, id: string): Placement | undefined;
/** Resolve a requested placement to a physical, stage-space rectangle without reading the DOM. */
export function resolvePlacement(placement: Placement, stage?: Size, options?: { direction?: Direction }): ResolvedRect;
/** A window's numeric rectangle in stage space (measured, else placement, else the reason there is none). */
export function windowGeometry(state: State, id: string, options?: { measured?: Readonly<Record<string, Rect>>; stage?: Size; stale?: boolean }): ResolvedRect;

export type PhysicalEdge = "top" | "right" | "bottom" | "left";
export type LogicalEdge = "block-start" | "inline-end" | "block-end" | "inline-start";
export function physicalEdge(edge: LogicalEdge, direction?: Direction): PhysicalEdge;
export function logicalEdge(edge: PhysicalEdge, direction?: Direction): LogicalEdge;
/** The coordinates of a rectangle's four sides. */
export function physicalEdges(rect: Rect): { left: number; right: number; top: number; bottom: number };
/** Insets of a rectangle from the same-named edges of the stage; `inlineStart` is what `placement.x` means. */
export function logicalEdges(rect: Rect, stage: Size, direction?: Direction): { inlineStart: number; inlineEnd: number; blockStart: number; blockEnd: number };
/** Flip `x` between measured from the left edge and measured from the inline-start edge (its own inverse). */
export function mirrorInline(rect: Rect, stage: Size, direction?: Direction): Rect;
export function toLogicalRect(rect: Rect, stage: Size, direction?: Direction): Rect;
export function toPhysicalRect(rect: Rect, stage: Size, direction?: Direction): Rect;

export type CoordinateSpaceName = "stage" | "output" | "viewport" | "desktop";
/**
 * A structural label for a coordinate space, the same shape in window-algebra, Constrain and ecmanim (none imports
 * another). A resolved rectangle carries one as `space`. The rect rule everywhere: `(x, y)` is the minimum-coordinate
 * corner in the rect's own space (the top-left in window-algebra's Y-down spaces).
 */
export interface CoordinateSpace {
  name: string;
  units: string;
  origin: "top-left" | "center" | (string & {});
  yAxis: "down" | "up";
}
/** The label of the stage space every resolved rectangle is in: `{ name: "stage", units: "px", origin: "top-left", yAxis: "down" }`. */
export const STAGE_SPACE: Readonly<CoordinateSpace>;
export const COORDINATE_SPACES: readonly CoordinateSpaceName[];
/** A translation and uniform scale: `viewport = offset + scale * stage`. */
export interface ViewportTransform {
  x?: number;
  y?: number;
  scale?: number;
}
export interface CoordinateSpacesOptions {
  /** Per output: its origin in the shared desktop and its stage's transform into the viewport (or a `coordinates` hook). */
  outputs?: Record<string, { desktop?: Point; viewport?: ViewportTransform | { toStage(clientX: number, clientY: number): Point; scale?(): number } }>;
  /** The output used when a call names none. */
  output?: string;
}
export interface CoordinateSpaces {
  convert(point: Point, from: CoordinateSpaceName, to: CoordinateSpaceName, options?: { output?: string }): Point;
  convertRect(rect: Rect, from: CoordinateSpaceName, to: CoordinateSpaceName, options?: { output?: string }): Rect;
}
export function createCoordinateSpaces(options?: CoordinateSpacesOptions): CoordinateSpaces;

export type PopupSide = "top" | "bottom" | "left" | "right";
export interface PopupOptions {
  side?: PopupSide;
  align?: "start" | "center" | "end";
  offset?: number;
  gravity?: PopupSide;
  flip?: Array<"x" | "y">;
  slide?: Array<"x" | "y">;
  resize?: Array<"x" | "y">;
}
export interface PopupPlacement extends Rect {
  side: PopupSide;
  align: "start" | "center" | "end";
  gravity: PopupSide;
  flipped: { x: boolean; y: boolean };
  slid: { x: boolean; y: boolean };
  resized: { x: boolean; y: boolean };
  constrained: { x: boolean; y: boolean };
}
/** Wayland `xdg_positioner`-style placement of an anchored popup. */
export function positionPopup(anchorRect: Rect, popupSize: Size, stage: { x?: number; y?: number; width: number; height: number }, options?: PopupOptions): PopupPlacement;
export const POPUP_SIDES: readonly PopupSide[];

export type ResizeEdge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
export const EDGES: readonly ResizeEdge[];
export interface DragSession {
  kind: "move";
  origin: Point;
  start: Rect;
}
export interface ResizeSession {
  kind: "resize";
  origin: Point;
  start: Rect;
  edge: ResizeEdge;
  constraints: Constraints;
}
export interface PinchSession {
  kind: "pinch";
  start: Rect;
  centroid: Point;
  distance: number;
  constraints: Constraints;
}
/** Begin a move: `origin` is the pointer, `bounds` the window rect. */
export function createDrag(options: { origin: Point; bounds: Rect }): DragSession;
/** The window position for a pointer position; `snap` rounds to a grid. */
export function updateDrag(drag: DragSession, pointer: Point, options?: { snap?: number }): Point;
/** Begin a resize from an edge or corner (throws `TypeError` for an unknown edge). */
export function createResize(options: { origin: Point; bounds: Rect; edge?: ResizeEdge; constraints?: Constraints }): ResizeSession;
export function updateResize(resize: ResizeSession, pointer: Point): Rect;
/** A split ratio after dragging a divider across `total` px, clamped to 0.05..0.95. */
export function updateRatio(session: { ratio: number; origin: Point; total: number }, pointer: Point, axis?: "x" | "y"): number;
/** Begin a two-finger resize. */
export function createPinch(options: { points: [Point, Point]; bounds: Rect; constraints?: Constraints; minSize?: number }): PinchSession;
/** The rect for two pointer positions: the size scales with the finger distance, the midpoint stays put. */
export function updatePinch(pinch: PinchSession, points: [Point, Point]): Rect;
/** Classify a finished stroke as a swipe. */
export function swipeOf(stroke: { dx: number; dy: number; duration?: number }, options?: { distance?: number; dominance?: number; maxDuration?: number }): "left" | "right" | "up" | "down" | null;
export const PINCH_MIN_SIZE: number;

export type SnapZone = "maximize" | "left" | "right" | "bottom" | "top-left" | "top-right" | "bottom-left" | "bottom-right";
export const SNAP_ZONES: readonly SnapZone[];
export interface SnapOptions {
  edges?: boolean;
  threshold?: number;
  zones?: "halves-quarters" | "halves" | "quarters" | "off" | false;
  magnet?: number;
}
export function snapZoneAt(stage: Rect, point: Point, options?: SnapOptions): SnapZone | null;
export function snapZoneRect(stage: Rect, zone: SnapZone): Rect | null;
export function magnetize(rect: Rect, others?: Rect[], options?: SnapOptions): Rect;
export function magnetizeResize(rect: Rect, others?: Rect[], edge?: ResizeEdge, options?: SnapOptions): Rect;

// ------------------------------------------------------------------ state
export const LAYERS: readonly Layer[];
export const ROLES: readonly Role[];
export const STATUSES: readonly Status[];
export const STATE_VERSION: number;
/** The id of the output every state starts with (`"primary"`). */
export const DEFAULT_OUTPUT: string;
export const DEFAULT_CONFIG: Readonly<Config>;
/** A fresh state. Throws `TypeError` when `workspaces` is empty. */
export function createState(options?: CreateStateOptions): State;
export function createWorkspace(input: WorkspaceInput): WorkspaceRecord;
export function createOutput(input: { id: string; workspaces?: string[]; activeWorkspace?: string }): OutputRecord;
/** Normalize a `window/create` payload into a window record (roles, layers and the active workspace decide defaults). */
export function createWindowRecord(input: WindowInput, state: State): WindowRecord;

export type MigrationResult =
  | { ok: true; state: State; version: number }
  | { ok: false; state: null; version?: number; reason: "invalid-state" | "future-version" | "no-migration-path" };
/** Upgrade a saved state to `STATE_VERSION`. Never throws. */
export function migrate(state: unknown): MigrationResult;

// ------------------------------------------------------------------ extension data
/** What a registration's `validate` answers: `true`, or why not (`reason` ends up in the rejection's `detail.reason`, `detail` is merged into `detail`). */
export type ExtensionVerdict = true | { reason: string; detail?: Record<string, unknown> };
/** How a package registers the data it keeps in `state.extensions` under its namespace. */
export interface ExtensionRegistration<T extends JSONValue = JSONValue> {
  /** The schema version of the data this registration writes and understands (a non-negative integer). */
  version: number;
  /** `true` when the value is acceptable now; called with a copy. A throw or any other answer refuses it. */
  validate(value: JSONValue): ExtensionVerdict | boolean;
  /** Bring data written at `fromVersion` (below `version`, 0 when none is recorded) to `version`; called with a copy. Without it, older data refuses the load. */
  migrate?(fromVersion: number, value: JSONValue): T | JSONValue;
}
/** Registrations by namespace: `createWindowManager({ extensionData })`. */
export type ExtensionDataRegistrations = Record<string, ExtensionRegistration>;
/** Why the slot (or a value in it) is refused; all are category `invalid` except `limit-exceeded`, which is `conflict`. */
export type ExtensionRefusalReason = "invalid-state" | "invalid-extension-data" | "future-extension-version" | "limit-exceeded";
export type ExtensionRefusal = { ok: false; reason: ExtensionRefusalReason; category: "invalid" | "conflict"; detail: Record<string, unknown> };
/** The registry built from registrations (`createExtensionData`): used by the manager, `createState` and `replay`. */
export interface ExtensionRegistry {
  has(namespace: string): boolean;
  /** The registered version of a namespace, or `undefined`. */
  version(namespace: string): number | undefined;
  readonly namespaces: ReadonlyArray<{ readonly namespace: string; readonly version: number }>;
  readonly size: number;
  /**
   * May `value` be stored under `namespace` now? `{ ok: true, value, version }`: `value` is the deep-frozen copy that was checked
   * (one pass; store that one) and `version` is the registration's (0 for an unregistered namespace); or why not.
   */
  check(namespace: string, value: unknown): { ok: true; value: JSONValue; version: number } | ExtensionRefusal;
  /** `state` with its slot checked and every registered namespace's data migrated to its version and validated (the same reference when nothing changed), or why not. */
  prepare(state: State): { ok: true; state: State } | ExtensionRefusal;
  /** Handlers for `extension/set` that validate against the registrations over `base(state, command)`. */
  handlers(base: (state: State, command: Command) => { state: State; events?: unknown[]; effects?: unknown[]; edits?: unknown[] }): LooseHandlers;
}
/** Build (or pass through) the registry for a set of registrations. Throws `TypeError` for a malformed registration. */
export function createExtensionData(registrations?: ExtensionDataRegistrations | ExtensionRegistry): ExtensionRegistry;
/**
 * What a constructor (`createWindowManager({ state })`, `createState`) or `replay(..., { extensionData })` throws for something it
 * refuses: a `TypeError` carrying the `reason`, `category` and `detail` a rejected `load` would have had.
 */
export class WindowAlgebraError extends TypeError {
  readonly name: "WindowAlgebraError";
  readonly reason: string;
  readonly category: "invalid" | "missing" | "conflict" | "failed";
  readonly detail?: Record<string, unknown>;
  constructor(message: string, info?: { reason?: string; category?: "invalid" | "missing" | "conflict" | "failed"; detail?: Record<string, unknown> });
}
/** The most a namespace's value may take as JSON, in bytes (262144). */
export const MAX_EXTENSION_BYTES: 262144;
/** The longest a namespace name may be (128). */
export const MAX_NAMESPACE_LENGTH: 128;
/** The most namespaces the slot may hold (64): one more is `limit-exceeded`. */
export const MAX_EXTENSION_NAMESPACES: 64;
/** The most the whole slot may take as JSON, in bytes (2097152): more is `limit-exceeded`. */
export const MAX_EXTENSION_SLOT_BYTES: 2097152;
/** Migration steps keyed by the version they upgrade from. */
export const MIGRATIONS: Readonly<Record<number, (state: any) => any>>;

// ------------------------------------------------------------------ update
/** `applied`: changed as asked. `adjusted`: accepted, but a requested value was changed (clamped). `unchanged`: nothing differs. */
export type EditOutcome = "applied" | "adjusted" | "unchanged";
/**
 * The coarse class of a rejection, a closed set shared with Constrain. `reason` is the stable machine code
 * (`unknown-window`, `invalid-geometry`, ...); `category` is `invalid` (malformed input), `missing` (names something
 * that does not exist, including a foreign reference), `conflict` (well formed but refused: duplicates and policy) or
 * `failed` (an extension threw). The full table is in docs/api/errors.md.
 */
export type FailureCategory = "invalid" | "missing" | "conflict" | "failed";
/** One requested value and the one accepted. `path` is `"<window id>.<field>"`; `requested !== accepted` means the value was adjusted. */
export interface EditEffect {
  path: string;
  requested: unknown;
  accepted: unknown;
  /** The window id and the placement field (`x`, `y`, `width`, `height`) `path` names. The core always sets them; an id may contain dots, so the field is what follows the last dot of `path`. */
  id?: string;
  field?: string;
}
/** Per-command provenance inside a change summary. */
export interface ChangeStep {
  index: number;
  type: string | undefined;
  /** Windows the command names (`id`, `target`). */
  requested: string[];
  /** Other windows it changed. */
  affected: string[];
}
export interface ChangeContext {
  /** Windows named by a command (`id`, `target`), sorted. A rejected or no-op request still names its windows. */
  requested: string[];
  /** Windows whose accepted geometry differs from the request. */
  adjusted: string[];
  /** Windows that changed without being named. */
  affected: string[];
  /** One entry per command, in order. */
  steps: ChangeStep[];
  /** For each window, the indices of the commands (in `steps`) that named or changed it. */
  provenance: Record<string, number[]>;
  /** `true` for a failed batch or transaction: nothing was kept, `steps` only say what was asked, `affected` and `provenance` are empty. */
  rolledBack?: boolean;
}
/** The opt-in change summary (`{ context: true }`): a `diffStates` diff, empty for a no-op or a rejection, plus who asked for what. */
export interface ChangeSummary {
  diff: StateDiff;
  context: ChangeContext;
}
/** Options for `update`, `batch`, `wm.dispatch` and `wm.simulate`. */
export interface ResultOptions {
  /** Attach `change`. Costs a state snapshot and diff, so it is off by default; keep it out of drag loops. */
  context?: boolean;
}
/** Which geometry policies shaped a floating geometry command (see `createGeometryPipeline`). */
export interface PolicyReport {
  /** `move`, `resize`, `snap` or `detach`; absent when the pipeline stood aside (`bypassed` says why). */
  kind?: "move" | "resize" | "snap" | "detach";
  phase?: GesturePhase;
  /** Policies that took part: a preference's `fields` are the ones whose winning value survived, a requirement's the ones it changed. */
  effective: { name: string; kind: PolicyKind; weight?: number; fields: string[] }[];
  /** Policies that did not shape the result, and why. */
  suppressed: { name: string; kind: PolicyKind; reason: "bypassed" | "not-applicable" | "outweighed" | "overridden" | "tiled" | "cancel" | "restore" | "invalid-intent" | "invalid-geometry" | "missing"; by?: string; fields?: string[] }[];
  /** Set when no policy was consulted: the window is tiled or unknown, or the phase is `cancel` or `restore`. */
  bypassed?: "tiled" | "cancel" | "restore" | "invalid-intent" | "invalid-geometry" | "missing";
  /** Requirements a `bypass` named; they cannot be skipped. */
  refusedBypass?: string[];
  /** Other windows edited atomically with this one (every hop, in the order they were applied). */
  companions?: string[];
  /** With `companionDepth` above 1: each companion, the window it hangs off, how many hops from the edited window and the policies that asked for it. */
  hops?: { id: string; of: string; depth: number; policies: string[] }[];
}
/** An accepted command (`ok: true`). */
export interface Succeeded {
  ok: true;
  outcome: EditOutcome;
  /** The next state; the same reference when `outcome` is `unchanged` (or when an adjusted request left it equal). */
  state: State;
  events: UpdateEvent[];
  effects: Effect[];
  /** Requested versus accepted values (geometry commands; empty otherwise). */
  edits: EditEffect[];
  change?: ChangeSummary;
  /** Present for a floating geometry command when the manager has `policies`. */
  policies?: PolicyReport;
}
/** A refused command (`ok: false`): the state is the one passed in, there are no effects, and `events` holds the `command/rejected` event. */
export interface Rejected {
  ok: false;
  outcome: "rejected";
  state: State;
  events: UpdateEvent[];
  effects: [];
  /** The stable machine code (also the `command/rejected` event's `reason`). */
  reason: string;
  category: FailureCategory;
  message?: string;
  detail?: unknown;
  change?: ChangeSummary;
  policies?: PolicyReport;
}
export type UpdateResult = Succeeded | Rejected;

/** What one command of a batch or transaction did. */
export type BatchStep<C extends { type: string } = Command> = { index: number; command: C } & (
  | { ok: true; outcome: EditOutcome; edits: EditEffect[]; policies?: PolicyReport }
  | { ok: false; outcome: "rejected"; reason: string; category: FailureCategory; detail?: unknown; policies?: PolicyReport }
);
/** The command that failed a batch or transaction. */
export interface BatchFailure<C extends { type: string } = Command> {
  index: number;
  command: C;
  reason: string;
  category: FailureCategory;
}
export type BatchSucceeded<C extends { type: string } = Command> = Succeeded & { steps: BatchStep<C>[] };
/** A failed batch: the original `state`, no `effects`, and the `command/rejected` event of `failed`. */
export type BatchRejected<C extends { type: string } = Command> = Rejected & { failed: BatchFailure<C>; steps: BatchStep<C>[] };
export type BatchResult<C extends { type: string } = Command> = BatchSucceeded<C> | BatchRejected<C>;
/**
 * Apply commands in order, all or nothing, each validated against the state the previous one produced.
 * On a rejection the original state comes back, effects are dropped and `failed` names the command (later commands do not run).
 */
export function batch(state: State, commands: ReadonlyArray<Command>, extensions?: LooseHandlers, options?: ResultOptions): BatchResult;
export function batch<const C extends { type: string }>(state: State, commands: ReadonlyArray<Command | (C & CustomOnly<C>)>, extensions: HandlerMap<C>, options?: ResultOptions): BatchResult<Command | C>;
export function batch<E extends Extensions, const C extends CustomCommand>(state: State, commands: ReadonlyArray<Command | (C & CustomOnly<C>)>, extensions: string extends keyof E ? E : never, options?: ResultOptions): BatchResult<Command | C>;
/** What a handler returns: the next state, plus optional events and effects. A throw becomes a `handler-threw` rejection. */
export interface HandlerResult {
  state: State;
  events?: Event[];
  effects?: Effect[];
  /** Requested versus accepted values; an entry with `requested !== accepted` makes the outcome `adjusted`. */
  edits?: EditEffect[];
}
/** An extension handler: overrides (or adds) a command. `C` is the command it receives (default: any). */
export type CommandHandler<C = any> = (state: State, command: C) => HandlerResult;
/** Loosely typed handlers keyed by any string: what a registry built at run time looks like. */
export type Extensions = Record<string, CommandHandler>;

/** Optional handlers that override built-in commands; each handler's `command` is narrowed to its own type. */
export type BuiltInHandlers = { [K in CommandType]?: CommandHandler<CommandOf<K>> };
/** One required handler per custom command type in `C`, its `command` narrowed to that command. Built-in types need none. */
export type CustomHandlers<C extends { type: string }> = {
  [T in Exclude<C["type"], CommandType>]: CommandHandler<Extract<C, { type: T }>>;
};
/**
 * The discriminated handler map for the custom commands `C` (their types as keys, each handler's `command`
 * narrowed to its own payload) plus optional overrides of built-ins. Spread maps together to compose them.
 */
export type HandlerMap<C extends { type: string } = never> = BuiltInHandlers & CustomHandlers<C>;
/** The constraint `createWindowManager` infers a handler map's commands under: built-in keys narrowed, others annotated. */
export type HandlersFor<H> = { [K in keyof H]: K extends CommandType ? CommandHandler<CommandOf<K>> : (state: State, command: never) => HandlerResult };
/**
 * Ties each non-built-in key to the command its handler declares: a handler whose `command` is not `{ type: K }`
 * (filed under the wrong key) turns its own entry into `never`, so the map no longer type-checks.
 */
export type KeyTied<H> = {
  [K in keyof H]: K extends CommandType ? unknown : H[K] extends (state: any, command: infer P, ...rest: any[]) => any ? ([P] extends [{ type: K }] ? unknown : never) : unknown;
};
/** The custom commands a handler map handles, read from the `command` parameter each non-built-in handler declares. */
export type CommandsOf<H> = string extends keyof H
  ? never
  : { [K in Exclude<keyof H & string, CommandType>]: H[K] extends (state: any, command: infer P, ...rest: any[]) => any ? (P extends { type: string } ? P : never) : never }[Exclude<keyof H & string, CommandType>];
/** `BuiltInHandlers` that also tolerates other keys: the `extensions` of a built-in command. */
export type LooseHandlers = BuiltInHandlers & { [key: string]: CommandHandler<never> | undefined };

/** Check a group of handlers against the commands it handles and return it unchanged: `defineHandlers<Ping>({ ... })`. */
export function defineHandlers<C extends { type: string } = never>(handlers: HandlerMap<C>): HandlerMap<C>;
/** Or let the annotated handlers say what they handle (`(state, command: Ping) => ...`): the map keeps its own type. */
export function defineHandlers<const H extends HandlersFor<H>>(handlers: H & KeyTied<H>): H;

/**
 * Passes `C` through unless one of its command types is built in: a built-in command is checked against its own
 * payload (the first overload) and can never reach the custom-command overloads with a payload they would not check.
 */
export type CustomOnly<C extends { type: string }> = [Extract<C["type"], CommandType>] extends [never] ? unknown : never;

/** Apply one command. Unknown commands are rejected, never thrown. */
export function update(state: State, command: Command, extensions?: LooseHandlers, options?: ResultOptions): UpdateResult;
/** A custom command: the `extensions` must hold a handler for it, typed to its payload. */
export function update<const C extends { type: string }>(state: State, command: C & CustomOnly<C>, extensions: HandlerMap<C>, options?: ResultOptions): UpdateResult;
/** A custom command with a loosely typed registry (`Record<string, CommandHandler>`). */
export function update<E extends Extensions, const C extends CustomCommand>(state: State, command: C & CustomOnly<C>, extensions: string extends keyof E ? E : never, options?: ResultOptions): UpdateResult;
/** `update(...).state`. */
export function reduce(state: State, command: Command, extensions?: LooseHandlers): State;
export function reduce<const C extends { type: string }>(state: State, command: C & CustomOnly<C>, extensions: HandlerMap<C>): State;
export function reduce<E extends Extensions, const C extends CustomCommand>(state: State, command: C & CustomOnly<C>, extensions: string extends keyof E ? E : never): State;
/** Replay commands from a state (migrated first). */
export function replay(state: State, commands: ReadonlyArray<Command>, extensions?: LooseHandlers, options?: ReplayOptions): State;
export function replay<const C extends { type: string }>(state: State, commands: ReadonlyArray<Command | (C & CustomOnly<C>)>, extensions: HandlerMap<C>, options?: ReplayOptions): State;
export function replay<E extends Extensions, const C extends CustomCommand>(state: State, commands: ReadonlyArray<Command | (C & CustomOnly<C>)>, extensions: string extends keyof E ? E : never, options?: ReplayOptions): State;
/** `replay` options: `extensionData` (registrations, or a registry) checks the starting state's slot and migrates and validates its registered data first; a start that cannot be prepared throws `WindowAlgebraError`. */
export interface ReplayOptions {
  extensionData?: ExtensionDataRegistrations | ExtensionRegistry;
}
/** The 66 built-in command types, in the order the docs follow. */
export const COMMANDS: readonly CommandType[];

// ------------------------------------------------------------------ derive
export type LayoutRegistry = Record<string, LayoutInterpreter<any>>;
/** `(modifierSpec) => (interpreter) => interpreter`. */
export type ModifierFactory = (modifierSpec: LayoutModifier & Record<string, any>) => (interpreter: LayoutInterpreter<any>) => LayoutInterpreter<any>;
export type ModifierRegistry = Record<string, ModifierFactory>;

/** Derive an output's presentation tree (default: the focused output). */
export function derive(state: State, options?: { layouts?: LayoutRegistry; modifiers?: ModifierRegistry; output?: string }): LayoutNode;
/** The non-layout facts the renderer needs: focus, blocking, titles, modes, roles, direction. */
export function presentationContext(state: State): Required<PresentationContext>;
/** The built-in layout interpreters, keyed by spec type. */
export const LAYOUTS: Readonly<Record<BuiltInLayoutSpec["type"], LayoutInterpreter<any>>>;
export const MODIFIERS: Readonly<ModifierRegistry>;
export const MODIFIER_TYPES: readonly string[];
export function withModifiers(interpreter: LayoutInterpreter<any>, mods?: LayoutModifier[], registry?: ModifierRegistry): LayoutInterpreter<any>;
export function suppressesGaps(mods?: LayoutModifier[], context?: { tiledIds?: string[] }, registry?: Record<string, (mod: any, context: any) => boolean>): boolean;
/** Remap a zone-to-op map to match the axes `mirror`/`reflect-*` painted. */
export function applyModifiersToOps<T extends Partial<Record<DropZone, DropOp | null>>>(ops: T, mods?: LayoutModifier[]): T;
export function validModifiers(mods: unknown): mods is LayoutModifier[];

// ------------------------------------------------------------------ drops
export type ZoneOps = Partial<Record<DropZone, DropOp | null>>;
/** What dropping one tiled window onto another means for a layout type. */
export interface DropInterpreter {
  /** Maps each zone to an op for the target; `null` means the zone means nothing. */
  ops(spec: any, ids: string[], target: string): ZoneOps;
  /** Performs the op: the new tiled order and, for stateful layouts, the new spec. */
  apply?(spec: any, ids: string[], drop: { id: string; target: string; zone: DropZone; op: DropOp }): { ids: string[]; layout?: LayoutSpec };
}
export type DropRegistry = Record<string, DropInterpreter>;
export const DROPS: Readonly<DropRegistry>;
export const DROP_ZONES: readonly DropZone[];
export const DRAG_MODES: readonly DragMode[];
/** Build an order-based interpreter from the axis a target's neighbours sit along. */
export function orderDrops(axis: (spec: any, ids: string[], target: string) => "x" | "y" | "-x" | "-y" | "both"): DropInterpreter;
/** The `window/drop` command handler over a registry. */
export function createDropHandler(drops?: DropRegistry): CommandHandler;
/** The interpreter for a layout spec; `rtl` reads the zone-to-op map mirrored (zones are screen sides). */
export function dropInterpreterFor(drops: DropRegistry, spec: LayoutSpec | undefined, options?: { rtl?: boolean }): DropInterpreter;
/** A screen zone's mirror image in a right-to-left stage (`left` and `right` swap). */
export function mirrorZone(zone: DropZone): DropZone;
export function dragMode(state: State, workspaceId?: string): DragMode;
export function opAllowed(mode: DragMode, op: DropOp | null | undefined): boolean;
export function tiledOrder(state: State, workspaceId: string): string[];
export function isDroppable(state: State, win: WindowRecord): boolean;
/** The generic order edit: swap, or insert before/after the target. */
export function reorder(ids: string[], id: string, target: string, op: DropOp): string[];

/** Which zone of `rect` a point is in, or `null` outside it. */
export function dropZoneAt(rect: Rect, point: Point, edgeZone?: number): DropZone | null;
/** The rect of the part of a target a zone refers to. */
export function zoneRect(rect: Rect, zone: DropZone): Rect;
/** The drop under a pointer, or `null`. */
export function dropTargetAt(
  state: State,
  geometry: Record<string, Rect>,
  point: Point,
  draggedId: string,
  options?: { drops?: DropRegistry; allowFloating?: boolean },
): { target: string; zone: DropZone; op: DropOp } | null;
/** The state a drop would produce, or `null` when it would be rejected. */
export function previewDrop(
  state: State,
  drop: { id: string; target: string; zone: DropZone; geometry?: Record<string, Size> } | null | undefined,
  options?: { extensions?: Extensions },
): State | null;

// ------------------------------------------------------------------ queries
export function getWindow(state: State, id: string): WindowRecord | undefined;
export function activeWorkspace(state: State): WorkspaceRecord;
export function focusedOutput(state: State): OutputRecord;
export function outputsList(state: State): OutputRecord[];
export function outputActiveWorkspace(state: State, outputId?: string): string;
export function outputOf(state: State, workspaceId: string): string | undefined;
export function workspacesOf(state: State, outputId: string): WorkspaceRecord[];
export function focusedWindow(state: State): WindowRecord | undefined;
export function windowsIn(state: State, workspaceId?: string): WindowRecord[];
/** Sticky itself or through an ancestor. */
export function isSticky(state: State, win: WindowRecord): boolean;
export function isVisible(state: State, id: string): boolean;
export function visibleWindows(state: State, outputId?: string): WindowRecord[];
/**
 * The ids a workspace's layout interpreter receives when it is on screen: its tiled-base windows that are shown (not minimized or
 * popped out), in workspace order. Works for any workspace, not only the active one.
 */
export function shownTiledIds(state: State, workspaceId: string): string[];
export function isPoppedOut(state: State, id: string): boolean;
export function poppedOutWindows(state: State): WindowRecord[];
export function scratchpadWindows(state: State): WindowRecord[];
export function isScratchpadHidden(state: State, id: string): boolean;
export function stickyWindows(state: State): WindowRecord[];
export function childrenOf(state: State, id: string): readonly WindowRecord[];
export function modalTarget(state: State, id: string): string;
export function isBlocked(state: State, id: string): boolean;
export function blockedWindows(state: State): string[];
export function urgentWindows(state: State): string[];
export function stackingOrder(state: State): string[];
export function isDescendantOf(state: State, id: string, ancestor: string): boolean;
export function fullscreenWindow(state: State, outputId?: string): WindowRecord | undefined;
export function presentedWindows(state: State, outputId?: string): WindowRecord[];
export function focusable(state: State, outputId?: string): string[];
export function descendantsOf(state: State, id: string): string[];
export function inTiledBase(state: State, win: WindowRecord): boolean;
export function paintOrder(state: State, outputId?: string): string[];
/** The stage's reading direction (`"ltr"` when `config.direction` is missing). */
export function directionOf(state: State): Direction;
export function isRtl(state: State): boolean;
/** What bounds floating windows (`"stage"` when `config.bounds` is missing). */
export function boundsOf(state: State): Bounds;
/** Indices of every rule whose `match` accepts the window (enabled or not), in list order. */
export function matchRules(state: State, win: Partial<WindowRecord> & { id: string }): number[];
/** Indices of the rules that would act on the window: enabled and matching, in application order (lowest priority first); `lifetime` narrows. */
export function effectiveRules(state: State, win: Partial<WindowRecord> & { id: string }, options?: { lifetime?: RuleLifetime }): number[];
/** Every rule as a view with its defaults spelled out. */
export function listRules(state: State): RuleView[];
/** The index of the rule with this id, or -1. */
export function findRule(state: State, id: string): number;
export function validRules(rules: unknown): rules is Rule[];
export function validRule(rule: unknown): rule is Rule;
export const CONTINUOUS_FIELDS: readonly ContinuousField[];
export const LIFETIMES: readonly RuleLifetime[];
/** Which rules touch a window, kept apart: `matching` (all that match), `effective` (enabled, in application order) and `governed` (continuous policies in force). */
export type RulesFor =
  | { ok: true; id: string; matching: RuleView[]; effective: RuleView[]; governed: Partial<Record<ContinuousField, GovernedField>> }
  | { ok: false; outcome: "rejected"; reason: "unknown-window" | "foreign-reference"; category: FailureCategory };
export function rulesFor(state: State, id: string): RulesFor;
/** The continuous policies in force on a window record. */
export function governedFields(win: WindowRecord): Partial<Record<ContinuousField, GovernedField>>;
export const MATCH_FIELDS: readonly string[];
export const SET_FIELDS: readonly string[];

// ------------------------------------------------------------------ history
export interface History<T> {
  past: T[];
  present: T;
  future: T[];
  limit: number;
}
export function createHistory<T>(present: T, options?: { limit?: number }): History<T>;
export function record<T>(history: History<T>, nextPresent: T): History<T>;
export function undo<T>(history: History<T>): History<T>;
export function redo<T>(history: History<T>): History<T>;
export function canUndo(history: History<unknown>): boolean;
export function canRedo(history: History<unknown>): boolean;

// ------------------------------------------------------------------ snapshot and diff
/** One leaf difference between two states. Arrays are compared whole. */
export interface StateChange {
  path: Array<string | number>;
  op: "add" | "remove" | "replace";
  before?: unknown;
  after?: unknown;
}
export interface IdChanges {
  added: string[];
  removed: string[];
  /** Id to the names of its top-level fields that differ. */
  changed: Record<string, string[]>;
}
export interface ValueChange<T> {
  before: T;
  after: T;
}
export interface StateDiff {
  /** Nothing differs. */
  empty: boolean;
  changes: StateChange[];
  windows: IdChanges;
  workspaces: IdChanges;
  outputs: IdChanges;
  /** The focused window id, or `null` when unchanged. */
  focus: ValueChange<string | null> | null;
  activeWorkspace: ValueChange<string> | null;
  focusedOutput: ValueChange<string> | null;
  /** Names of the top-level `config` keys that differ. */
  config: string[];
  /** Namespaces of the extension-data slot: added, removed, and changed (present in both, value differs). */
  extensions: { added: string[]; removed: string[]; changed: string[] };
}
/** A detached, plain-data copy of a state (a function layout spec does not survive). */
export function snapshot(state: State): State;
/** What changed between two states (or snapshots), as data. */
export function diffStates(before: State, after: State): StateDiff;

// ------------------------------------------------------------------ command palette (pure)
export type PaletteFieldKind = "window" | "workspace" | "output" | "new" | "text" | "number" | "boolean" | "choice" | "json" | "layout";
export interface PaletteField {
  name: string;
  kind: PaletteFieldKind;
  label: string;
  /** Optional fields are asked only when `ask` is set. */
  optional?: boolean;
  ask?: boolean;
  /** For `choice`. */
  choices?: readonly (string | number | boolean)[];
  /** For `window`: which windows are offered. */
  where?: "floating" | "tiled" | "shown" | "restorable" | "poppedOut" | "scratchpad" | "notScratchpad";
  /** For `new`: the id prefix. */
  prefix?: string;
  default?: unknown;
  /** For `json`: merge the parsed object into the command itself (`config/set`). */
  spread?: boolean;
}
export type PaletteRequirement = "window" | "windows2" | "focus" | "urgent" | "floating" | "tiled" | "restorable" | "poppedOut" | "scratchpad" | "workspace" | "workspaces2" | "outputs2";
export interface PaletteCatalogEntry {
  title: string;
  group: string;
  fields: readonly PaletteField[];
  requires?: readonly PaletteRequirement[];
  keywords?: string;
}
export interface PaletteEntry extends PaletteCatalogEntry {
  type: string;
  keywords: string;
  order: number;
  score: number;
  /** `[start, end)` index pairs into `title`, for highlighting. */
  ranges: Array<[number, number]>;
}
export interface PaletteChoice {
  value: string | number | boolean;
  label: string;
  detail: string;
}
/** One entry for each built-in command (a test keeps it equal to `COMMANDS`). */
export const COMMAND_CATALOG: Readonly<Record<CommandType, PaletteCatalogEntry>>;
export const REQUIREMENTS: Readonly<Record<PaletteRequirement, (state: State) => boolean>>;
/** The commands that make sense for a state, filtered and ranked by `query`. */
export function paletteEntries(state: State, options?: { query?: string; exclude?: string[]; catalog?: Record<string, PaletteCatalogEntry> }): PaletteEntry[];
export function isAvailable(state: State, type: string): boolean;
/** Subsequence match: `{ score, ranges }` or `null`. */
export function fuzzyMatch(query: string, text: string): { score: number; ranges: Array<[number, number]> } | null;
export function fieldChoices(state: State, field: PaletteField, options?: { layouts?: string[] }): PaletteChoice[] | null;
export function defaultValue(state: State, field: PaletteField): unknown;
export function isTextField(field: PaletteField): boolean;
export function parseField(field: PaletteField, input: unknown): { ok: true; value: unknown; skip?: undefined } | { ok: true; skip: true; value?: undefined } | { ok: false; error: string };
/** The command object for a catalog entry and the values collected for its fields. */
export function buildCommand(type: string, values?: Record<string, unknown>): { type: string; [field: string]: unknown };

// ------------------------------------------------------------------ the manager
/** Anything with `commit` can render; `measure` reports realized geometry. */
export interface Renderer {
  commit(renderTree: RenderNode, options?: { immediate?: boolean }): void;
  measure?(): Record<string, Rect>;
}
export type Scheduler = (task: () => void) => void;
/** A transaction or batch as the subscriber's `command`: one notification for the whole step. */
export interface TransactionCommand<C extends { type: string } = Command> {
  type: "transaction";
  name?: string;
  commands: C[];
}
export type Listener<C extends { type: string } = Command> = (state: State, events: Event[], command: C | TransactionCommand<C> | null) => void;

/** The object form of the manager's `history` option. */
export interface HistoryOptions<C extends { type: string } = never> {
  /** Undo steps kept (default 100). */
  limit?: number;
  /**
   * Command types that are applied and logged but never become an undo step, and never clear redo
   * (focus and stacking, say). A command's own `history` flag overrides this list.
   */
  ignore?: ReadonlyArray<CommandType | C["type"] | `${string}*` | ((command: Command | C) => boolean)>;
}

/** Selects history steps by the commands they hold (a gesture holds its coalesced commands). */
export type StepFilter<C extends { type: string } = never> = (commands: ReadonlyArray<Command | C>) => boolean;
export interface TravelOptions<C extends { type: string } = never> {
  /** Go through the nearest step whose commands satisfy this, taking the steps after it along. */
  where?: StepFilter<C>;
}

/** What a delivery says besides the value: the notification that caused it. `initial` is true for the delivery `{ initial: true }` makes at once. */
export interface ObserveInfo<C extends { type: string } = Command> {
  state: State;
  events: Event[];
  command: C | TransactionCommand<C> | null;
  initial: boolean;
}
/** A live observation: a `Disposer` (`dispose()`, `using`) with control over a coalesced delivery. */
export interface Observation extends Disposer {
  /** Deliver a pending coalesced notification now (only with `schedule`). */
  flush(): void;
  /** Drop a pending coalesced notification; the observation stays open. */
  cancel(): void;
  readonly pending: boolean;
}
export interface ObserveOptions {
  /** Deliver the current value at once, before `observe` returns (default: only later changes). */
  initial?: boolean;
  /**
   * Coalesce: notify through this scheduler (a `createFrameScheduler()`, say). The listener then gets the last value,
   * once per task, with the events and last command since it last ran; nothing when the selection came back to what it
   * last delivered. Without it delivery is synchronous.
   */
  schedule?: Scheduler;
}
/** How a selection is compared: `"is"` (`Object.is`), `"shallow"` (own keys, `Object.is` each), `"deep"` (structural), or your own function. */
export type EqualityPolicy<T> = "is" | "shallow" | "deep" | ((a: T, b: T) => boolean);
export interface WatchOptions<T> extends ObserveOptions {
  /** Default: `"is"` for a selector, `"deep"` for a window record. */
  equals?: EqualityPolicy<T>;
  /** Where a throwing selector goes. Default: rethrown asynchronously. The observation stays open and the value counts as unchanged. */
  onError?: (error: unknown) => void;
}
/**
 * What `observeWindow` delivers. `kind` is `"initial"` (the first delivery), `"added"` (the id now has a window),
 * `"removed"` (it no longer does) or `"changed"`. A target that never changed delivers nothing, and one that is missing
 * is `exists: false`: the two are never confused. Identity is the id, so a close followed by a re-create is `removed` then `added`.
 */
export interface WindowChange {
  id: string;
  exists: boolean;
  window: WindowRecord | undefined;
  previous: WindowRecord | undefined;
  kind: "initial" | "added" | "removed" | "changed";
  /** `true` on a `"changed"` delivery when the id was closed and created again in the same step: a different window with the same id. */
  reused?: true;
}
declare const ruleHandleBrand: unique symbol;
/**
 * A stable, manager-owned handle to a rule id (`wm.rule("rule-1")`, or the `handle` `addRule` returns). The same
 * object every time; an identity, not a record: it survives edits, undo/redo and `load`, goes stale when the rule is
 * removed (operations are then rejected `unknown-rule`) and names the rule again if one is added with that id.
 */
export interface RuleHandle {
  readonly [ruleHandleBrand]: true;
  readonly id: string;
  readonly exists: boolean;
  /** The rule's current definition, or `undefined` while there is none. */
  readonly rule: RuleView | undefined;
  enable(): UpdateResult;
  disable(): UpdateResult;
  toggle(): UpdateResult;
  remove(): UpdateResult;
  replace(rule: Rule): UpdateResult;
  move(index: number): UpdateResult;
  toJSON(): string;
  toString(): string;
}
/** What the manager's rule methods accept: a rule id or a handle from the same manager. */
export type RuleTarget = string | RuleHandle;
/** `addRule`'s result: on success it also carries the new rule's `id` and `handle`. */
export type AddRuleResult = (Succeeded & { id: string; handle: RuleHandle }) | Rejected;
/** What `clone` lets you replace: the state, the live pieces (given afresh, never copied) and the plain settings. */
export interface CloneOverrides {
  state?: State;
  renderer?: Renderer;
  renderers?: Record<string, Renderer>;
  schedule?: Scheduler;
  history?: boolean | number | { limit?: number; ignore?: ReadonlyArray<string | ((command: any) => boolean)> };
  layouts?: LayoutRegistry;
  modifiers?: ModifierRegistry;
  drops?: DropRegistry;
  catalog?: Record<string, { title: string }>;
}
/** The `reset` modes: keep the undo history (the reset is one step) or clear it. */
export interface ResetOptions {
  history?: "keep" | "clear";
}

export interface WindowManagerOptions<C extends { type: string } = never> {
  /** The initial state (default `createState()`). */
  state?: State;
  /** Extra or overriding layout interpreters, used by `derive` and by the `unknown-layout` check. */
  layouts?: LayoutRegistry;
  modifiers?: ModifierRegistry;
  /**
   * Extra or overriding command handlers, keyed by command type: the way to add commands of your own. With
   * `createWindowManager<C>` each custom type in `C` needs a handler whose `command` is narrowed to its payload.
   */
  extensions?: HandlerMap<C>;
  /**
   * Ordered geometry policies every floating `window/move`, `window/resize` and `window/detach` passes through
   * (preferences and requirements; see `createGeometryPipeline`). They wrap `extensions` rather than replace them.
   */
  policies?: ReadonlyArray<GeometryPolicy>;
  /**
   * Registrations for the extension-data slot, by namespace. What is set under a registered namespace is validated and
   * stamped with its `version`; data in a state that is given, loaded, restored, replayed or cloned is migrated to that
   * version and validated, and a bad or newer payload refuses the whole state (`invalid-extension-data`,
   * `future-extension-version`, `invalid-state` for a malformed slot, `limit-exceeded`; a state handed to the constructor is
   * migrated like `load` and throws `WindowAlgebraError` when refused). Other namespaces are kept untouched.
   */
  extensionData?: ExtensionDataRegistrations;
  /**
   * How many hops of policy `companions` are followed: 1 (the default) is the edited window's own companions, 2 also
   * their companions (a chain a to b to c), up to `MAX_COMPANION_DEPTH`. Throws `TypeError` outside 1 to 16.
   */
  companionDepth?: number;
  /**
   * Installs the inspect/explain module (`import * as explain from "@johnhenry/window-algebra/explain"`), which turns on
   * `wm.inspect`, `wm.explain` and `wm.explainCommand`. The manager does not import it itself, so a bundle that never
   * asks "why?" does not carry it. Without it those methods throw `TypeError`. Throws `TypeError` for a value that is not the module.
   */
  explain?: ExplainModule;
  drops?: DropRegistry;
  /** Renders the focused output. */
  renderer?: Renderer;
  /** One renderer per output id. */
  renderers?: Record<string, Renderer>;
  /** Commit scheduler (default: immediate). */
  schedule?: Scheduler;
  /** Enable undo/redo (a number is the limit; `true` is 100; an object also takes `ignore`). */
  history?: boolean | number | HistoryOptions<C>;
  /** Interpret every effect but `render`. */
  onEffect?: (effect: Effect, wm: WindowManager<C>) => void;
  /** Called once per `command/rejected` event a dispatch produces, after subscribers are notified. */
  onRejected?: (rejection: Extract<Event, { type: "command/rejected" }>, command: Command | C, wm: WindowManager<C>) => void;
  /** Titles for custom command types, used by `undoLabel` and `redoLabel` (built-ins use the palette catalog). */
  catalog?: Record<string, { title: string }>;
}

declare const windowRefBrand: unique symbol;
/**
 * A stable, manager-owned reference to a window id (`wm.ref("a")`). It is an identity, not a record and not a
 * rectangle: `window` is looked up live, so it never retains an old immutable state record, and it keeps
 * naming the id across closes, re-creation, undo/redo and `load`. Serializes as the plain id.
 */
export interface WindowRef {
  readonly [windowRefBrand]: true;
  readonly id: string;
  /** Does a window with this id exist in the manager's current state? */
  readonly exists: boolean;
  /** The current record for the id, or `undefined` while there is none. */
  readonly window: WindowRecord | undefined;
  toJSON(): string;
  toString(): string;
}
/** What the manager's window methods accept: a plain id or a reference from the same manager. */
export type WindowTarget = string | WindowRef;

/** A requested position: each axis a pixel offset from the inline-start/top edge, or `"center"`. Omitted keys are preserved. */
export type MovePatch = Partial<Point<number | "center">>;
/** A requested size (native size limits apply). Omitted keys are preserved. */
export type ResizePatch = Partial<Size>;
/** A mixed position and size change, applied as one command: any `Partial<Rect>` is a valid patch (and `x`/`y` may also be `"center"`), as in constrain#14. */
export type EditPatch = Partial<Point<number | "center"> & Size>;

export interface StagedOptions extends ResultOptions {
  /** Stage on this state instead of the manager's (`simulate` only). */
  state?: State;
}
export interface TransactionOptions extends ResultOptions {
  /** The undo and redo label of the step (1 to 128 characters). */
  name?: string;
}
// ------------------------------------------------------------------ geometry policies and gesture intent

export type PolicyKind = "preference" | "requirement";
/** The numeric fields of a floating window's proposed geometry. Fields that are not numbers (`"center"`) are absent. */
export type ProposedRect = Partial<Rect>;
/** What a policy is told about the proposal. */
export interface PolicyContext {
  /** A read-only view of the caller's state: writing to it throws (the policy faults). */
  state: Readonly<State>;
  /** The window being edited (or, for a companion, the companion). */
  id: string;
  window: Readonly<WindowRecord>;
  kind: "move" | "resize" | "snap" | "detach";
  /** The command's intent, or a programmatic `commit` when it carried none. */
  intent: Readonly<GestureIntent> | { readonly kind: "move" | "resize"; readonly phase: "commit"; readonly source: "programmatic"; readonly implicit: true };
  /** A frozen copy of the command: the logged one can never be changed from a policy. */
  command: Readonly<Command>;
  /** The window the command edits, also when this hook is about one of its companions (`id`). */
  root: string;
  /**
   * The whole edit as it stands where this hook runs: a read-only map of window id to proposed rect, the edited window and
   * every companion already decided (each already limited by its own size limits), with `id` at the rect this hook is looking at.
   */
  proposal: Readonly<Record<string, Readonly<ProposedRect>>>;
  /** The numeric placement before the command. */
  current: Readonly<ProposedRect>;
  /** The proposal before any policy. */
  requested: Readonly<ProposedRect>;
  /** For a companion edit `kind` is the companion's own: `resize` when its size changes, else `move`. Set when the policy is validating a companion edit or asked for that companion's own `companions`: `of` is the window it hangs off, `depth` the hops from the edited window (1 for a direct companion) and `path` the ids from the edited window to this one. */
  companion?: { of: string; depth: number; path: readonly string[] };
  /** Set when a requirement is re-checked on what the command handler stored (after size limits). */
  stored?: true;
}
/** How one window of a joint proposal got where it is. */
export interface SettledWindow {
  /** What was asked of it: the edited window's request, or the rect a policy's `companions` asked for (a window changed by anything else: its final rect). */
  readonly requested: Readonly<ProposedRect>;
  /** What is stored. */
  readonly final: Readonly<ProposedRect>;
  /** The policies (and `"size-limits"`) that made `final` differ from `requested`. */
  readonly changedBy: readonly string[];
  /** For a companion: the policies whose `companions` asked for it. */
  readonly askedBy?: readonly string[];
}
/**
 * What `checkAll` is told (and `applies`, for a command that is not move/resize/detach): the joint result of one accepted command.
 * `state` is the state BEFORE the command (a window the command did not change is read from it); `proposal` holds the
 * floating windows the command changed (for move/resize/detach also the edited window and its companions), as stored.
 */
export interface JointContext {
  state: Readonly<State>;
  /** A frozen copy of the command, the same object in every hook of this command (a stable `WeakMap` key). */
  command: Readonly<Command>;
  /** The window the command names (`id`), when it exists; `undefined` for a command that names none. */
  root?: string;
  id?: string;
  /** The root's record before the command; for a command that created the window, the window as created. */
  window?: Readonly<WindowRecord>;
  /** `"move" | "resize" | "snap" | "detach"` for the geometry commands; `"other"` for any other command. */
  kind: PolicyContext["kind"] | "other";
  intent?: PolicyContext["intent"];
  current?: Readonly<ProposedRect>;
  requested?: Readonly<ProposedRect>;
  /** Final windows of this command, by id. */
  proposal: Readonly<Record<string, Readonly<ProposedRect>>>;
  /** How each window in `proposal` got there. */
  settled: Readonly<Record<string, SettledWindow>>;
  /** The ids of the floating windows whose rect (x, y, width, height) the command changed. */
  changed: readonly string[];
  stored: true;
}
export type CheckVerdict = boolean | { ok: boolean; reason?: string; detail?: Record<string, unknown> };
export interface PreferencePolicy {
  name: string;
  kind?: "preference";
  /** Default 1; a heavier preference wins a field, a tie goes to the policy listed first. */
  weight?: number;
  /** Where the window would like to be: the fields it wants changed, or nothing. */
  prefer(rect: Readonly<ProposedRect>, ctx: PolicyContext): ProposedRect | null | undefined | void;
  companions?(rect: Readonly<ProposedRect>, ctx: PolicyContext): Record<string, ProposedRect> | null | undefined | void;
  applies?(ctx: PolicyContext): boolean;
}
export interface RequirementPolicy {
  name: string;
  kind: "requirement";
  /** Repair a proposal to the nearest rect that satisfies the requirement. */
  constrain?(rect: Readonly<ProposedRect>, ctx: PolicyContext): ProposedRect | null | undefined | void;
  /** Must hold for the final geometry; defaults to "`constrain` leaves it alone". */
  check?(rect: Readonly<ProposedRect>, ctx: PolicyContext): CheckVerdict;
  /**
   * Runs once per accepted command that changed the rect of any floating window (`window/move`, `resize`, `detach`, a
   * cancel or restore, `set-constraints`, `create`, rule-applied changes ...; not a minimize, `move-to-workspace` or other
   * change that moves no rect), last,
   * over the joint result as it will be stored. Failing it rejects the whole command: `policy-violation`, `detail.reason`
   * from the verdict. See `JointContext`.
   */
  checkAll?(ctx: JointContext): CheckVerdict;
  companions?(rect: Readonly<ProposedRect>, ctx: PolicyContext): Record<string, ProposedRect> | null | undefined | void;
  applies?(ctx: PolicyContext | JointContext): boolean;
}
export type GeometryPolicy = PreferencePolicy | RequirementPolicy;
export interface PolicyDescription {
  name: string;
  kind: PolicyKind;
  order: number;
  weight?: number;
  hooks: string[];
}
export interface GeometryPipeline {
  readonly policies: ReadonlyArray<Readonly<GeometryPolicy> & { order: number }>;
  /** Handlers for `window/move`, `window/resize` and `window/detach`: pass them as `extensions` to `update`, `batch`, `replay`. */
  readonly extensions: LooseHandlers;
  describe(): PolicyDescription[];
}
/** Build the pipeline. `options.extensions` are the handlers it wraps (a host's own geometry handlers). Throws `TypeError` for a malformed policy. */
export function createGeometryPipeline(policies: ReadonlyArray<GeometryPolicy>, options?: { extensions?: Extensions; companionDepth?: number }): GeometryPipeline;
/** The most hops `companionDepth` allows. */
export const MAX_COMPANION_DEPTH: 16;
export function describePolicies(policies: ReadonlyArray<GeometryPolicy>): PolicyDescription[];
export const POLICY_KINDS: readonly ["preference", "requirement"];
export const PIPELINE_COMMANDS: readonly ["window/move", "window/resize", "window/detach"];
export const GESTURE_PHASES: readonly GesturePhase[];
export const GESTURE_KINDS: readonly GestureKind[];
export const GESTURE_SOURCES: readonly GestureSource[];
export const RESIZE_EDGES: readonly GestureEdge[];
export function validIntent(intent: unknown): intent is GestureIntent;
export function createGestureIntent(options: { id?: string; kind: GestureKind; phase?: GesturePhase; edge?: GestureEdge; origin?: Partial<Placement>; source?: GestureSource; direction?: "ltr" | "rtl" }): GestureIntent;
export function logicalSides(edge: GestureEdge | undefined, direction?: "ltr" | "rtl"): { inline?: "start" | "end"; block?: "start" | "end" } | undefined;


// ------------------------------------------------------------------ edit sessions (wm.beginEdit)

export type EditKind = "move" | "resize";
export type EditAxis = "x" | "y";
/** The per-update modifiers of an edit session (also accepted as session options, where they are the defaults). */
export interface EditModifiers {
  /** Lock the edit to one axis: a move keeps the other coordinate, a resize changes only that dimension. Outranks `aspect`. `null` or `undefined`: no lock. */
  axis?: EditAxis | null;
  /** Resize only: keep a width / height ratio (`true`: the starting one; a number: that one). Window size limits still win. */
  aspect?: boolean | number | null;
  /** Resize only: resize around the center (a delta counts twice and the opposite edge mirrors the grabbed one). */
  center?: boolean;
  /** Skip the geometry policies' preferences (snapping, magnets): `true` for all, or names. Requirements are never skipped. */
  bypass?: boolean | string[];
}
export interface EditOptions extends EditModifiers {
  /** Default `"move"`. */
  kind?: EditKind;
  /** Resize only (default `"se"`): the grabbed edge or corner, physical (on screen). */
  edge?: ResizeEdge;
  /** The undo and redo label of the session's history step (1 to 128 characters). Default: the command's own title. */
  label?: string;
  /** Where the edit comes from, as the gesture intent's `source` (default `"programmatic"`). */
  source?: GestureSource;
  /** Edge data for the built-in magnet preference, as on a pointer gesture. */
  magnet?: { distance: number; targets: Rect[] };
}
/**
 * One update: the pointer displacement since the session began (`dx`, `dy`, physical: positive is right and down on
 * screen; a missing component keeps its previous value), or absolute fields (`x`, `y` and, for a resize, `width`,
 * `height`), which merge into the session's running request. Not both in one call.
 */
export type EditInput = { dx?: number; dy?: number } | Partial<Point<number | "center"> & Size>;
export type EditSessionStatus = "open" | "committed" | "cancelled" | "superseded" | "target-removed" | "disposed";
export interface EditSummary {
  /** The session's gesture id. */
  id: string;
  target: string;
  kind: EditKind;
  label?: string;
  from: Partial<Placement>;
  to: Partial<Placement>;
  /** Updates that changed something. */
  updates: number;
  /** Whether any step was adjusted (a policy or size limit changed a request). */
  adjusted: boolean;
}
/**
 * What `update`, `commit` and `cancel` return: the usual result, plus the geometry the update proposed, for a commit the
 * summary, and for a cancel `unrestored`: the windows a policy moved along that something else moved afterwards, which a cancel leaves where they are.
 */
export type EditResult = (Succeeded & { proposal?: ProposedRect; summary?: EditSummary; unrestored?: string[] }) | (Rejected & { proposal?: ProposedRect; cancelled?: true; restored?: boolean });
/**
 * A programmatic interactive edit (`wm.beginEdit`): repeated `update`s, then `commit` (one labeled history step) or
 * `cancel` (everything goes back, no history step). Disposal cancels unfinished work; use `using`. Closed sessions answer
 * every call with an `edit-closed` rejection.
 */
export interface EditSession extends Disposable {
  readonly ok: true;
  /** The gesture token every command of the session carries. */
  readonly id: string;
  readonly target: string;
  readonly kind: EditKind;
  readonly edge: ResizeEdge | undefined;
  readonly source: GestureSource;
  readonly label: string | undefined;
  /** The placement the session began from. */
  readonly origin: Readonly<Partial<Placement>>;
  readonly status: EditSessionStatus;
  readonly open: boolean;
  /** No longer takes edits (committed, cancelled, superseded, removed or disposed). */
  readonly closed: boolean;
  /** Updates that changed something. */
  readonly updates: number;
  /** Propose a geometry. A refused update leaves the session open. Throws `TypeError` for malformed input or modifiers. */
  update(input: EditInput, modifiers?: EditModifiers): EditResult;
  /** End and keep. With `input`, that is the final proposal (one command); a refused commit puts everything back (`cancelled: true`). */
  commit(input?: EditInput, modifiers?: EditModifiers): EditResult;
  /** End and undo: the window and every window a policy moved with it go back; unrelated changes stay (a companion someone else moved meanwhile stays too, named in `unrestored`). No history step is left. */
  cancel(): EditResult;
  dispose(): void;
}
/** `beginEdit`'s refusal: a closed session that carries the rejection (`unknown-window`, `not-floating`, `edit-in-progress`, `foreign-reference`, `disposed`) and answers every call with it. */
export interface RejectedEditSession extends Rejected, Disposable {
  readonly status: "rejected";
  readonly open: false;
  readonly closed: true;
  update(input?: EditInput, modifiers?: EditModifiers): Rejected;
  commit(input?: EditInput, modifiers?: EditModifiers): Rejected;
  cancel(): Rejected;
  dispose(): void;
}
export const EDIT_KINDS: readonly EditKind[];
export const EDIT_MODIFIERS: readonly (keyof EditModifiers)[];
/** The geometry an edit proposes (pure): see `src/interaction/edit.mjs` for the precedence. `{ ok: false, reason }` when the placement has no number a delta needs. */
export function proposeEdit(options: {
  kind: EditKind;
  edge?: ResizeEdge;
  direction?: "ltr" | "rtl";
  origin: Partial<Placement>;
  raw: { delta: { dx: number; dy: number } } | { fields: Partial<Point<number | "center"> & Size> };
  constraints?: Constraints;
  modifiers?: EditModifiers;
}): { ok: true; patch: Partial<Placement> } | { ok: false; reason: string; detail?: { field?: string; reason?: string } };

// ------------------------------------------------------------------ inspect and explain (types only; the functions are in the `./explain` entry)

export type PositionedBy = "stage" | "layout" | "css" | "placement";
export function positionedBy(state: State, win: WindowRecord): PositionedBy;

/** A callback result that is not a promise: an async callback is a type error (and a run-time `TypeError`). */
export type SyncResult<R> = R extends PromiseLike<unknown> ? never : R;
/** What a staged manager does not offer: history, subscriptions, rendering and nested runs. */
export type StagedUnavailable =
  | "subscribe" | "observe" | "observeWindow" | "observeSelector" | "subscribeWindow" | "subscribeSelector"
  | "dispose" | "closed" | "own" | "rule" | "snapshot" | "restoreState" | "reset" | "clone" | "undo" | "redo" | "canUndo" | "canRedo" | "canUndoWhere" | "canRedoWhere" | "undoLabel" | "redoLabel" | "load" | "serialize"
  | "transaction" | "batch" | "simulate" | "dispatch" | "render" | "setRenderer" | "measure" | "measureOutput" | "rect" | "present"
  | "beginEdit" | "inspect" | "explain" | "explainCommand" | "inspectExtensions" | "extensionNamespaces"
  | "log" | "origin" | "drops" | "extensions" | "policies";
/**
 * The manager a `simulate(fn)`/`transaction(fn)` callback receives: the same command methods, applied to a staged state.
 * A rejected step is returned (it fails the run; the callback may carry on). It stops working when the callback returns.
 */
export interface StagedManager<C extends { type: string } = never> extends Omit<WindowManager<C>, StagedUnavailable> {
  dispatch(command: Command | C): UpdateResult;
  /** A dry run of one command against the staged state (or `state`). */
  simulate(command: Command | C, state?: State, options?: ResultOptions): UpdateResult;
}

/** The imperative facade: `wm.focus("editor")` ergonomics over the pure core. */
export interface WindowManager<C extends { type: string } = never> {
  getState(): State;
  readonly state: State;
  /** Run a command: history, log, render and notification included. */
  dispatch(command: Command | C, options?: ResultOptions): UpdateResult;
  /** A dry run: what `dispatch` would return, without doing it (an alternate `state` may be given). */
  simulate(command: Command | C, state?: State, options?: ResultOptions): UpdateResult;
  /**
   * A dry run of several steps: `fn` receives a staged manager, nothing is committed (no notification, render, effect,
   * history or state change). The same callback may run as `transaction`. Synchronous only; throws are rethrown.
   */
  simulate<R>(fn: (staged: StagedManager<C>) => SyncResult<R>, options?: StagedOptions): BatchResult<Command | C>;
  /**
   * Run `fn` on a staged manager and keep the result atomically: one undo step (named `options.name`), one render, one
   * notification. If any step is rejected nothing is kept (state, history and log are untouched) and `failed` names the first
   * rejected command. Synchronous only: async callbacks, nesting, and use of the staged manager after it returns throw `TypeError`.
   */
  transaction<R>(fn: (staged: StagedManager<C>) => SyncResult<R>, options?: TransactionOptions): BatchResult<Command | C>;
  /** `transaction` for a list of commands; stops at the first rejection. */
  batch(commands: ReadonlyArray<Command | C>, options?: TransactionOptions): BatchResult<Command | C>;
  /** The name of the step `undo()` would take back: a transaction's `name`, else the command catalog title; `null` when there is none. */
  readonly undoLabel: string | null;
  /** The name of the step `redo()` would bring back, or `null`. */
  readonly redoLabel: string | null;
  readonly drops: DropRegistry;
  readonly extensions: Extensions | undefined;
  /** The geometry policies in effect, as data (empty without the `policies` option). */
  readonly policies: PolicyDescription[];
  /**
   * Start a programmatic interactive edit of a floating window: `update` repeatedly, then `commit` or `cancel` (see
   * `EditSession`). One session at a time per manager. A refusal (`unknown-window`, `not-floating`, `edit-in-progress`,
   * `foreign-reference`, `disposed`) is a closed session with `ok: false` and the rejection. Throws `TypeError` for malformed options.
   */
  beginEdit(target: WindowTarget, options?: EditOptions): EditSession | RejectedEditSession;
  /** Everything known about one window: requested, accepted and measured geometry, size limits, visibility, focus, blocking, rules, policies. Needs `createWindowManager({ explain })`. */
  inspect(target: WindowTarget, options?: { output?: string; stage?: Size }): WindowInspection | UnknownWindow;
  /** Why a window is where it is, shown, focusable and positioned as it is, as coded reasons; `topic` asks for one. */
  explain(target: WindowTarget, options?: { output?: string; stage?: Size }): WindowExplanation | UnknownWindow;
  explain<T extends ExplainTopic>(target: WindowTarget, options: { topic: T; output?: string; stage?: Size }): TopicExplanation<T> | UnknownWindow;
  /** A dry run of a command and why it is (not) available, before dispatching it. */
  explainCommand(command: Command | C): CommandExplanation;
  /** `listener(state, events, command)` after every dispatch, undo, redo and load. Returns an idempotent unsubscribe function. */
  subscribe(listener: Listener<Command | C>): () => void;
  /** `listener({ intent, command, result })` after every dispatched command that carries a gesture `intent`, changed, unchanged or rejected (a `commit` that changes nothing sends no `subscribe` notification). Returns an idempotent unsubscribe function. */
  subscribeGestures(listener: (gesture: { intent: Readonly<GestureIntent>; command: Readonly<Command | C>; result: UpdateResult }) => void): () => void;
  /** `subscribe` as a disposable (`dispose()`, `using`). The listener keeps the full-state signature. */
  observe(listener: Listener<Command | C>, options?: ObserveOptions): Observation;
  /** One window, by id or reference: delivers when its record changes (and not for anything else, focus included). */
  observeWindow(target: WindowTarget, listener: (change: WindowChange, info: ObserveInfo<Command | C>) => void, options?: WatchOptions<WindowRecord | undefined>): Observation;
  subscribeWindow(target: WindowTarget, listener: (change: WindowChange, info: ObserveInfo<Command | C>) => void, options?: WatchOptions<WindowRecord | undefined>): () => void;
  /** A typed selection of state: `listener(value, previous, info)` when `selector(state)` changes by `equals`. `previous` is `undefined` for the `initial` delivery. */
  observeSelector<T>(selector: (state: State) => T, listener: (value: T, previous: T | undefined, info: ObserveInfo<Command | C>) => void, options?: WatchOptions<T>): Observation;
  subscribeSelector<T>(selector: (state: State) => T, listener: (value: T, previous: T | undefined, info: ObserveInfo<Command | C>) => void, options?: WatchOptions<T>): () => void;
  /** Stop for good (idempotent): cancels pending commits, closes every observation, releases what `own` took (last in, first out). Commands are rejected `disposed` afterwards; reads and `simulate` still work. */
  dispose(): void;
  [Symbol.dispose](): void;
  readonly closed: boolean;
  /** Hand a resource over to be released by `dispose()`: a function, or an object with `dispose()`, `detach()` or `destroy()`. Returns it. */
  own<T extends (() => void) | { dispose?(): void; detach?(): void; destroy?(): void } | Disposable>(resource: T): T;
  /** Derived tree and compiled render tree for a state (default: the current one) and output. */
  present(state?: State, options?: { output?: string }): { tree: LayoutNode; render: RenderNode };
  render(command?: Command | C): void;
  setRenderer(outputId: string, renderer?: Renderer): void;
  measureOutput(outputId: string): Record<string, Rect>;
  /** Commands applied since `origin`, undone ones excluded. */
  readonly log: ReadonlyArray<Command | C>;
  /** The state `log` replays from. */
  readonly origin: State;
  measure(): Record<string, Rect>;

  create(options: Omit<import("./types/commands.mjs").WindowCreate, "type">): UpdateResult;

  /** The identity reference for a window id: the same object every time. Throws `TypeError` for an empty id or another manager's reference. */
  ref(target: WindowTarget): WindowRef;
  /** References to every window in the current state, in state order. */
  readonly refs: readonly WindowRef[];
  /** A window's requested placement (`x`/`y` may be `"center"` or a CSS length), or `undefined`. */
  placement(target: WindowTarget): Placement | undefined;
  /** A window's numeric rectangle in stage space: the renderer's measurement, else its placement, else why there is none. */
  rect(target: WindowTarget, options?: { stage?: Size; output?: string }): ResolvedRect;

  close(id: WindowTarget, rest?: Partial<Command>): UpdateResult;
  focus(id: WindowTarget, rest?: Partial<Command>): UpdateResult;
  blur(): UpdateResult;
  focusNext(): UpdateResult;
  focusPrevious(): UpdateResult;
  focusUrgent(): UpdateResult;
  raise(id: WindowTarget, rest?: Partial<Command>): UpdateResult;
  lower(id: WindowTarget, rest?: Partial<Command>): UpdateResult;
  /** Omitted fields keep their value; an empty patch is a no-op (no command). `meta` carries `gesture`, `immediate`, `history`. */
  move(id: WindowTarget, patch: MovePatch, meta?: Pick<CommandMeta, "gesture" | "immediate" | "history">): UpdateResult;
  resize(id: WindowTarget, patch: ResizePatch, meta?: Pick<CommandMeta, "gesture" | "immediate" | "history">): UpdateResult;
  /** One atomic command for a mixed change (`window/move` for position only, otherwise `window/resize`). */
  edit(id: WindowTarget, patch: EditPatch, meta?: Pick<CommandMeta, "gesture" | "immediate" | "history">): UpdateResult;
  setMode(id: WindowTarget, mode: Mode): UpdateResult;
  toggleFloating(id: WindowTarget, rest?: Partial<Command>): UpdateResult;
  minimize(id: WindowTarget, rest?: Partial<Command>): UpdateResult;
  maximize(id: WindowTarget, rest?: Partial<Command>): UpdateResult;
  fullscreen(id: WindowTarget, rest?: Partial<Command>): UpdateResult;
  restore(id: WindowTarget, rest?: Partial<Command>): UpdateResult;
  toggleMaximize(id: WindowTarget, rest?: Partial<Command>): UpdateResult;
  toggleFullscreen(id: WindowTarget, rest?: Partial<Command>): UpdateResult;
  /** State only; use `attachPopouts` for the real popup. */
  popOut(id: WindowTarget, rest?: Partial<Command>): UpdateResult;
  popIn(id: WindowTarget, rest?: Partial<Command>): UpdateResult;
  promote(id: WindowTarget, rest?: Partial<Command>): UpdateResult;
  swap(id: WindowTarget, target: WindowTarget): UpdateResult;
  drop(id: WindowTarget, target: WindowTarget, zone: DropZone, rest?: { geometry?: Record<string, Size>; gesture?: string }): UpdateResult;
  swapNext(id?: WindowTarget): UpdateResult;
  swapPrevious(id?: WindowTarget): UpdateResult;
  moveBefore(id?: WindowTarget, target?: WindowTarget): UpdateResult;
  moveAfter(id?: WindowTarget, target?: WindowTarget): UpdateResult;
  setDraggable(id: WindowTarget, draggable?: boolean): UpdateResult;
  /** Hand a continuous-rule field (`"draggable"` or `"constraints"`) a user's edit has been holding back to the rules. */
  clearOverride(id: WindowTarget, field: "draggable" | "constraints"): UpdateResult;
  setUrgent(id: WindowTarget, urgent?: boolean): UpdateResult;
  moveToWorkspace(id: WindowTarget, workspace: string): UpdateResult;
  toScratchpad(id: WindowTarget, rest?: Partial<Command>): UpdateResult;
  toggleScratchpad(id?: WindowTarget): UpdateResult;
  setSticky(id: WindowTarget, sticky?: boolean): UpdateResult;
  toggleSticky(id: WindowTarget, rest?: Partial<Command>): UpdateResult;
  createWorkspace(id: string, options?: { layout?: LayoutSpec; output?: string; activate?: boolean }): UpdateResult;
  activateWorkspace(id: string, rest?: Partial<Command>): UpdateResult;
  createOutput(id: string, options?: { workspaces?: Array<string | { id: string; layout?: LayoutSpec }>; focus?: boolean }): UpdateResult;
  removeOutput(id: string, options?: { fallback?: string }): UpdateResult;
  focusOutput(id: string, rest?: Partial<Command>): UpdateResult;
  moveWorkspaceToOutput(id: string, output: string, options?: { activate?: boolean }): UpdateResult;
  setLayout(layout: LayoutSpec, workspace?: string): UpdateResult;
  setRatio(ratio: number, options?: { workspace?: string; id?: string }): UpdateResult;
  resizeSplit(path: string, change?: { delta?: number } | { weights?: number[] }, options?: { workspace?: string; index?: number }): UpdateResult;
  toggleLayout(a?: LayoutSpec, b?: LayoutSpec, workspace?: string): UpdateResult;
  setRules(rules: Rule[]): UpdateResult;
  /** Replace a window's `data` (`undefined` clears it); plain JSON, like extension data. */
  setData(id: WindowTarget, data: JSONValue | undefined, meta?: Pick<CommandMeta, "gesture" | "immediate" | "history">): UpdateResult;
  /** Store plain JSON under a namespace of the extension-data slot (validated against its registration, when there is one). One undo step; also on the staged manager of a transaction. */
  setExtensionData(namespace: string, value: JSONValue, meta?: Pick<CommandMeta, "gesture" | "immediate" | "history">): UpdateResult;
  /**
   * Record one undo step that changes nothing else (`history/checkpoint`), for a host that keeps its own undo action
   * for it. `label` shows in `undoLabel`/`redoLabel` (non-blank, at most 128 characters; without it "Checkpoint").
   */
  checkpoint(label?: string, meta?: Pick<CommandMeta, "gesture" | "immediate" | "history">): UpdateResult;
  /** Drop a namespace's data. */
  removeExtensionData(namespace: string, meta?: Pick<CommandMeta, "gesture" | "immediate" | "history">): UpdateResult;
  /** A namespace's value (`undefined` when there is none), or with no argument `{ [namespace]: value }`. A frozen deep copy, never the live state. */
  extensionData(namespace: string): Readonly<JSONValue> | undefined;
  extensionData(): Readonly<Record<string, Readonly<JSONValue>>>;
  /** The registered extension-data namespaces and their versions (`[]` without the `extensionData` option). */
  readonly extensionNamespaces: ReadonlyArray<{ readonly namespace: string; readonly version: number }>;
  /** The extension-data slot as facts (namespace, version, size, registered). Needs `createWindowManager({ explain })`. */
  inspectExtensions(): ExtensionInspection;
  /** Every rule as a view, in list order. */
  readonly rules: readonly RuleView[];
  /** The handle for a rule id (the same object every time). Throws `TypeError` for an empty id or another manager's handle. */
  rule(target: RuleTarget): RuleHandle;
  /** Add a rule (`index`: where it ends up). On success the result has the new `id` and `handle`. */
  addRule(rule: Rule, options?: { index?: number }): AddRuleResult;
  /** Replace a rule's definition, keeping its id and place (`enabled` stays unless the new rule says). */
  replaceRule(target: RuleTarget, rule: Rule): UpdateResult;
  removeRule(target: RuleTarget): UpdateResult;
  enableRule(target: RuleTarget): UpdateResult;
  disableRule(target: RuleTarget): UpdateResult;
  toggleRule(target: RuleTarget): UpdateResult;
  moveRule(target: RuleTarget, index: number): UpdateResult;
  /** Which rules touch a window: the ones that match, the ones in effect (in order) and the continuous policies in force. */
  rulesFor(target: WindowTarget): RulesFor;

  /** Step back through history (needs the `history` option); returns the new state. */
  undo(options?: TravelOptions<C>): State;
  redo(options?: TravelOptions<C>): State;
  /** Is there an undo (redo) step whose commands satisfy `where`? */
  canUndoWhere(where: StepFilter<C>): boolean;
  canRedoWhere(where: StepFilter<C>): boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;

  /** `JSON.stringify(getState())`. A function layout spec does not survive. */
  serialize(): string;
  /** Replace the state (a state object or JSON), migrated first. Returns the loaded state, or `null` after a `state/load-rejected` event. */
  load(state: State | string): State | null;
  /** The portable state as plain data (what `serialize()` holds, parsed). Never renderers, surfaces, subscriptions or input. */
  snapshot(): State;
  /** `load` with the standard result: `applied`, or a rejection (`invalid-json`, `invalid-state`, `future-version`, `no-migration-path`) that leaves the manager untouched. Starts a new `origin`. */
  restoreState(state: State | string): Succeeded | Rejected;
  /** Back to `origin` (one undo step, or with `{ history: "clear" }` the history and log are forgotten too). `unchanged` when already there. */
  reset(options?: ResetOptions): Succeeded | Rejected;
  /** A new, independent manager over the current state and the same configuration, with no renderer, scheduler, callbacks, subscriptions, log or history. `overrides` takes any option. */
  clone(overrides?: CloneOverrides): WindowManager<C>;
}

/**
 * Infer the custom commands from the handler map itself: annotate each custom handler's `command` parameter
 * (`(state: State, command: Ping) => ...`) and `dispatch`, `simulate`, `log` and the options accept `Ping`.
 * Maps composed with object spread are inferred as a whole; a later key overrides an earlier one.
 */
export function createWindowManager<H extends HandlersFor<H>>(options: Omit<WindowManagerOptions<CommandsOf<H>>, "extensions"> & { extensions: H & KeyTied<H> }): WindowManager<CommandsOf<H>>;
/** Name the custom commands yourself: `createWindowManager<Ping | Pong>({ extensions })` narrows each handler with no annotation, and needs the handlers. */
export function createWindowManager<C extends { type: string }>(options: WindowManagerOptions<C> & { extensions: HandlerMap<C> }): WindowManager<C>;
/** No custom commands: every option is optional and `extensions` may still override built-ins. */
export function createWindowManager(options?: WindowManagerOptions<never>): WindowManager<never>;

export type { ManagerEvent };
