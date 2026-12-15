// @johnhenry/window-algebra/explain: inspect and explain, opt-in (`createWindowManager({ explain })` installs it).
import type {
  State, Rect, Size, Placement, Constraints, Role, Mode, Status, WindowRecord, RuleView, RuleLifetime, ContinuousField, GovernedField,
  ResolvedRect, EditOutcome, EditEffect, FailureCategory, PolicyReport, PolicyDescription, PositionedBy, Command, LooseHandlers, UpdateResult,
} from "./index.d.mts";


export type ReasonEffect = "allows" | "blocks" | "limits" | "info";
/** A stable machine `reason`, its `effect` and the detail that reason carries (a rule, a policy, a field, a value...). Data only: words come from `describeReason`. */
export interface Reason {
  reason: string;
  effect: ReasonEffect;
  [detail: string]: unknown;
}
/** A table of words by reason: a template (`{name}` is the reason's own detail) or a function of the reason. */
export type ReasonMessages = Readonly<Record<string, string | ((reason: Reason) => string)>>;
/** The English words, by reason. */
export const MESSAGES: ReasonMessages;
/** The words for a reason (from `reasons`, `because` or `context`): `messages` first (any entry missing there falls back to the English one), else the reason name. */
export function describeReason(reason: Reason, messages?: ReasonMessages): string;
export const REASON_CODES: readonly string[];
export type ExplainTopic = "geometry" | "visibility" | "focus" | "mode" | "rules";
export const EXPLAIN_TOPICS: readonly ExplainTopic[];
export type MeasuredGeometry =
  | { ok: true; rect: Rect; source: "measured" }
  | { ok: false; reason: "unmeasured" | "not-shown"; category: "missing"; stale?: undefined }
  | { ok: false; reason: "stale"; category: "missing"; stale: true; previous: Rect };
/** The last geometry request seen for a window: what was asked, what came of it, by which command. */
export interface GeometryRequest {
  command: "window/move" | "window/resize" | "window/detach";
  fields: Partial<Record<"x" | "y" | "width" | "height", number | string>>;
  outcome: EditOutcome | "rejected";
  reason?: string;
  category?: FailureCategory;
  edits: EditEffect[];
  /** Set when another window's edit moved this one (a companion): the window that was edited. */
  via?: string;
}
export interface WindowInspection {
  ok: true;
  id: string;
  role: Role;
  mode: Mode;
  status: Status;
  workspace: string | null;
  positionedBy: PositionedBy;
  geometry: {
    /** The last request this manager saw (not after an undo, `load` or `reset`), or `null`. */
    requested: GeometryRequest | null;
    /** The stored placement (what the core accepted). */
    accepted: Placement;
    /** The renderer's measurement, or why there is none (`stale`: a render is still pending). */
    measured: MeasuredGeometry;
    resolved: ResolvedRect;
  };
  limits: { constraints: Constraints; limiting: string[]; sources: Record<string, { type: "rule"; rule: string } | { type: "override" } | { type: "window" }> };
  snapping: { edges?: boolean; threshold?: number; magnet?: number; zones?: string | false };
  visibility: { visible: boolean; presented: boolean };
  focus: { focused: boolean; canFocus: boolean; inFocusOrder: boolean };
  blocked: { blocked: false } | { blocked: true; by: string };
  rules: { matching: RuleView[]; effective: RuleView[]; governed: Partial<Record<ContinuousField, GovernedField>> };
  policies: { registered: PolicyDescription[]; last: PolicyReport | null };
}
export type UnknownWindow = { ok: false; outcome: "rejected"; reason: "unknown-window" | "foreign-reference"; category: "missing" };
export interface TopicAnswer {
  value: unknown;
  reasons: Reason[];
}
export interface VisibilityExplanation extends TopicAnswer { value: boolean; visible: boolean; presented: boolean }
export interface FocusExplanation extends TopicAnswer { value: boolean; focused: boolean; canFocus: boolean; inFocusOrder: boolean }
export interface ModeExplanation extends TopicAnswer { value: PositionedBy; positionedBy: PositionedBy; mode: Mode; status: Status; role: Role; tiled: boolean }
export interface GeometryExplanation extends TopicAnswer { value: boolean; limited: boolean; limiting: Reason[] }
export interface RuleExplanation extends TopicAnswer {
  value: boolean;
  matching: RuleView[];
  effective: RuleView[];
  governed: Partial<Record<ContinuousField, GovernedField>>;
  matched: { rule: string; index: number; enabled: boolean; priority: number; lifetime: RuleLifetime; reasons: Reason[] }[];
  /** Each governed field now: `applied`, `displaced`, `overridden` or `claimed` (see `GovernedField`), with the `requested` value when a handler or policy adjusted the lease. */
  leases: ({ field: ContinuousField; requested?: unknown } & GovernedField)[];
  /** Ids of matching rules that are disabled. */
  suppressed: string[];
  overridden: { rule: string; field: string; reason: "outranked" | "overridden-by-user"; by?: string }[];
  /** Ids of the rules that govern the window's size limits now. */
  limiting: string[];
}
export interface WindowExplanation {
  ok: true;
  id: string;
  geometry: GeometryExplanation;
  visibility: VisibilityExplanation;
  focus: FocusExplanation;
  mode: ModeExplanation;
  rules: RuleExplanation;
}
export type TopicExplanation<T extends ExplainTopic> = { ok: true; id: string; topic: T } & {
  geometry: GeometryExplanation;
  visibility: VisibilityExplanation;
  focus: FocusExplanation;
  mode: ModeExplanation;
  rules: RuleExplanation;
}[T];
/** What only a manager knows; `wm.inspect` and `wm.explain` fill it in. */
export interface InspectContext {
  /** A renderer's measurements by window id: an input, never read by the pure query. */
  measured?: Readonly<Record<string, Rect>>;
  /** A render is still pending, so `measured` describes the previous state. */
  stale?: boolean;
  stage?: Size;
  last?: { command: string; fields: Record<string, unknown>; outcome: string; reason?: string; category?: string; edits?: EditEffect[]; policies?: PolicyReport; via?: string };
  policies?: PolicyDescription[];
  /** The handlers a dry run of `window/focus` runs with (a manager passes its own). */
  extensions?: LooseHandlers;
}
export function inspectWindow(state: State, id: string, context?: InspectContext): WindowInspection | UnknownWindow;
export function explainWindow(state: State, id: string, context?: InspectContext): WindowExplanation | UnknownWindow;
export function explainWindow<T extends ExplainTopic>(state: State, id: string, context: InspectContext & { topic: T }): TopicExplanation<T> | UnknownWindow;
/** A dry run of a command and why it is or is not available. `ok` says the explanation was produced; `available` is whether the command would be accepted. */
export interface CommandExplanation {
  /** The explanation was produced (always `true`); it says nothing about the command. */
  ok: true;
  dryRun: true;
  command: string | undefined;
  /** The window the command names, when it exists. */
  target?: string;
  /** The extension-data namespace the command names (`extension/set`, `extension/remove`). */
  namespace?: string;
  /** Whether the command would be accepted: `wouldBe.ok`. */
  available: boolean;
  /** What dispatching the command would return (the standard result contract, without the state). */
  wouldBe: WouldBe;
  /** Only what the dry run produced: the rejection (its `reason` is the rejection reason), adjustments, the policies that limited it. */
  because: Reason[];
  /** The target window's current state, as background and never as a cause. */
  context: Reason[];
}
export type WouldBe =
  | { ok: true; outcome: EditOutcome; edits: EditEffect[]; policies?: PolicyReport }
  | { ok: false; outcome: "rejected"; reason: string; category: FailureCategory; detail?: unknown; policies?: PolicyReport };
export function explainCommand(state: State, command: Command, extensions?: LooseHandlers): CommandExplanation;
export function explainResult(state: State, command: Command | { type?: unknown; id?: unknown }, result: UpdateResult): CommandExplanation;


/** One namespace of the extension-data slot as facts. */
export interface ExtensionNamespaceInfo {
  namespace: string;
  /** The schema version the value was written at (0 when none is recorded). */
  version: number;
  /** Does a registration cover this namespace? */
  registered: boolean;
  /** The version that registration is at, when `registered`. */
  supported?: number;
  /** The size of the value as JSON, in bytes. */
  bytes: number;
}
export interface ExtensionInspection {
  ok: true;
  namespaces: ExtensionNamespaceInfo[];
}
/** The extension-data slot as facts; `context.registered` is the manager's `extensionNamespaces`. */
export function inspectExtensions(state: State, context?: { registered?: ReadonlyArray<{ namespace: string; version: number }> }): ExtensionInspection;

/** What `createWindowManager({ explain })` takes: this module's namespace (`import * as explain from "@johnhenry/window-algebra/explain"`). */
export interface ExplainModule {
  inspectWindow: typeof inspectWindow;
  explainWindow: typeof explainWindow;
  explainResult: typeof explainResult;
  explainCommand?: typeof explainCommand;
  inspectExtensions?: typeof inspectExtensions;
}
