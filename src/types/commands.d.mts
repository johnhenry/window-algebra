/**
 * Every built-in command, as a discriminated union keyed by `type`, with the
 * exact payload each one takes. `Command` is what `update` and `wm.dispatch`
 * accept; `COMMANDS` (a runtime array) lists the same 69 types, and a test
 * keeps the two in step.
 */
import type {
  AnchorOptions,
  ConfigPatch,
  Constraints,
  DropZone,
  Layer,
  LayoutSpec,
  Mode,
  Placement,
  Rect,
  Role,
  Rule,
  JSONValue,
} from "./state.mjs";

/** Fields any command may carry: the manager reads them, `update` ignores them. */
export interface CommandMeta {
  /** Commands with the same token in a row form one history step and one log entry (a drag). */
  gesture?: string;
  /** Commit the render at once, never inside a view transition. */
  immediate?: boolean;
  /**
   * `false`: apply and log the command but keep it out of undo (it neither pushes a step nor clears
   * redo). `true`: record it even when its type is in the manager's `history.ignore`. No effect
   * without the manager's `history` option.
   */
  history?: boolean;
}

/** The phases of a floating gesture. They are a field of the geometry commands, never commands of their own. */
export type GesturePhase = "start" | "update" | "commit" | "cancel" | "restore";
/** `snap` is a zone or magnet commit: a resize that a snap path proposed. */
export type GestureKind = "move" | "resize" | "snap";
export type GestureSource = "mouse" | "touch" | "pen" | "keyboard" | "programmatic";
/** The grabbed edge or corner of a resize, as a physical compass point on screen; `"pinch"` is a two-finger pinch (no single edge, no logical sides). */
export type GestureEdge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw" | "pinch";
/**
 * Why a floating window is changing shape: carried on `window/move` and `window/resize` by the adapters (and by any
 * host), read by geometry handlers and policies. A command without one is a single programmatic step.
 */
export interface GestureIntent {
  /** Stable for the whole gesture; the same as the commands' `gesture` token for a pointer gesture. */
  id?: string;
  kind: GestureKind;
  phase: GesturePhase;
  /** The edge or corner a resize grabbed (physical). */
  edge?: GestureEdge;
  /** The sides `edge` is on in the writing direction (the physical east edge is the inline-start one under `rtl`). */
  logical?: { inline?: "start" | "end"; block?: "start" | "end" };
  /** The placement the window had when the gesture began, as stored (unmirrored; `x` is from the inline-start edge). */
  origin?: Partial<Placement>;
  source?: GestureSource;
  direction?: "ltr" | "rtl";
}

/** What the adapter hands the pipeline's built-in edge magnet: the edges to snap onto, and how close counts (stage units). */
export interface MagnetData {
  distance: number;
  targets: Rect[];
}

// ------------------------------------------------------------------ windows: lifecycle and focus

export interface WindowCreate extends CommandMeta {
  type: "window/create";
  id: string;
  title?: string;
  role?: Role;
  parent?: string | null;
  modal?: boolean;
  mode?: Mode;
  placement?: Partial<Placement>;
  constraints?: Constraints;
  layer?: Layer;
  anchor?: AnchorOptions | null;
  /** Default: the parent's workspace, else the active one. */
  workspace?: string;
  data?: unknown;
  draggable?: boolean;
  /** An application or window-class id, matched by rules. */
  app?: string;
  /** `false` creates the window without focusing it. */
  focus?: boolean;
}
export interface WindowClose extends CommandMeta {
  type: "window/close";
  id: string;
}
export interface WindowFocus extends CommandMeta {
  type: "window/focus";
  id: string;
}
export interface WindowBlur extends CommandMeta {
  type: "window/blur";
}
export interface FocusNext extends CommandMeta {
  type: "focus/next";
}
export interface FocusPrevious extends CommandMeta {
  type: "focus/previous";
}
export interface FocusUrgent extends CommandMeta {
  type: "focus/urgent";
}
export interface WindowSetUrgent extends CommandMeta {
  type: "window/set-urgent";
  id: string;
  /** Default `true`. */
  urgent?: boolean;
}

// ------------------------------------------------------------------ stacking

export interface WindowRaise extends CommandMeta {
  type: "window/raise";
  id: string;
}
export interface WindowLower extends CommandMeta {
  type: "window/lower";
  id: string;
}
export interface WindowSetLayer extends CommandMeta {
  type: "window/set-layer";
  id: string;
  layer: Layer;
}

// ------------------------------------------------------------------ geometry and mode

export interface WindowMove extends CommandMeta {
  type: "window/move";
  id: string;
  /** Gesture intent (see `GestureIntent`); geometry policies and handlers read it. */
  intent?: GestureIntent;
  /** Preferences to skip for this command: names, or `true` for all. Requirements are never skipped. */
  bypass?: boolean | string[];
  /**
   * On a `cancel` or `restore` phase: other windows to put back in the same command (id to the placement to return to). For a
   * window the manager recorded at the gesture's start the recorded placement replaces what is given here (and the command's
   * own rects); for any other window the rect is judged by the requirements like any other edit.
   */
  restore?: Record<string, Partial<Placement>>;
  /**
   * On a `cancel` or `restore` phase: the windows whose rects the manager substituted from the gesture's recorded start (those
   * need no check). The manager always overwrites it, so it is in the log and a replay agrees; a bare `update` (no manager)
   * trusts the field. Not for callers to set.
   */
  gestureStart?: Record<string, boolean>;
  /** Data for the built-in `magnet` preference: snap onto `targets` (rects in the window's own coordinates) within `distance`. */
  magnet?: MagnetData;
  /** Pixels or `"center"`. Under `rtl` `x` is measured from the right edge. */
  x?: number | "center";
  y?: number | "center";
}
export interface WindowResize extends CommandMeta {
  type: "window/resize";
  id: string;
  /** Gesture intent (see `GestureIntent`); geometry policies and handlers read it. */
  intent?: GestureIntent;
  /** Preferences to skip for this command: names, or `true` for all. Requirements are never skipped. */
  bypass?: boolean | string[];
  /**
   * On a `cancel` or `restore` phase: other windows to put back in the same command (id to the placement to return to). For a
   * window the manager recorded at the gesture's start the recorded placement replaces what is given here (and the command's
   * own rects); for any other window the rect is judged by the requirements like any other edit.
   */
  restore?: Record<string, Partial<Placement>>;
  /**
   * On a `cancel` or `restore` phase: the windows whose rects the manager substituted from the gesture's recorded start (those
   * need no check). The manager always overwrites it, so it is in the log and a replay agrees; a bare `update` (no manager)
   * trusts the field. Not for callers to set.
   */
  gestureStart?: Record<string, boolean>;
  /** Data for the built-in `magnet` preference: snap onto `targets` (rects in the window's own coordinates) within `distance`. */
  magnet?: MagnetData;
  width?: number;
  height?: number;
  x?: number | "center";
  y?: number | "center";
}
export interface WindowSetMode extends CommandMeta {
  type: "window/set-mode";
  id: string;
  mode: Mode;
}
export interface WindowDetach extends CommandMeta {
  type: "window/detach";
  id: string;
  /** Gesture intent (see `GestureIntent`); geometry policies and handlers read it. */
  intent?: GestureIntent;
  /** Preferences to skip for this command: names, or `true` for all. Requirements are never skipped. */
  bypass?: boolean | string[];
  x?: number | "center";
  y?: number | "center";
  width?: number;
  height?: number;
}
export interface WindowToggleFloating extends CommandMeta {
  type: "window/toggle-floating";
  id: string;
}
export interface WindowSetConstraints extends CommandMeta {
  type: "window/set-constraints";
  id: string;
  /** Merged into the window's constraints; `undefined`/`null` clears a key. */
  constraints: { [K in keyof Constraints]?: Constraints[K] | null };
}

// ------------------------------------------------------------------ status

export interface WindowMinimize extends CommandMeta {
  type: "window/minimize";
  id: string;
}
export interface WindowMaximize extends CommandMeta {
  type: "window/maximize";
  id: string;
}
export interface WindowFullscreen extends CommandMeta {
  type: "window/fullscreen";
  id: string;
}
export interface WindowRestore extends CommandMeta {
  type: "window/restore";
  id: string;
}
export interface WindowToggleMaximize extends CommandMeta {
  type: "window/toggle-maximize";
  id: string;
}
export interface WindowToggleFullscreen extends CommandMeta {
  type: "window/toggle-fullscreen";
  id: string;
}
export interface WindowPopOut extends CommandMeta {
  type: "window/pop-out";
  id: string;
}
export interface WindowPopIn extends CommandMeta {
  type: "window/pop-in";
  id: string;
}

// ------------------------------------------------------------------ properties

/** Replace a window's `data`; `undefined` clears it. Unlike the payload `window/create` takes, it must be plain JSON (`invalid-window-data` otherwise). */
export interface WindowSetData extends CommandMeta {
  type: "window/set-data";
  id: string;
  data?: JSONValue;
}
export interface WindowSetTitle extends CommandMeta {
  type: "window/set-title";
  id: string;
  title: string;
}
export interface WindowSetDraggable extends CommandMeta {
  type: "window/set-draggable";
  id: string;
  /** Anything but `false` means draggable. */
  draggable?: boolean;
}
/**
 * Hand a continuous-rule field a user's edit has been holding back to the rules (see `Rule.lifetime`). The rules take
 * it at once if they still match. `unchanged` when the field is not overridden.
 */
export interface WindowReleaseOverride extends CommandMeta {
  type: "window/release-override";
  id: string;
  field: "draggable" | "constraints";
}
export interface WindowSetSticky extends CommandMeta {
  type: "window/set-sticky";
  id: string;
  /** Default `true`. */
  sticky?: boolean;
}
export interface WindowToggleSticky extends CommandMeta {
  type: "window/toggle-sticky";
  id: string;
}

// ------------------------------------------------------------------ order within a layout

export interface WindowSwap extends CommandMeta {
  type: "window/swap";
  id: string;
  target: string;
}
export interface WindowPromote extends CommandMeta {
  type: "window/promote";
  id: string;
}
export interface WindowDrop extends CommandMeta {
  type: "window/drop";
  id: string;
  target: string;
  /** The screen side the pointer is on (mirrored in a right-to-left stage). */
  zone: DropZone;
  /** Estimated slot sizes after the drop, for `config.drag.tooSmall: "reject"`. */
  geometry?: Record<string, { width: number; height: number }>;
}
export interface WindowSwapNext extends CommandMeta {
  type: "window/swap-next";
  /** Default: the focused window. */
  id?: string;
}
export interface WindowSwapPrevious extends CommandMeta {
  type: "window/swap-previous";
  id?: string;
}
export interface WindowMoveBefore extends CommandMeta {
  type: "window/move-before";
  id?: string;
  /** Default: the previous window in layout order. */
  target?: string;
}
export interface WindowMoveAfter extends CommandMeta {
  type: "window/move-after";
  id?: string;
  /** Default: the next window in layout order. */
  target?: string;
}

// ------------------------------------------------------------------ workspaces and the scratchpad

export interface WindowMoveToWorkspace extends CommandMeta {
  type: "window/move-to-workspace";
  id: string;
  workspace: string;
  /** Also activate the workspace and focus the window. */
  follow?: boolean;
}
export interface WindowToScratchpad extends CommandMeta {
  type: "window/to-scratchpad";
  id: string;
}
export interface ScratchpadToggle extends CommandMeta {
  type: "scratchpad/toggle";
  /** Default: the last scratchpad window used. */
  id?: string;
}
export interface WindowFromScratchpad extends CommandMeta {
  type: "window/from-scratchpad";
  id: string;
}
export interface WorkspaceCreate extends CommandMeta {
  type: "workspace/create";
  id: string;
  /** Default: a copy of the active workspace's layout (without its tree or sizes). */
  layout?: LayoutSpec;
  /** Default: the focused output. */
  output?: string;
  activate?: boolean;
}
export interface WorkspaceActivate extends CommandMeta {
  type: "workspace/activate";
  id: string;
}
export interface WorkspaceRemove extends CommandMeta {
  type: "workspace/remove";
  id: string;
  /** Where its windows go. Default: another workspace on the same output. */
  fallback?: string;
}
export interface WorkspaceRename extends CommandMeta {
  type: "workspace/rename";
  id: string;
  to: string;
}
export interface WorkspaceReorder extends CommandMeta {
  type: "workspace/reorder";
  id: string;
  index: number;
}
export interface WorkspaceMoveToOutput extends CommandMeta {
  type: "workspace/move-to-output";
  id: string;
  output: string;
  activate?: boolean;
}

// ------------------------------------------------------------------ outputs

export interface OutputCreate extends CommandMeta {
  type: "output/create";
  id: string;
  /** Workspace ids or `{ id, layout }` objects. Default `["<id>-1"]`. */
  workspaces?: Array<string | { id: string; layout?: LayoutSpec }>;
  focus?: boolean;
}
export interface OutputRemove extends CommandMeta {
  type: "output/remove";
  id: string;
  /** Where its workspaces go. Default: another output. */
  fallback?: string;
}
export interface OutputFocus extends CommandMeta {
  type: "output/focus";
  id: string;
}
export interface OutputReorder extends CommandMeta {
  type: "output/reorder";
  id: string;
  index: number;
}

// ------------------------------------------------------------------ layout

export interface LayoutSet extends CommandMeta {
  type: "layout/set";
  layout: LayoutSpec;
  /** Default: the active workspace. */
  workspace?: string;
}
export interface LayoutToTree extends CommandMeta {
  type: "layout/to-tree";
  workspace?: string;
}
export interface LayoutSetRatio extends CommandMeta {
  type: "layout/set-ratio";
  ratio: number;
  workspace?: string;
  /** For BSP: the window whose containing split is resized. */
  id?: string;
}
export interface LayoutRotateSplit extends CommandMeta {
  type: "layout/rotate-split";
  workspace?: string;
  id?: string;
}
export interface LayoutResizeSplit extends CommandMeta {
  type: "layout/resize-split";
  workspace?: string;
  /** Which split: `""` is the root (see "Split sizing"). */
  path?: string;
  /** For `delta`: the pair `index`/`index + 1` is nudged. */
  index?: number;
  /** Move the divider by this share of the pair's total weight. */
  delta?: number;
  /** Set the weights outright (one per child, or `[a, b]` for a pair). */
  weights?: number[];
}
export interface LayoutToggle extends CommandMeta {
  type: "layout/toggle";
  /** Default: the stored pair, or the current layout. */
  a?: LayoutSpec;
  b?: LayoutSpec;
  workspace?: string;
}

// ------------------------------------------------------------------ configuration

/** Store plain JSON under a namespace of the extension-data slot (`state.extensions[namespace] = { version, value }`). Never touches rules or config. */
export interface ExtensionSet extends CommandMeta {
  type: "extension/set";
  namespace: string;
  value: JSONValue;
  /**
   * The schema version of `value` (default 0). The manager stamps it: the registration's for a registered namespace, 0 for
   * any other, whatever was given; it is in the logged command so a replay without the registry agrees. A bare `update` takes it as given.
   */
  version?: number;
}
/** Drop a namespace's envelope; `unchanged` when there is none. */
export interface ExtensionRemove extends CommandMeta {
  type: "extension/remove";
  namespace: string;
}

/**
 * One undo step that changes nothing else (for a host that records its own undo actions). Never `unchanged`: the
 * state is a new object with equal content. `label` (a non-empty string) is the step's `undoLabel`/`redoLabel`.
 */
export interface HistoryCheckpoint extends CommandMeta {
  type: "history/checkpoint";
  label?: string;
}

/** `config/set` takes the patch as the command's own fields. */
export interface ConfigSet extends CommandMeta, ConfigPatch {
  type: "config/set";
  /** Set by the manager when `rules` is given (see `RulesSet`). Leave it out. */
  ruleSeq?: number;
}
export interface RulesSet extends CommandMeta {
  type: "rules/set";
  rules: Rule[];
  /** Set by the manager: its high-water mark, so generated rule ids are never reused. Leave it out. */
  ruleSeq?: number;
}
/** Add one rule. `index` is where it ends up (default: the end). */
export interface RuleAdd extends CommandMeta {
  type: "rule/add";
  rule: Rule;
  index?: number;
  /** Set by the manager: its high-water mark, so a generated rule id is never reused. Leave it out. */
  ruleSeq?: number;
}
/** Replace a rule's definition, keeping its id and place; `enabled` stays as it was unless the new rule says. */
export interface RuleReplace extends CommandMeta {
  type: "rule/replace";
  id: string;
  rule: Rule;
}
export interface RuleRemove extends CommandMeta {
  type: "rule/remove";
  id: string;
}
export interface RuleEnable extends CommandMeta {
  type: "rule/enable";
  id: string;
}
export interface RuleDisable extends CommandMeta {
  type: "rule/disable";
  id: string;
}
export interface RuleToggle extends CommandMeta {
  type: "rule/toggle";
  id: string;
}
/** Move a rule so it sits at `index` in the list. */
export interface RuleMove extends CommandMeta {
  type: "rule/move";
  id: string;
  index: number;
}

// ------------------------------------------------------------------ the union

/** Every built-in command. Narrow it with `switch (command.type)`. */
export type Command =
  | WindowCreate
  | WindowClose
  | WindowFocus
  | WindowBlur
  | FocusNext
  | FocusPrevious
  | FocusUrgent
  | WindowSetUrgent
  | WindowRaise
  | WindowLower
  | WindowSetLayer
  | WindowMove
  | WindowResize
  | WindowSetMode
  | WindowDetach
  | WindowToggleFloating
  | WindowSetConstraints
  | WindowMinimize
  | WindowMaximize
  | WindowFullscreen
  | WindowRestore
  | WindowToggleMaximize
  | WindowToggleFullscreen
  | WindowPopOut
  | WindowPopIn
  | WindowSetData
  | WindowSetTitle
  | WindowSetDraggable
  | WindowReleaseOverride
  | WindowSetSticky
  | WindowToggleSticky
  | WindowSwap
  | WindowPromote
  | WindowDrop
  | WindowSwapNext
  | WindowSwapPrevious
  | WindowMoveBefore
  | WindowMoveAfter
  | WindowMoveToWorkspace
  | WindowToScratchpad
  | ScratchpadToggle
  | WindowFromScratchpad
  | WorkspaceCreate
  | WorkspaceActivate
  | WorkspaceRemove
  | WorkspaceRename
  | WorkspaceReorder
  | WorkspaceMoveToOutput
  | OutputCreate
  | OutputRemove
  | OutputFocus
  | OutputReorder
  | LayoutSet
  | LayoutToTree
  | LayoutSetRatio
  | LayoutRotateSplit
  | LayoutResizeSplit
  | LayoutToggle
  | ExtensionSet
  | ExtensionRemove
  | HistoryCheckpoint
  | ConfigSet
  | RulesSet
  | RuleAdd
  | RuleReplace
  | RuleRemove
  | RuleEnable
  | RuleDisable
  | RuleToggle
  | RuleMove;

/** The command type strings (`COMMANDS` at runtime). */
export type CommandType = Command["type"];

/** The command with a given type: `CommandOf<"window/close">`. */
export type CommandOf<T extends CommandType> = Extract<Command, { type: T }>;

/** A command no built-in handler knows: allowed only together with the `extensions` that handle it. */
export interface CustomCommand extends CommandMeta {
  type: string;
  [field: string]: unknown;
}

