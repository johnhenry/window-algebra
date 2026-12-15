/**
 * Events record what actually happened (they can differ from the command:
 * policy may redirect or refuse it). Effects describe work for the effectful
 * shell. Both are discriminated unions keyed by `type`.
 */
import type { Constraints, DropOp, DropZone, Layer, LayoutSpec, Mode, Placement, Rule, StoredRule, ContinuousField, Status, ConfigPatch } from "./state.mjs";

/** Why a command was refused. `command/rejected.reason` is one of these (an extension may add its own). */
export type RejectionReason =
  | "handler-threw"
  | "invalid-intent"
  | "policy-violation"
  | "incompatible-requirements"
  | "companion-not-floating"
  | "conflicting-companions"
  | "companion-cycle"
  | "edit-in-progress"
  | "edit-closed"
  | "not-floating"
  | "invalid-policy-result"
  | "policy-threw"
  | "invalid-command"
  | "unknown-command"
  | "invalid-id"
  | "missing-id"
  | "duplicate-id"
  | "unknown-parent"
  | "unknown-window"
  | "unknown-workspace"
  | "unknown-output"
  | "unknown-layer"
  | "unknown-mode"
  | "unknown-role"
  | "unknown-status"
  | "unknown-zone"
  | "unknown-split"
  | "unknown-layout"
  | "invalid-layout"
  | "invalid-ratio"
  | "invalid-geometry"
  | "invalid-constraints"
  | "invalid-path"
  | "invalid-index"
  | "invalid-field"
  | "invalid-weights"
  | "missing-value"
  | "missing-weights"
  | "not-resizable"
  | "not-bsp"
  | "invalid-config"
  | "invalid-rules"
  | "invalid-urgent"
  | "invalid-sticky"
  | "no-urgent-window"
  | "empty-scratchpad"
  | "not-scratchpad"
  | "not-on-workspace"
  | "popped-out"
  | "not-visible"
  | "hidden-parent"
  | "parent-on-other-workspace"
  | "has-parent"
  | "popup-blocked"
  | "last-workspace"
  | "last-workspace-on-output"
  | "last-output"
  | "missing-workspaces"
  | "different-workspaces"
  | "same-window"
  | "not-tiled"
  | "not-draggable"
  | "drag-disabled"
  | "zone-disabled"
  | "too-small"
  | "blocked"
  | "foreign-reference"
  | "unknown-rule"
  | "invalid-rule"
  | "duplicate-rule-id"
  | "invalid-label"
  | "invalid-namespace"
  | "invalid-extension-data"
  | "future-extension-version"
  | "limit-exceeded"
  | "invalid-window-data"
  | "disposed";

/** Why `wm.load` (or `migrate`) refused a state. */
export type LoadRejectionReason = "invalid-json" | "invalid-state" | "future-version" | "no-migration-path" | "invalid-extension-data" | "future-extension-version" | "limit-exceeded";

export interface CommandRejected {
  type: "command/rejected";
  /** The type of the refused command. */
  command: string;
  /** The command's `id`, even for commands whose subject is not `id`. */
  id: string | undefined;
  reason: RejectionReason | (string & {});
}

// ------------------------------------------------------------------ windows

export interface WindowCreated {
  type: "window/created";
  id: string;
  /** Indices of the `config.rules` applied as creation defaults (enabled, matching, in application order); present only when at least one was. */
  rules?: number[];
  /** The same rules' ids. */
  ruleIds?: string[];
}
export interface WindowClosed {
  type: "window/closed";
  id: string;
}
export interface WindowFocused {
  type: "window/focused";
  id: string;
  previous: string | null;
}
export interface FocusRedirected {
  type: "focus/redirected";
  requested: string;
  /** The modal that received focus instead. */
  id: string;
}
export interface WindowBlurred {
  type: "window/blurred";
  /** The window that lost focus. */
  id: string;
}
export interface WindowRestored {
  type: "window/restored";
  id: string;
}
export interface WindowRaised {
  type: "window/raised";
  id: string;
}
export interface WindowLowered {
  type: "window/lowered";
  id: string;
}
export interface WindowLayerChanged {
  type: "window/layer-changed";
  id: string;
  layer: Layer;
}
export interface WindowMoved {
  type: "window/moved";
  id: string;
  placement: Placement;
}
export interface WindowResized {
  type: "window/resized";
  id: string;
  /** After `constrainSize`. */
  placement: Placement;
}
export interface WindowModeChanged {
  type: "window/mode-changed";
  id: string;
  mode: Mode;
}
export interface WindowDetached {
  type: "window/detached";
  id: string;
  placement: Placement;
}
export interface WindowStatusChanged {
  type: "window/status-changed";
  id: string;
  status: Status;
  previous: Status;
}
export interface WindowRetitled {
  type: "window/retitled";
  id: string;
  title: string;
}
/** A window's `data` was replaced or cleared (`window/set-data`). */
export interface WindowDataChanged {
  type: "window/data-changed";
  id: string;
}
/** A namespace of the extension-data slot was set or removed (`extension/set`, `extension/remove`). */
export interface ExtensionChanged {
  type: "extension/changed";
  namespace: string;
}
/** An explicit undo step was recorded (`history/checkpoint`); the state is unchanged. */
export interface HistoryCheckpointed {
  type: "history/checkpointed";
  label?: string;
}
export interface WindowConstrained {
  type: "window/constrained";
  id: string;
  /** The merged constraints. */
  constraints: Constraints;
}
export interface WindowSwapped {
  type: "window/swapped";
  id: string;
  target: string;
}
export interface WindowDropped {
  type: "window/dropped";
  id: string;
  target: string;
  /** The screen zone that was dropped on. */
  zone: DropZone;
  op: DropOp;
  workspace: string;
  /** `true` when a floating window joined the layout. */
  tiled?: true;
}
export interface WindowReordered {
  type: "window/reordered";
  id: string;
  target: string;
  position: "before" | "after";
}
export interface WindowDraggableChanged {
  type: "window/draggable-changed";
  id: string;
  draggable: boolean;
}
/** A user's edit stopped holding a continuous-rule field back (`window/release-override`); the rules may take it again. */
export interface WindowOverrideReleased {
  type: "window/override-released";
  id: string;
  field: ContinuousField;
}
export interface WindowStickyChanged {
  type: "window/sticky-changed";
  id: string;
  sticky: boolean;
}
export interface WindowUrgentChanged {
  type: "window/urgent-changed";
  id: string;
  urgent: boolean;
}
export interface WindowWorkspaceChanged {
  type: "window/workspace-changed";
  id: string;
  workspace: string;
}

// ------------------------------------------------------------------ scratchpad

export interface ScratchpadShown {
  type: "scratchpad/shown";
  id: string;
}
export interface ScratchpadHidden {
  type: "scratchpad/hidden";
  id: string;
}
export interface ScratchpadRemoved {
  type: "scratchpad/removed";
  id: string;
}

// ------------------------------------------------------------------ workspaces and outputs

export interface WorkspaceCreated {
  type: "workspace/created";
  id: string;
  output: string;
}
export interface WorkspaceActivated {
  type: "workspace/activated";
  id: string;
  previous: string;
}
export interface WorkspaceRemoved {
  type: "workspace/removed";
  id: string;
  fallback: string;
}
export interface WorkspaceRenamed {
  type: "workspace/renamed";
  id: string;
  to: string;
}
export interface WorkspaceReordered {
  type: "workspace/reordered";
  id: string;
  index: number;
}
export interface WorkspaceMovedToOutput {
  type: "workspace/moved-to-output";
  id: string;
  output: string;
  from: string;
}
export interface OutputCreated {
  type: "output/created";
  id: string;
  workspaces: string[];
}
export interface OutputRemoved {
  type: "output/removed";
  id: string;
  fallback: string;
  /** The ids of the workspaces that moved. */
  workspaces: string[];
}
export interface OutputReordered {
  type: "output/reordered";
  id: string;
  index: number;
}
export interface OutputFocused {
  type: "output/focused";
  id: string;
  previous: string;
}

// ------------------------------------------------------------------ layout and configuration

export interface LayoutChanged {
  type: "layout/changed";
  workspace: string;
  layout: LayoutSpec;
}
export interface LayoutRatioChanged {
  type: "layout/ratio-changed";
  workspace: string;
  ratio: number;
}
export interface LayoutSplitRotated {
  type: "layout/split-rotated";
  workspace: string;
}
export interface LayoutSplitResized {
  type: "layout/split-resized";
  workspace: string;
  path: string;
}
export interface LayoutToggled {
  type: "layout/toggled";
  workspace: string;
  layout: LayoutSpec;
}
export interface ConfigChanged {
  type: "config/changed";
  /** The patch as given, without `type`. */
  patch: ConfigPatch;
}
export interface RulesChanged {
  type: "rules/changed";
  rules: StoredRule[];
}
export interface RuleAdded {
  type: "rule/added";
  id: string;
  index: number;
}
export interface RuleReplaced {
  type: "rule/replaced";
  id: string;
  index: number;
}
export interface RuleRemoved {
  type: "rule/removed";
  id: string;
  /** Where it was. */
  index: number;
}
export interface RuleEnabled {
  type: "rule/enabled";
  id: string;
  index: number;
}
export interface RuleDisabled {
  type: "rule/disabled";
  id: string;
  index: number;
}
export interface RuleMoved {
  type: "rule/moved";
  id: string;
  index: number;
  previous: number;
}
/** A continuous rule acted on (or let go of) one field of a window. */
export interface WindowPolicyChanged {
  type: "window/policy-changed";
  id: string;
  field: ContinuousField;
  /** `applied` a rule took the field; `adjusted` it took the field but the handler (or a geometry policy) stored something else, which the lease now holds; `updated` another value or rule took over; `withdrawn` the match ended (or an anchor's target closed, `reason: "target-closed"`) and the field went back; `released` it ended but the user's value stays; `overridden` the user changed it, so the rule leaves it; `displaced` something other than the user moved the field out from under the lease (another window took the screen, say), reported once, and the rule takes it back when it can; `skipped` a structural policy could not be applied (only reported when the rules changed), with `reason`. */
  change: "applied" | "adjusted" | "updated" | "withdrawn" | "released" | "overridden" | "displaced" | "skipped";
  rule?: string;
  /** For `skipped`: why the handler refused (`unknown-workspace`, `has-parent`, `hidden`, `unknown-anchor`, `policy-violation`, `handler-threw`, ...); for `withdrawn`: `target-closed`. */
  reason?: string;
}

// ------------------------------------------------------------------ manager-only

export interface HistoryChanged {
  type: "history/changed";
}
export interface StateLoaded {
  type: "state/loaded";
}
/** `wm.reset()` went back to the baseline. */
export interface StateReset {
  type: "state/reset";
  history: "keep" | "clear";
}
export interface StateLoadRejected {
  type: "state/load-rejected";
  reason: LoadRejectionReason;
  version?: number;
  /** Set for the extension-data reasons (`invalid-state` for a malformed slot, `invalid-extension-data`, `future-extension-version`, `limit-exceeded`): `"invalid"`, except `limit-exceeded` (`"conflict"`). */
  category?: "invalid" | "conflict";
  /** Set for the extension-data reasons: `{ namespace, reason?, ... }` (`reason`, `version`, `supported`, and what a registration's `validate` gave). */
  detail?: Record<string, unknown>;
}

/** Events `update` can return. */
export type UpdateEvent =
  | CommandRejected
  | WindowCreated
  | WindowClosed
  | WindowFocused
  | FocusRedirected
  | WindowBlurred
  | WindowRestored
  | WindowRaised
  | WindowLowered
  | WindowLayerChanged
  | WindowMoved
  | WindowResized
  | WindowModeChanged
  | WindowDetached
  | WindowStatusChanged
  | WindowRetitled
  | WindowDataChanged
  | ExtensionChanged
  | HistoryCheckpointed
  | WindowConstrained
  | WindowSwapped
  | WindowDropped
  | WindowReordered
  | WindowDraggableChanged
  | WindowOverrideReleased
  | WindowStickyChanged
  | WindowUrgentChanged
  | WindowWorkspaceChanged
  | ScratchpadShown
  | ScratchpadHidden
  | ScratchpadRemoved
  | WorkspaceCreated
  | WorkspaceActivated
  | WorkspaceRemoved
  | WorkspaceRenamed
  | WorkspaceReordered
  | WorkspaceMovedToOutput
  | OutputCreated
  | OutputRemoved
  | OutputReordered
  | OutputFocused
  | LayoutChanged
  | LayoutRatioChanged
  | LayoutSplitRotated
  | LayoutSplitResized
  | LayoutToggled
  | ConfigChanged
  | RulesChanged
  | RuleAdded
  | RuleReplaced
  | RuleRemoved
  | RuleEnabled
  | RuleDisabled
  | RuleMoved
  | WindowPolicyChanged;

/** Events only the manager sends (to subscribers, with `command` set to `null`). */
export type ManagerEvent = HistoryChanged | StateLoaded | StateReset | StateLoadRejected;

/** Every event type. */
export type Event = UpdateEvent | ManagerEvent;

/** The event with a given type: `EventOf<"window/focused">`. */
export type EventOf<T extends Event["type"]> = Extract<Event, { type: T }>;

// ------------------------------------------------------------------ effects

export interface RenderEffect {
  type: "render";
}
export interface FocusEffect {
  type: "focus";
  /** The window to move keyboard focus to, or `null` to leave the stage. */
  id: string | null;
}
/** Work for the effectful shell. De-duplicated by `type`, the last one kept. */
export type Effect = RenderEffect | FocusEffect;
