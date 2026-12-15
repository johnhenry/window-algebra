/**
 * Type tests for the geometry vocabulary (#21), the object-based geometry methods (#22) and window references
 * (#23). Every `@ts-expect-error` line must fail to compile.
 */
import {
  createCoordinateSpaces,
  createState,
  createWindowManager,
  placementOf,
  resolvePlacement,
  windowGeometry,
  logicalEdges,
  type Coordinate,
  type CoordinateSpace,
  type CoordinateSpaceName,
  type EditPatch,
  type GeometryUnavailableReason,
  type MovePatch,
  type Placement,
  type Point,
  type Rect,
  type ResizePatch,
  type ResolvedRect,
  type Size,
  type State,
  type WindowManager,
  type WindowRef,
  type WindowTarget,
  type WindowRecord,
} from "@johnhenry/window-algebra";
import type { CommandOf } from "@johnhenry/window-algebra";

// ---------------------------------------------------------------- Point / Size / Rect: numeric defaults, same names as Constrain

const p: Point = { x: 1, y: 2 };
const s: Size = { width: 3, height: 4 };
const r: Rect = { x: 1, y: 2, width: 3, height: 4 };
const asPoint: Point<number> = r; // a Rect is a Point and a Size
const asSize: Size<number> = r;
const requested: Rect<Coordinate> = { x: "center", y: "10%", width: 1, height: 2 };
const resizePatch: Partial<Size> = { width: 1 };
const editPatch: Partial<Rect> = { x: 1, height: 2 };
void [p, s, asPoint, asSize, requested, resizePatch, editPatch];
// @ts-expect-error a numeric Rect is a resolved rectangle: no CSS lengths
const bad: Rect = { x: "10%", y: 0, width: 1, height: 1 };
void bad;
// @ts-expect-error all four fields
const partial: Rect = { x: 1, y: 2 };
void partial;

// The narrower command type and the broader placement type are both kept.
const move: CommandOf<"window/move"> = { type: "window/move", id: "a", x: "center", y: 4 };
// @ts-expect-error commands take pixels or "center", not CSS lengths
const cssMove: CommandOf<"window/move"> = { type: "window/move", id: "a", x: "10%" };
void [move, cssMove];
const placement: Placement = { x: "calc(100% - 10px)", y: 0, width: 100, height: 50 };
void placement;
// @ts-expect-error a placement's width is a number
const badPlacement: Placement = { x: 0, y: 0, width: "100px", height: 50 };
void badPlacement;

// ---------------------------------------------------------------- placement versus resolved rectangle

const state: State = createState();
const requestedPlacement: Placement | undefined = placementOf(state, "a");
void requestedPlacement;
const resolved: ResolvedRect = resolvePlacement({ x: 0, y: 0, width: 1, height: 1 }, { width: 100, height: 100 }, { direction: "rtl" });
// The two cases are a discriminated union: a rect exists only when `ok` is true.
if (resolved.ok) {
  const rect: Rect = resolved.rect;
  const source: "measured" | "placement" | "stage" = resolved.source;
  void [rect, source];
} else {
  const reason: GeometryUnavailableReason = resolved.reason;
  void reason;
  // Every unavailable-geometry failure carries the shared contract's category.
  const category: "missing" = resolved.category;
  void category;
  // @ts-expect-error there is no rect when geometry is unavailable
  const none: Rect = resolved.rect;
  void none;
}
// @ts-expect-error `rect` is not readable before narrowing on `ok`
const unchecked: Rect = windowGeometry(state, "a").rect;
void unchecked;
// @ts-expect-error not a reason
const reason: GeometryUnavailableReason = "somewhere";
void reason;
logicalEdges({ x: 0, y: 0, width: 1, height: 1 }, { width: 10, height: 10 }, "rtl").inlineStart.toFixed();
// @ts-expect-error a direction is "ltr" or "rtl"
logicalEdges({ x: 0, y: 0, width: 1, height: 1 }, { width: 10, height: 10 }, "auto");

const spaces = createCoordinateSpaces({ outputs: { primary: { viewport: { x: 1, y: 2, scale: 2 }, desktop: { x: 0, y: 0 } } } });
const inViewport: Point = spaces.convert({ x: 1, y: 1 }, "stage", "viewport");
const rectInDesktop: Rect = spaces.convertRect({ x: 1, y: 1, width: 1, height: 1 }, "stage", "desktop", { output: "primary" });
void [inViewport, rectInDesktop];
// @ts-expect-error not a coordinate space
spaces.convert({ x: 1, y: 1 }, "screen", "stage");

// ---------------------------------------------------------------- object-based move / resize / edit

const wm = createWindowManager();
wm.move("a", { x: 5 });
wm.move("a", { x: "center", y: 10 });
wm.resize("a", { width: 300 });
wm.edit("a", { x: 5, width: 300 });
wm.edit("a", { x: "center", y: 1, width: 2, height: 3 }, { gesture: "drag-1" });
wm.move("a", {});
const patch: MovePatch = { y: 1 };
const resizing: ResizePatch = { height: 1 };
const editing: EditPatch = { ...patch, ...resizing };
wm.edit("a", editing);
// @ts-expect-error positional arguments were removed in 0.2.0
wm.move("a", 10, 10);
// @ts-expect-error positional arguments were removed in 0.2.0
wm.resize("a", 100, 100);
// @ts-expect-error a move patch has no size
wm.move("a", { width: 10 });
// @ts-expect-error a resize patch has no position
wm.resize("a", { x: 10 });
// @ts-expect-error a field the patch does not know
wm.edit("a", { w: 10 });
// @ts-expect-error pixels or "center", not a CSS length
wm.move("a", { x: "10%" });
// @ts-expect-error a size is a number
wm.resize("a", { width: "100px" });
// @ts-expect-error the patch is required
wm.move("a");
// @ts-expect-error metadata is gesture, immediate and history only
wm.move("a", { x: 1 }, { type: "window/close" });

// ---------------------------------------------------------------- references

const ref: WindowRef = wm.ref("a");
const id: string = ref.id;
const exists: boolean = ref.exists;
const record: WindowRecord | undefined = ref.window;
const refs: readonly WindowRef[] = wm.refs;
void [id, exists, record, refs];
const target: WindowTarget = ref;
const targetId: WindowTarget = "a";
void [target, targetId];
// Every window-taking method accepts either form.
wm.focus(ref);
wm.close(ref);
wm.raise("a");
wm.edit(ref, { x: 1 });
wm.swap(ref, "b");
wm.swap("a", wm.ref("b"));
wm.moveBefore(ref, wm.ref("b"));
wm.setMode(ref, "floating");
wm.moveToWorkspace(ref, "two");
wm.toggleScratchpad(ref);
wm.rect(ref, { stage: { width: 10, height: 10 } });
wm.placement(ref)?.x;
wm.ref(ref);
// A reference is an identity, not a rectangle.
// @ts-expect-error a ref has no geometry
ref.x;
// @ts-expect-error a plain object is not a reference
wm.focus({ id: "a" });
// @ts-expect-error a ref cannot be forged
const forged: WindowRef = { id: "a", exists: true, window: undefined, toJSON: () => "a", toString: () => "a" };
void forged;
// @ts-expect-error workspaces and outputs are named by string
wm.activateWorkspace(ref);
// @ts-expect-error serialized commands keep plain ids
wm.dispatch({ type: "window/focus", id: ref });
// @ts-expect-error numbers are not window ids
wm.focus(3);

// ---------------------------------------------------------------- review fixes: EditPatch accepts any Partial<Rect> (constrain#14)

declare const editable: WindowManager;
const anyPartialRect: Partial<Rect> = { x: 1, height: 3 };
editable.edit("a", anyPartialRect);
editable.edit("a", { x: "center", width: 4 });
const asEdit: EditPatch = anyPartialRect;
void asEdit;
// @ts-expect-error a size is never "center"
editable.edit("a", { width: "center" });

// ---------------------------------------------------------------- the shared geometry contract

const label: CoordinateSpace = { name: "stage", units: "px", origin: "top-left", yAxis: "down" };
const custom: CoordinateSpace = { name: "scene", units: "m", origin: "bottom-left", yAxis: "up" };
void label;
void custom;
// @ts-expect-error yAxis is "down" or "up"
const badAxis: CoordinateSpace = { name: "s", units: "px", origin: "center", yAxis: "sideways" };
void badAxis;
const named: CoordinateSpaceName = "desktop";
void named;
// @ts-expect-error `world` was renamed `desktop`
const oldName: CoordinateSpaceName = "world";
void oldName;
const shared = resolvePlacement({ x: 1, y: 2, width: 3, height: 4 });
if (shared.ok) {
  const where: CoordinateSpace | undefined = shared.space;
  void where;
} else {
  // @ts-expect-error `available` was renamed `ok`
  shared.available;
}
