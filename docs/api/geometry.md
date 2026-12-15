# Geometry and interaction

[API reference](./README.md) › Geometry and interaction

Pure geometry: rects in, rects out. Nothing here knows about the DOM or dispatches commands. The browser adapter measures, calls these, and turns the answers into commands. Sources: `src/geometry/rect.mjs` (the `geometry` namespace), `src/geometry/positioner.mjs`, `src/interaction/drag.mjs`, `src/interaction/snap.mjs`.

A rect is `{ x, y, width, height }` with `width, height >= 0`, where `(x, y)` is the **minimum-coordinate corner in the rect's own space** (the top-left corner in window-algebra's Y-down spaces; a Y-up space such as an ecmanim scene would have it at the bottom-left); a point is `{ x, y }`; a size is `{ width, height }`. The types are generic with numeric defaults, matching Constrain: `Point<T = number>`, `Size<T = number>`, `Rect<T = number>` (`Rect<T>` extends both), plus `Insets<T = number>` (`top`, `right`, `bottom`, `left`). A numeric `Rect` is always a **resolved** rectangle. A window's **requested** `Placement` is the broader `Point<Coordinate> & Size` (its `x`/`y` may be `"center"` or a CSS length), and the commands take the narrower `number | "center"`. Resize patches are `Partial<Size>` and geometry edits `Partial<Rect>`.

## Contents

- [The `geometry` namespace](#the-geometry-namespace)
- [Requested placement and resolved rectangle](#requested-placement-and-resolved-rectangle)
- [Physical and logical edges](#physical-and-logical-edges)
- [Coordinate spaces](#coordinate-spaces)
- [Size hints: `constrainSize` and `sizeToCells`](#size-hints)
- [positionPopup](#positionpopupanchorrect-popupsize-stage-options)
- [Move, resize and ratio gestures](#move-resize-and-ratio-gestures)
- [Snap zones and magnetism](#snap-zones-and-magnetism)

## The `geometry` namespace

```js
// runnable
import { geometry } from "@johnhenry/window-algebra";

const a = { x: 0, y: 0, width: 100, height: 100 };
const b = { x: 50, y: 50, width: 100, height: 100 };
console.log(geometry.intersects(a, b)); // true
```

| Function | Returns |
| --- | --- |
| `rect(x = 0, y = 0, width = 0, height = 0)` | A rect. |
| `right(r)`, `bottom(r)` | `x + width`, `y + height`. |
| `center(r)` | The centre point. |
| `contains(r, point)` | Whether the point is inside (left/top inclusive, right/bottom exclusive). |
| `intersects(a, b)` | Whether two rects overlap with positive area. |
| `intersection(a, b)` | The overlap rect, or `null`. |
| `union(a, b)` | The bounding rect. |
| `inset(r, amount)` | Shrinks the rect (grows it for negative amounts). `amount` is a number or `{ top, right, bottom, left }`. Sizes never go below 0. |
| `constrainSize(size, constraints, { preserve }?)` | See [Size hints](#size-hints). |
| `sizeToCells(size, constraints)` | See [Size hints](#size-hints). |
| `clamp(r, container, { keepVisible }?)` | Keeps `r` inside `container` (shrinking it if it is larger). With `keepVisible: n`, only requires `n` px to stay visible horizontally and the top edge to stay inside (the usual rule for dragged windows). |
| `translate(r, dx, dy)` | Moves the rect. |
| `equalRects(a, b)` | Structural equality, `null`-safe. |

## Requested placement and resolved rectangle

A window's `placement` is what was **asked for**. It is stored regardless of mode, may hold `"center"` or a CSS length in `x`/`y`, and is honoured by `derive` only for floating windows. A numeric rectangle is something else: where the window **is**, and it is not always knowable without a browser. These functions keep the two apart and never guess. All are pure (no DOM reads, no clock) and exported from the root entry.

| Function | Returns |
| --- | --- |
| `placementOf(state, id)` | The requested `Placement`, or `undefined` for an unknown id. (`wm.placement(id)` is the same for the manager's state.) |
| `resolvePlacement(placement, stage?, { direction }?)` | A `ResolvedRect` for a placement: numbers, `"center"`, `"<n>px"` and `"<n>%"` resolve (a percentage is of the window's *own* width/height, because the renderer places it with CSS `translate`, not of the stage); `x` is mirrored against `stage.width` under `rtl`. |
| `windowGeometry(state, id, { measured?, stage?, stale? })` | A `ResolvedRect` for a window: a measurement if given, else its floating placement, else the reason there is none. (`wm.rect(id, { stage }?)` passes the renderer's `measure()` as `measured`, and `stale: true` while a render is still pending.) With `stale: true` the measurement is ignored and the result carries `stale: true`. |

A `ResolvedRect` is a discriminated union, so TypeScript will not let you read a rectangle that is not there:

```ts
type ResolvedRect =
  | { ok: true; rect: Rect; source: "measured" | "placement" | "stage"; space?: CoordinateSpace }
  | { ok: false; reason: GeometryUnavailableReason; category: "missing"; detail?: string };
```

`windowGeometry` answers in this order:

1. **`measured`** (the renderer's `measure()`, in stage units): `source: "measured"`. Preferred over everything except `not-shown` (a window nothing is mounted for has no rectangle, whatever a leftover measurement says); it is the only exact answer for anything CSS laid out. Not used when `stale` (see above).
2. A **floating** window's `placement` resolved against `stage`: `source: "placement"`.
3. A **maximized or fullscreen** window: the stage rectangle (needs `stage`): `source: "stage"`.
4. Otherwise `{ ok: false, reason, category: "missing" }` (a query failure, so no `outcome`; the geometry is not there to report, which is not a refusal, so every reason below is `missing`):

| `reason` | Meaning | What to do |
| --- | --- | --- |
| `unknown-window` | No window has this id. | |
| `not-shown` | Minimized, popped out, on a workspace that is not showing, or hidden in the scratchpad: nothing is mounted. | Restore it, or read its `placement` as a request. |
| `tiled` | A tiled window's size is CSS's decision. | **Measure.** Pass `measured`, or use `wm.rect` with a renderer that has `measure()`. |
| `css-positioned` | A centred dialog or sheet, an anchored popover/menu/tooltip, or a notification: CSS places it. | Measure. |
| `css-placement` | The placement holds a CSS length the library cannot resolve (`calc()`, `vw`, `em`, ...) or a non-numeric size. | Measure. |
| `no-stage` | The answer needs the stage size (centering, `rtl`, maximize) and none was given. | Pass `stage: { width, height }`. |
| `foreign-reference` | (`wm.rect` only) A reference from another manager. | |

`GEOMETRY_UNAVAILABLE_REASONS` lists these seven reasons in this order (`unknown-window`, `not-shown`, `tiled`, `css-positioned`, `css-placement`, `no-stage`, `foreign-reference`), for a host that maps each to its own message.

So measurement is **required** for tiled windows, CSS-positioned roles and CSS lengths, and **optional** (but still preferred) for a floating window with numeric placement. Nothing here reads the DOM: the pure state operations (`update`, `derive`, `compile`, `windowGeometry`) stay DOM-free, and the browser adapter is what produces `measured`.

## Physical and logical edges

The library uses two vocabularies, and mixing them is the usual source of off-by-a-mirror bugs.

- **Physical**: `left`, `right`, `top`, `bottom`. What `measure()` and `getBoundingClientRect()` report: `x` is the distance from the **left** edge.
- **Logical**: `inline-start`, `inline-end`, `block-start`, `block-end`. What a placement means: `placement.x` is the distance from the **inline-start** edge, which is the left edge under `ltr` and the **right** edge under `rtl`. `y` is always from the top (`block-start`; vertical writing modes are not modelled).

| Function | Returns |
| --- | --- |
| `physicalEdge(logicalEdge, direction?)`, `logicalEdge(physicalEdge, direction?)` | The edge name in the other vocabulary (`physicalEdge("inline-start", "rtl")` is `"right"`). Inverses of each other. |
| `physicalEdges(rect)` | `{ left, right, top, bottom }`: the coordinates of the four sides. |
| `logicalEdges(rect, stage, direction?)` | `{ inlineStart, inlineEnd, blockStart, blockEnd }`: each an **inset** from the same-named edge of the stage. `inlineStart` equals the placement's `x`. |

`logicalEdges`, `mirrorInline`, `toLogicalRect` and `toPhysicalRect` need the stage size under `rtl` (the mirror is against its width): called with no stage they throw a `TypeError` that says so, instead of failing on `undefined.width`. Under `ltr` the stage is not read.
| `mirrorInline(rect, stage, direction?)` (`toLogicalRect`, `toPhysicalRect`) | The rect with `x` flipped between left-measured and inline-start-measured. The identity under `ltr`; its own inverse under `rtl`. |

```js
const placement = { x: 40, y: 50, width: 300, height: 200 };
const physical = resolvePlacement(placement, { width: 1000, height: 600 }, { direction: "rtl" }).rect;
physical;                                                  // { x: 660, y: 50, ... }: 40 from the right edge
logicalEdges(physical, stage, "rtl").inlineStart;          // 40
toLogicalRect(physical, stage, "rtl");                     // { x: 40, ... }: the placement again
```

The `move`, `resize` and `edit` methods and the commands never flip `x`: they speak logical coordinates.

## Coordinate spaces

Every space is described by the structural label `CoordinateSpace = { name: string; units: string; origin: "top-left" | "center" | string; yAxis: "down" | "up" }`, the same shape ecmanim and [Constrain](https://github.com/johnhenry/constrain) export (none imports another; the rectangle and space rules are in [the shared contract](https://github.com/johnhenry/constrain/blob/main/docs/shared-contract.md)). A resolved rectangle carries it as `space`; every rectangle here is in `STAGE_SPACE` (`{ name: "stage", units: "px", origin: "top-left", yAxis: "down" }`). No space name means something else in a sibling library: window-algebra has `stage`, `output`, `viewport` and `desktop` (`desktop` was `world` before 0.2.0), ecmanim `local`, `world`, `camera` and `frame`, Constrain `container`.

`COORDINATE_SPACES` is the list of the four space names, `["stage", "output", "viewport", "desktop"]`, and `createCoordinateSpaces({ outputs, output? })` converts points and rectangles between the four spaces a rectangle can be expressed in. All are physical (left-origin), and the transforms are a translation plus a **uniform scale** (the limit of the renderer's `coordinates` hook).

| Space | Origin and units |
| --- | --- |
| `stage` | The stage element's own CSS pixels, origin at its top-left. `placement` (after the `rtl` flip) and `measure()` are in stage units, also under a zoomed canvas (the `coordinates` option makes the adapters report stage units). |
| `output` | One output's stage. Every output has its own stage, so this is the same axes and units as `stage`; the name exists for calls that say which output they mean. |
| `viewport` | Client pixels (pointer events, `getBoundingClientRect`): `viewport = offset + scale * stage`. |
| `desktop` | One plane shared by every output (and by an application's pannable canvas): `desktop = origin + stage`, where `origin` is that output's position in the arrangement. |

```js
const spaces = createCoordinateSpaces({
  outputs: {
    left:  { desktop: { x: 0, y: 0 } },
    right: { desktop: { x: 1920, y: 0 }, viewport: { x: 10, y: 0, scale: 0.5 } },   // or a `coordinates` hook
  },
});
spaces.convert({ x: 100, y: 10 }, "stage", "desktop", { output: "right" });         // { x: 2020, y: 10 }
spaces.convert({ x: 100, y: 10 }, "stage", "viewport", { output: "right" });      // { x: 60, y: 5 }
spaces.convertRect(rect, "viewport", "stage", { output: "right" });               // sizes scale only across the viewport
```

`viewport` accepts `{ x, y, scale }` or the same `{ toStage(clientX, clientY), scale?() }` object you pass to `createDomRenderer` and `attachInput`. With several outputs a call must name its `output` (or `output` is set once in the options), otherwise it throws `TypeError`, as does an unknown space, an unknown output or a non-positive scale. Rotation and skew are not supported. Where each space comes from in the browser (a stage's box, a pan/zoom transform) is the application's to say; see the README's "Honest limitations".

## Size hints

ICCCM `WM_NORMAL_HINTS`-style constraints, stored in a window's `constraints`.

### `constrainSize(size, constraints?, { preserve }?)`

```js
constrainSize({ width, height }, {
  minWidth = 0, minHeight = 0, maxWidth = Infinity, maxHeight = Infinity,
  aspectRatio,                       // number (exact) or { min, max }, as width / height
  widthIncrement, heightIncrement,   // only base + n × increment is allowed
  baseWidth, baseHeight,             // default to minWidth / minHeight here
}, { preserve: "width" | "height" }) → { width, height }
```

The order is: clamp to min/max, apply the aspect ratio, re-clamp, snap to increments, re-clamp. `preserve` chooses which dimension the aspect-ratio adjustment holds fixed. By default it picks whichever change is smaller. It is used by `window/resize`, `window/detach`, `window/set-constraints`, rule-set constraints, and `updateResize` (which picks `preserve` from the dragged edge).

Note the base default: in `constrainSize` an omitted `baseWidth`/`baseHeight` defaults to `minWidth`/`minHeight`, while `sizeToCells` defaults it to 0. Set `baseWidth`/`baseHeight` explicitly when you use increments, so the two agree.

### `sizeToCells(size, constraints)`

Returns `{ cols, rows }` for a window with increments, for a live "80×24" readout, or `null` when neither increment is set. Each value is `round((size - base) / increment)` (`null` for an axis without an increment), with `base` defaulting to 0.

Tiled windows: `derive` applies min/max and an **exact** numeric `aspectRatio` as CSS. Ranges and increments are advisory, because CSS decides tiled sizes.

## `positionPopup(anchorRect, popupSize, stage, options?)`

Wayland `xdg_positioner`-style placement for anchored popups (menus, popovers, tooltips, side-anchored dialogs). This is the math the DOM renderer's JS anchor fallback runs, exposed so it can be tested and reused without a DOM.

```js
positionPopup(
  anchorRect,              // { x, y, width, height } in stage coordinates
  popupSize,               // { width, height }, the natural size
  stage,                   // { x = 0, y = 0, width, height }
  {
    side = "bottom",       // "top" | "bottom" | "left" | "right" (POPUP_SIDES)
    align = "center",      // "start" | "center" | "end" along the cross axis
    offset = 0,            // px between the anchor edge and the popup
    gravity = side,        // growth direction; must share side's axis or it falls back to side
    flip = [],             // axes allowed to flip to the opposite side/alignment
    slide = [],            // axes allowed to translate back into the stage
    resize = [],           // axes allowed to shrink to fit
  },
) → { x, y, width, height, side, align, gravity,
      flipped: { x, y }, slid: { x, y }, resized: { x, y }, constrained: { x, y } }
```

Each axis is handled independently, trying flip, then slide, then resize, and only the adjustments that axis opted into. The primary axis (that of `side`) flips `side` and `gravity` together. The cross axis flips `align` between `start` and `end` (never from `center`). A flip is taken only if it overflows less than the original. Resize keeps the edge nearest the anchor fixed. With all three lists empty the plain placement is returned, even if it overflows. The returned `side`/`align`/`gravity` are the values actually used, and the flag objects say what happened per axis.

`POPUP_SIDES` is `["top", "bottom", "left", "right"]`.

## Move, resize and ratio gestures

Pointer-agnostic: feed them positions from a mouse, touch, pen, a synthetic source, a remote peer or an agent.

| Export | Description |
| --- | --- |
| `createDrag({ origin, bounds })` | Starts a move: `{ kind: "move", origin, start }`. |
| `updateDrag(drag, pointer, { snap }?)` | The new `{ x, y }` for a pointer. With `snap: n`, it rounds to an `n`-px grid. |
| `EDGES` | `["n", "s", "e", "w", "ne", "nw", "se", "sw"]` |
| `createResize({ origin, bounds, edge = "se", constraints = {} })` | Starts a resize from an edge or corner. **Throws `TypeError`** for an unknown edge. |
| `updateResize(resize, pointer)` | The resulting `{ x, y, width, height }`, constrained by `constrainSize`. For a single-axis edge (`n`/`s` or `e`/`w`), `preserve` holds the dragged dimension, so an aspect ratio adjusts the other one. West and north edges keep the opposite edge fixed. |
| `updateRatio({ ratio, origin, total }, pointer, axis = "x")` | A split ratio after dragging a divider across `total` px, clamped to [0.05, 0.95]. |
| `createPinch({ points: [a, b], bounds, constraints = {}, minSize = PINCH_MIN_SIZE })` | Starts a two-finger resize: `{ kind: "pinch", start, centroid, distance, constraints }`. `PINCH_MIN_SIZE` is 48. |
| `updatePinch(pinch, [a, b])` | The resulting `{ x, y, width, height }`: size scales with the distance between the fingers (through `constrainSize`, so an aspect ratio holds), and the point of the window that started under the fingers' midpoint stays under it. |
| `swipeOf({ dx, dy, duration }, { distance = 48, dominance = 2, maxDuration = 700 }?)` | Classifies a finished stroke: `"left"`, `"right"`, `"up"`, `"down"` or `null` (too short, too slow or diagonal). |

## Snap zones and magnetism

Windows Snap, macOS tiling and window-manager magnetism, for **floating** windows. Tiled windows use `window/drop` instead. They are configured by [`config.snap`](./state.md#configuration-config) and applied by `attachInput`. The helpers take every rect, point and distance in one coordinate space; `attachInput` feeds them root-relative stage units and, on a zoomed stage ([`coordinates`](./browser.md#zoomed-and-unbounded-stages-a-canvas)), divides `threshold` and `magnet` by the zoom, so both stay constant in screen pixels. On an unbounded stage (`config.bounds: "none"`) it never asks for a zone and leaves the stage rect out of `others`. A released snap is one `window/resize { id, x, y, width, height }` carrying the drag's `gesture` token, so the whole gesture is one undo step. `constrainSize` still clamps it, so a zone never violates a window's constraints (the window may just not fill the whole zone).

| Export | Description |
| --- | --- |
| `SNAP_ZONES` | `["maximize", "left", "right", "bottom", "top-left", "top-right", "bottom-left", "bottom-right"]` |
| `snapZoneAt(stage, point, { edges = true, threshold = 16, zones = "halves-quarters" }?)` | The zone the pointer is near, or `null`. "Near" is within `threshold` px of a stage edge, on either side of it, so a pointer that overshoots slightly mid-drag still counts. A corner (near two edges) wins over an edge. The top edge means `maximize`. `zones: "halves"` never returns a corner, `"quarters"` never returns an edge, and `"off"`/`false` or `edges: false` always return `null`. |
| `snapZoneRect(stage, zone)` | The placement for a zone: the whole stage, a half or a quarter. It returns `null` for an unknown zone. |
| `magnetize(rect, others, { magnet = 8 }?)` | Magnetism for a **move**. The rect is translated so its left/right edges (and, independently, its top/bottom edges) snap onto the nearest matching edge among `others` within `magnet` px. Include the stage rect in `others` for the stage to attract; exclude the window being moved. `magnet: 0` disables it. |
| `magnetizeResize(rect, others, edge = "se", { magnet = 8 }?)` | Magnetism for a **resize**: only the dragged edge(s) snap. Width and height never go negative. |
