/**
 * The annotation overlay: transient marks on the stage (alignment guides, distances, group outlines, preview
 * rectangles, invalid placements, interactive handles) that are neither part of the layout tree nor inside any
 * window's surface.
 *
 * One layer element is appended to `root` (the same host the renderer and `attachInput` use), absolutely
 * positioned over it and ignored by hit testing. So it is **aligned for free** with anything that moves or scales
 * the stage (a transformed world element, a resized root, `config.bounds: "none"`): its coordinates are stage
 * units, the units of `wm.rect` and `measure()`. Decoration is `pointer-events: none` and `aria-hidden`, can never
 * take focus or intercept a click; only a `handle` is interactive (focusable, labelled, keyboard operable).
 *
 * Geometry is physical (min-corner `Rect`, left origin) in the stage space, or in another `CoordinateSpace`
 * (`space: "viewport" | "desktop"`, converted through `spaces`), or logical (`logical: true`: `x` measured from the
 * inline-start edge, mirrored under `rtl`). Annotations can follow a window (`{ window: id }`): they are re-resolved
 * when the state changes or the root resizes, and removed with the window.
 *
 * Nothing here knows about Constrain or any other consumer.
 */
import { makeDisposable } from "../lifecycle.mjs";
import { blockedWindows } from "../state/queries.mjs";
import { mirrorInline } from "../geometry/space.mjs";
import { union } from "../geometry/rect.mjs";
import { createFrameScheduler } from "./scheduler.mjs";
import { pageDirection } from "./direction.mjs";

/** The annotation kinds the layer draws itself; any other `kind` is drawn only by the `render` hook. */
export const OVERLAY_KINDS = Object.freeze(["guide", "distance", "outline", "preview", "invalid", "handle"]);

const DEFAULT_Z = "2147482000"; // beneath the drag overlay (2147483000), above every window

const COLORS = {
  line: "var(--wa-overlay-line, var(--wa-zone-line, #3b82f6))",
  fill: "var(--wa-overlay-fill, var(--wa-zone-fill, rgba(59, 130, 246, 0.16)))",
  invalid: "var(--wa-overlay-invalid, #dc2626)",
  invalidFill: "var(--wa-overlay-invalid-fill, rgba(220, 38, 38, 0.14))",
};

const finite = (value) => typeof value === "number" && Number.isFinite(value);
const isRect = (value) => value && finite(value.x) && finite(value.y) && finite(value.width) && finite(value.height);
const isPoint = (value) => value && finite(value.x) && finite(value.y);
const px = (value) => `${Math.round(value * 1000) / 1000}px`;
const setStyles = (element, styles) => {
  for (const [prop, value] of Object.entries(styles)) element.style.setProperty(prop, value);
};
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

const checkAnnotation = (a) => {
  if (!plain(a)) throw new TypeError("An annotation is an object: { id?, kind, ... }.");
  if (typeof a.kind !== "string" || a.kind === "") throw new TypeError("An annotation needs a `kind` (guide, distance, outline, preview, invalid, handle, or your own).");
  if (a.id !== undefined && (typeof a.id !== "string" || a.id === "")) throw new TypeError("An annotation `id` is a non-empty string.");
  if (a.kind === "handle" && (typeof a.label !== "string" || a.label === "")) throw new TypeError('A "handle" is interactive and needs an accessible `label`.');
  if (a.kind === "guide" && a.axis !== "x" && a.axis !== "y") throw new TypeError('A "guide" needs `axis: "x" | "y"` and `at`.');
  if (a.windows !== undefined && !(Array.isArray(a.windows) && a.windows.every((id) => typeof id === "string"))) throw new TypeError("`windows` is an array of window ids.");
};

/**
 * @param {object} options
 * @param {Element} options.root the stage host (the renderer's and `attachInput`'s root); the layer is appended to it
 * @param {object} [options.wm] enables `{ window }` references, removal with a window, `wm.rect` and the stage direction
 * @param {() => Record<string, object>} [options.measure] a source of realized rects (`renderer.measure`) when there is no `wm`
 * @param {{ toStage(x: number, y: number): { x: number, y: number } }} [options.coordinates] the stage's transform hook (pointer positions of handles)
 * @param {{ convertRect(rect: object, from: string, to: string, options?: object): object }} [options.spaces] `createCoordinateSpaces(...)`, for annotations in another space
 * @param {string} [options.output] which output's space conversions use
 * @param {(annotation: object, context: object) => Node | false | null | undefined | void} [options.render] the renderer hook
 * @param {(task: () => void) => unknown} [options.schedule] coalesces geometry refreshes (default: one per frame)
 * @param {string} [options.zIndex]
 */
export const createOverlay = ({ root, wm, measure, coordinates, spaces, output, document: doc = root?.ownerDocument, render, schedule, zIndex = DEFAULT_Z } = {}) => {
  if (!root || typeof root.appendChild !== "function") throw new TypeError("createOverlay({ root }): root must be an element.");
  if (render !== undefined && typeof render !== "function") throw new TypeError("createOverlay: `render` must be a function.");
  const view = doc.defaultView;
  const defer = schedule ?? createFrameScheduler();
  const entries = new Map(); // id → { annotation, element, session, cleanup, geometry, label }
  let seq = 0;
  let sessionSeq = 0; // a session's unique number: two sessions may share a name
  const adapters = new Set(); // gesturePreview adapters, released with the overlay
  let disposedFlag = false;

  const layer = doc.createElement("div");
  layer.setAttribute("data-wm-overlay-layer", "");
  setStyles(layer, { position: "absolute", inset: "0", "pointer-events": "none", "z-index": zIndex, overflow: "visible" });
  // The root becomes the layer's containing block when it is not positioned already; dispose puts its own style back.
  let restorePosition = null;
  if (view?.getComputedStyle && view.getComputedStyle(root).position === "static") {
    const inline = root.style.getPropertyValue("position");
    const priority = root.style.getPropertyPriority?.("position") ?? "";
    root.style.setProperty("position", "relative");
    restorePosition = () => (inline === "" ? root.style.removeProperty("position") : root.style.setProperty("position", inline, priority));
  }
  root.appendChild(layer);

  // ------------------------------------------------------------ geometry
  const direction = () => wm?.getState?.().config?.direction ?? pageDirection(root) ?? "ltr";
  const stageSize = () => ({ width: root.offsetWidth ?? root.clientWidth ?? 0, height: root.offsetHeight ?? root.clientHeight ?? 0 });
  // Set while an annotation is painted when its geometry function asked for a window that is gone.
  let sawClosed = false;
  const realized = (id) => {
    if (wm?.getState && !Object.hasOwn(wm.getState().windows, id)) {
      sawClosed = true;
      return undefined;
    }
    if (wm?.rect) {
      const found = wm.rect(id);
      return found?.ok ? found.rect : undefined;
    }
    return measure?.()?.[id];
  };
  /** A rect value (a rect, `{ window }`, or a function) as a stage-space physical rect, or `undefined` while it cannot be known. */
  const resolveRect = (value, annotation) => {
    let rect = typeof value === "function" ? value({ stage: stageSize(), rect: realized, direction: direction() }) : value;
    if (rect && typeof rect.window === "string") rect = realized(rect.window);
    if (!isRect(rect)) return undefined;
    rect = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    if (annotation.space !== undefined && annotation.space !== "stage") {
      if (!spaces) throw new TypeError(`An annotation in the "${annotation.space}" space needs createOverlay({ spaces }).`);
      rect = spaces.convertRect(rect, annotation.space, "stage", { output });
    }
    return annotation.logical ? mirrorInline(rect, stageSize(), direction()) : rect;
  };
  const resolvePoint = (point, annotation) => {
    const rect = resolveRect(typeof point === "function" ? (ctx) => ({ ...point(ctx), width: 0, height: 0 }) : { ...point, width: 0, height: 0 }, annotation);
    return rect && { x: rect.x, y: rect.y };
  };

  /** The box an annotation occupies, plus what its drawing needs, or `undefined` when it cannot be placed now. */
  const geometryOf = (a) => {
    switch (a.kind) {
      case "guide": {
        const stage = stageSize();
        const at = typeof a.at === "function" ? a.at() : a.at;
        if (!finite(at)) return undefined;
        const [from, to] = [a.from ?? 0, a.to ?? (a.axis === "x" ? stage.height : stage.width)];
        // A logical guide sits at an inline offset, so it mirrors like a rect of no width.
        const point = a.axis === "x" && a.logical ? mirrorInline({ x: at, y: 0, width: 0, height: 0 }, stage, direction()).x : at;
        return a.axis === "x" ? { x: point, y: from, width: 0, height: to - from } : { x: from, y: point, width: to - from, height: 0 };
      }
      case "distance": {
        const p = resolvePoint(a.a, a);
        const q = resolvePoint(a.b, a);
        if (!p || !q) return undefined;
        const length = Math.hypot(q.x - p.x, q.y - p.y);
        return { x: p.x, y: p.y, width: length, height: 0, angle: (Math.atan2(q.y - p.y, q.x - p.x) * 180) / Math.PI, length };
      }
      case "outline": {
        const parts = (a.rects ?? [a.rect]).map((r) => resolveRect(r, a)).filter(Boolean);
        return parts.length ? parts.reduce((all, r) => union(all, r)) : undefined;
      }
      case "handle": {
        if (a.rect) return resolveRect(a.rect, a);
        const p = resolvePoint(a.point, a);
        // `size` is in screen pixels unless `sizeSpace: "stage"`, so a handle stays grabbable in a zoomed-out stage.
        const zoom = a.sizeSpace === "stage" ? 1 : coordinates?.scale?.() || 1;
        const size = (a.size ?? 14) / zoom;
        return p && { x: p.x - size / 2, y: p.y - size / 2, width: size, height: size };
      }
      default:
        return resolveRect(a.rect, a);
    }
  };

  // ------------------------------------------------------------ drawing
  // Styles `paint` sets, cleared before each repaint so an update never keeps a stale decoration.
  const ALL_STYLE = ["background", "outline", "outline-offset", "border", "border-left", "border-top", "border-radius", "transform", "transform-origin", "cursor", "touch-action"];

  const decorate = (element, a, box) => {
    const line = a.kind === "invalid" ? COLORS.invalid : COLORS.line;
    switch (a.kind) {
      case "guide":
        setStyles(element, a.axis === "x" ? { "border-left": `1px ${a.style ?? "dashed"} ${line}` } : { "border-top": `1px ${a.style ?? "dashed"} ${line}` });
        break;
      case "distance":
        setStyles(element, { "border-top": `1px solid ${line}`, "transform-origin": "0 0", transform: `rotate(${box.angle}deg)` });
        break;
      case "outline":
        setStyles(element, { outline: `1px dashed ${line}`, "outline-offset": "2px", "border-radius": "var(--wa-radius-md, 6px)" });
        break;
      case "preview":
        setStyles(element, { background: COLORS.fill, outline: `1px solid ${line}`, "outline-offset": "-1px", "border-radius": "var(--wa-radius-md, 6px)" });
        break;
      case "invalid":
        setStyles(element, {
          background: `repeating-linear-gradient(135deg, ${COLORS.invalidFill} 0 6px, transparent 6px 12px)`,
          outline: `1px solid ${COLORS.invalid}`,
          "outline-offset": "-1px",
          "border-radius": "var(--wa-radius-md, 6px)",
        });
        break;
      case "handle":
        setStyles(element, {
          background: "var(--wa-overlay-handle, #fff)",
          border: `2px solid ${line}`,
          "border-radius": "50%",
          "box-sizing": "border-box",
          cursor: a.cursor ?? "pointer",
          "touch-action": "none",
        });
        break;
      default:
        break;
    }
  };

  /** The text drawn beside a decoration: `label: true` on a distance or guide is its length in stage units. */
  const labelText = (a, box) => (a.label === undefined ? undefined : a.label === true ? `${Math.round(box.length ?? Math.max(box.width, box.height))}` : String(a.label));

  const paint = (entry) => {
    const a = entry.annotation;
    const element = entry.element;
    sawClosed = false;
    const box = geometryOf(a);
    if (sawClosed) {
      // A function that reads a window that has closed can no longer be drawn: it goes with the window.
      drop(entry);
      return;
    }
    entry.geometry = box;
    if (!box) {
      element.style.setProperty("display", "none");
      element.setAttribute("data-wm-unresolved", "");
      return;
    }
    element.removeAttribute("data-wm-unresolved");
    entry.cleanup?.();
    entry.cleanup = undefined;
    element.replaceChildren?.();
    for (const prop of ALL_STYLE) element.style.removeProperty(prop);
    setStyles(element, { display: "block", position: "absolute", left: px(box.x), top: px(box.y), width: px(box.width), height: px(box.height), "box-sizing": "border-box", "pointer-events": a.kind === "handle" ? "auto" : "none" });
    element.setAttribute("data-kind", a.kind);
    entry.inert = inertNow(a);
    if (a.kind === "handle") {
      if (entry.inert) {
        element.setAttribute("inert", "");
        element.setAttribute("aria-disabled", "true");
        element.setAttribute("tabindex", "-1");
        element.style.setProperty("pointer-events", "none");
      } else {
        element.removeAttribute("inert");
        element.removeAttribute("aria-disabled");
        element.setAttribute("tabindex", "0");
      }
    }
    if (a.data !== undefined) element.setAttribute("data-wm-data", typeof a.data === "string" ? a.data : JSON.stringify(a.data));
    decorate(element, a, box);
    const text = labelText(a, box);
    if (text !== undefined && a.kind !== "handle") {
      const tag = doc.createElement("span");
      tag.setAttribute("data-wm-annotation-label", "");
      tag.textContent = text;
      setStyles(tag, {
        position: "absolute",
        left: "50%",
        top: "0",
        transform: "translate(-50%, -100%)",
        padding: "0 4px",
        font: "11px/1.4 var(--wa-font, system-ui, sans-serif)",
        color: a.kind === "invalid" ? COLORS.invalid : COLORS.line,
        background: "var(--wa-color-bg, #fff)",
        "border-radius": "3px",
        "white-space": "nowrap",
      });
      element.appendChild(tag);
    }
    if (render) {
      const custom = render(a, { element, box: { x: box.x, y: box.y, width: box.width, height: box.height }, document: doc, interactive: a.kind === "handle" });
      if (custom === false) element.style.setProperty("display", "none");
      else if (custom && typeof custom === "object" && "nodeType" in custom) {
        element.replaceChildren?.();
        for (const prop of ["background", "outline", "border", "border-left", "border-top", "transform"]) element.style.removeProperty(prop);
        element.setAttribute("data-wm-custom", "");
        element.appendChild(custom);
      }
    }
  };
  /** A handle is inert while a modal blocks the windows it sits over (a handle on a window that is not blocked stays usable). */
  const inertNow = (a) => {
    if (a.kind !== "handle" || !wm?.getState) return false;
    const state = wm.getState();
    const blocked = new Set(blockedWindows(state));
    if (blocked.size === 0) return false;
    const named = linked(a);
    return named.length === 0 ? true : named.every((id) => blocked.has(id));
  };

  const KEY_STEP = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const wire = (entry) => {
    const element = entry.element;
    if (entry.annotation.kind !== "handle") return;
    const point = (event) => {
      if (coordinates?.toStage) return coordinates.toStage(event.clientX, event.clientY);
      const r = root.getBoundingClientRect();
      return { x: event.clientX - r.left - (root.clientLeft ?? 0), y: event.clientY - r.top - (root.clientTop ?? 0) };
    };
    // The drag lives on the entry, not in this closure: a handler that updates the handle repaints and re-wires it mid-drag.
    const emit = (phase, event, here) => {
      const { drag } = entry;
      drag.last = here;
      entry.annotation.onDrag?.({ phase, point: here, dx: here.x - drag.from.x, dy: here.y - drag.from.y, event, id: entry.id, source: drag.keyboard ? "keyboard" : "pointer" });
    };
    const down = (event) => {
      if (entry.inert || (event.button !== undefined && event.button !== 0)) return;
      if (typeof entry.annotation.onDrag !== "function") return;
      entry.drag = { id: event.pointerId, from: point(event), x: event.clientX, y: event.clientY, moved: false };
      element.setPointerCapture?.(event.pointerId);
      emit("start", event, entry.drag.from);
    };
    const move = (event) => {
      const drag = entry.drag;
      if (!drag || drag.keyboard || event.pointerId !== drag.id) return;
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 3) drag.moved = true;
      emit("move", event, point(event));
    };
    const finish = (phase) => (event) => {
      const drag = entry.drag;
      if (!drag || drag.keyboard || event.pointerId !== drag.id) return;
      emit(phase, event, point(event));
      entry.drag = null;
      // The click that ends a drag is not an activation.
      entry.swallowClick = drag.moved && phase === "end";
    };
    const up = finish("end");
    const cancel = finish("cancel");
    const click = (event) => {
      if (entry.swallowClick) {
        entry.swallowClick = false;
        return;
      }
      if (entry.inert) return;
      entry.annotation.onActivate?.(event, { id: entry.id });
    };
    // Keyboard dragging: an arrow starts it and moves by `step` (default 10 stage units; Shift: `bigStep`, default 50),
    // Enter or blur commits, Escape cancels. The keys a handle uses never reach the window keymaps behind it.
    const endKeyboard = (phase, event) => {
      const drag = entry.drag;
      if (!drag?.keyboard) return false;
      emit(phase, event, drag.last);
      entry.drag = null;
      return true;
    };
    const key = (event) => {
      if (entry.inert) return;
      const a = entry.annotation;
      const arrow = KEY_STEP[event.key];
      if (arrow && typeof a.onDrag === "function") {
        const geometry = entry.geometry;
        if (!entry.drag) {
          const from = geometry ? { x: geometry.x + geometry.width / 2, y: geometry.y + geometry.height / 2 } : { x: 0, y: 0 };
          entry.drag = { keyboard: true, from, last: from, moved: true };
          emit("start", event, from);
        }
        if (!entry.drag.keyboard) return;
        const step = event.shiftKey ? (a.bigStep ?? 50) : (a.step ?? 10);
        // `rtl` mirrors a logical handle's inline axis, as the stage does.
        const sign = a.logical && direction() === "rtl" ? -1 : 1;
        emit("move", event, { x: entry.drag.last.x + arrow[0] * step * sign, y: entry.drag.last.y + arrow[1] * step });
        event.preventDefault?.();
        event.stopPropagation?.();
        return;
      }
      if (event.key === "Escape" && entry.drag?.keyboard) {
        endKeyboard("cancel", event);
        event.preventDefault?.();
        event.stopPropagation?.();
        return;
      }
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault?.();
      event.stopPropagation?.();
      if (endKeyboard("end", event)) return;
      a.onActivate?.(event, { id: entry.id });
    };
    const blur = (event) => {
      endKeyboard("end", event);
    };
    const listeners = { pointerdown: down, pointermove: move, pointerup: up, pointercancel: cancel, lostpointercapture: cancel, click, keydown: key, blur };
    for (const [type, fn] of Object.entries(listeners)) element.addEventListener(type, fn);
    entry.unwire = () => {
      for (const [type, fn] of Object.entries(listeners)) element.removeEventListener(type, fn);
    };
  };

  const drop = (entry) => {
    // A handle that goes mid-drag ends the drag as a cancel: the caller's preview must not wait for an `end` that never comes.
    if (entry.drag) {
      const { drag } = entry;
      entry.drag = null;
      const here = drag.last ?? drag.from;
      entry.annotation.onDrag?.({ phase: "cancel", point: here, dx: here.x - drag.from.x, dy: here.y - drag.from.y, event: undefined, id: entry.id, source: drag.keyboard ? "keyboard" : "pointer" });
    }
    entry.cleanup?.();
    entry.unwire?.();
    entry.element.remove();
    entries.delete(entry.id);
  };

  // ------------------------------------------------------------ the public surface
  const handleFor = (entry) => {
    const handle = {
      get id() {
        return entry.id;
      },
      get kind() {
        return entry.annotation.kind;
      },
      get element() {
        return entry.element;
      },
      get closed() {
        return entries.get(entry.id) !== entry;
      },
      // A handle belongs to whoever drew the annotation, so its update speaks for the owner.
      update: (patch) => (entries.get(entry.id) === entry ? scope(entry.session).update(entry.id, patch) : undefined),
      remove: () => entries.get(entry.id) === entry && api.remove(entry.id),
    };
    return Object.freeze(handle);
  };

  const put = (annotation, session) => {
    if (disposedFlag) throw new TypeError("The overlay is disposed.");
    checkAnnotation(annotation);
    const id = annotation.id ?? `annotation-${++seq}`;
    const existing = entries.get(id);
    // An annotation belongs to whoever drew it: another session (or the overlay itself) cannot take it over by reusing its id.
    if (existing && existing.session !== session) {
      const owner = (e) => (e ? `${e.name ?? "a session"} (session ${e.uid})` : "the overlay");
      throw new TypeError(`Annotation "${id}" belongs to ${owner(existing.session)}; use another id (or remove it first with overlay.remove("${id}")).`);
    }
    if (existing && (existing.annotation.kind === "handle") !== (annotation.kind === "handle")) drop(existing);
    let entry = entries.get(id);
    if (entry) {
      entry.annotation = { ...annotation, id };
      entry.session = session;
    } else {
      const element = doc.createElement("div");
      element.setAttribute("data-wm-annotation", "");
      element.setAttribute("data-id", id);
      entry = { id, annotation: { ...annotation, id }, element, session };
      entries.set(id, entry);
      layer.appendChild(element);
    }
    entry.element.removeAttribute("role");
    entry.element.removeAttribute("tabindex");
    entry.element.removeAttribute("aria-label");
    if (annotation.kind !== "handle") entry.element.setAttribute("aria-hidden", "true");
    else {
      entry.element.removeAttribute("aria-hidden");
      entry.element.setAttribute("role", "button");
      entry.element.setAttribute("tabindex", "0");
      entry.element.setAttribute("aria-label", annotation.label);
    }
    paint(entry);
    if (entries.get(id) !== entry) return handleFor(entry); // it could not be drawn and went (a window it names is gone)
    // Wired once per element: its handlers read the entry's current annotation, so an update needs no re-wiring.
    if (!entry.unwire) wire(entry);
    return handleFor(entry);
  };

  const linked = (a) => [...(a.windows ?? []), ...(a.rect?.window ? [a.rect.window] : []), ...(a.rects ?? []).flatMap((r) => (r?.window ? [r.window] : []))];
  // Anything that can move without the annotation changing: it names a window or a function, lives in another space
  // (a scroll or a pan moves that space under it), is mirrored, or is a handle that a modal can make inert.
  const dynamic = (a) => linked(a).length > 0 || (a.space !== undefined && a.space !== "stage") || (a.kind === "handle" && Boolean(wm)) || typeof a.rect === "function" || (a.rects ?? []).some((r) => typeof r === "function") || typeof a.at === "function" || typeof a.a === "function" || typeof a.b === "function" || typeof a.point === "function" || a.kind === "guide" || a.kind === "outline" || a.logical === true;

  const refresh = () => {
    if (disposedFlag) return;
    for (const entry of entries.values()) if (dynamic(entry.annotation)) paint(entry);
  };
  const scheduled = () => {
    if (!disposedFlag) defer(refresh);
  };

  /** Annotations tied to a window that no longer exists go with it, at once (not on the next frame). */
  const pruneClosed = (state) => {
    for (const entry of [...entries.values()]) if (linked(entry.annotation).some((id) => !Object.hasOwn(state.windows, id))) drop(entry);
  };

  const unsubscribe = wm?.subscribe?.((state) => {
    pruneClosed(state);
    if (entries.size) scheduled();
  });
  const Observer = view?.ResizeObserver ?? globalThis.ResizeObserver;
  const observer = Observer ? new Observer(scheduled) : null;
  observer?.observe(root);
  // A viewport or desktop annotation moves when the page scrolls or the window resizes (a scroll in any ancestor too, so capture).
  view?.addEventListener?.("scroll", scheduled, true);
  view?.addEventListener?.("resize", scheduled);

  const scope = (session) => ({
    show: (annotation) => put(annotation, session),
    set(list) {
      if (!Array.isArray(list)) throw new TypeError("set(annotations) takes an array.");
      const ids = list.map((a) => put(a, session).id);
      for (const entry of [...entries.values()]) if (entry.session === session && !ids.includes(entry.id)) drop(entry);
      return ids;
    },
    clear: ({ kind } = {}) => {
      for (const entry of [...entries.values()]) if (entry.session === session && (kind === undefined || entry.annotation.kind === kind)) drop(entry);
    },
    /** Change one of this scope's own annotations in place; another owner's is refused, as `show` refuses it. */
    update(id, patch) {
      const entry = entries.get(id);
      if (!entry) return undefined;
      if (!plain(patch) || "id" in patch) throw new TypeError("update(id, patch): patch is an object without an id.");
      return put({ ...entry.annotation, ...patch }, session);
    },
  });

  const api = {
    /** The layer element (a child of `root`). */
    get element() {
      return layer;
    },
    /** Draw (or, for an existing `id`, replace) one annotation. Returns its handle. */
    show: (annotation) => put(annotation, undefined),
    /** Make the overlay's own annotations exactly `list` (keyed by `id`; ones without an id are always new). Sessions' annotations stay. */
    set: (list) => scope(undefined).set(list),
    /** Change one of the overlay's own annotations in place: `patch` is merged into it. A session's annotation is its own to change (`session.update`). Returns its handle, or `undefined` for an unknown id. */
    update: (id, patch) => scope(undefined).update(id, patch),
    remove(id) {
      const entry = entries.get(id);
      if (entry) drop(entry);
      return Boolean(entry);
    },
    has: (id) => entries.has(id),
    get: (id) => (entries.has(id) ? handleFor(entries.get(id)) : undefined),
    /** Remove every annotation (or those of one `kind`), sessions' included. */
    clear({ kind } = {}) {
      for (const entry of [...entries.values()]) if (kind === undefined || entry.annotation.kind === kind) drop(entry);
    },
    /** The annotations on screen: `{ id, kind, rect, session? }` (`rect` is the resolved box, or `null` while unresolved). */
    get annotations() {
      return [...entries.values()].map((e) => ({ id: e.id, kind: e.annotation.kind, rect: e.geometry ? { x: e.geometry.x, y: e.geometry.y, width: e.geometry.width, height: e.geometry.height } : null, ...(e.session ? { session: e.session.name } : {}) }));
    },
    /** Re-resolve every annotation that follows something (a window, a function, the stage size) now. */
    refresh,
    /**
     * A named group of annotations for one gesture. `commit()` and `cancel()` both clear it (a gesture ends either way;
     * the difference is the caller's). A disposed or ended session refuses further `show`/`set`.
     */
    session(name = `session-${++seq}`) {
      const session = { name, uid: ++sessionSeq, ended: false };
      const inner = scope(session);
      const live = (fn) => (...args) => {
        if (session.ended) throw new TypeError(`The overlay session "${name}" has ended.`);
        return fn(...args);
      };
      const end = () => {
        if (session.ended) return;
        session.ended = true;
        inner.clear();
      };
      return makeDisposable(
        {
          name,
          id: session.uid,
          show: live(inner.show),
          set: live(inner.set),
          update: live(inner.update),
          clear: inner.clear,
          commit: end,
          cancel: end,
          get ended() {
            return session.ended;
          },
        },
        end,
      );
    },
    /**
     * An `attachInput({ dragPreview })` function that draws what `build(context)` returns (an annotation or a list) while
     * a drag is live, and clears it when the drag ends, committed or cancelled. Giving `dragPreview` replaces the default ghost.
     */
    dragPreview(build) {
      if (typeof build !== "function") throw new TypeError("dragPreview(build): build must be a function.");
      // One session per drag (the adapter hands each drag its own `overlay` element), so two `attachInput`s, or two
      // drags in a row, never share one.
      const sessions = new WeakMap();
      const alone = {};
      return (context) => {
        const key = context.overlay ?? alone;
        if (context.phase === "end") {
          const session = sessions.get(key);
          if (context.intent || context.drop) session?.commit();
          else session?.cancel();
          sessions.delete(key);
          return;
        }
        let session = sessions.get(key);
        if (!session || session.ended) sessions.set(key, (session = api.session("drag")));
        const made = build(context);
        session.set(made == null ? [] : Array.isArray(made) ? made : [made]);
      };
    },
    /**
     * Draw what `build({ intent, command, state, events, id })` returns (an annotation or a list) for as long as a gesture
     * of `wm` is live: the commands the manager runs carry a gesture `intent` (`start`/`update` open and redraw, `commit`,
     * `cancel` and `restore` clear), so a preview clears on whatever ends the gesture, a move, a resize, a snap, a refused
     * commit's cancel, not only a drop-intent drag. `dragPreview` stays the hook for drop, snap and workspace intents. One
     * session per gesture id. Returns a disposable (also released with the overlay).
     */
    gesturePreview(build, { kinds } = {}) {
      if (typeof build !== "function") throw new TypeError("gesturePreview(build): build must be a function.");
      if (!wm?.subscribeGestures) throw new TypeError("gesturePreview needs createOverlay({ wm }).");
      const live = new Map();
      const end = (key, how) => {
        const session = live.get(key);
        live.delete(key);
        session?.[how]();
      };
      // Through the manager's gesture channel: a `commit` that changes nothing sends no state notification.
      const off = wm.subscribeGestures(({ intent, command, result }) => {
        if (disposedFlag || (kinds && !kinds.includes(intent.kind))) return;
        const key = intent.id ?? `${command.type}:${command.id}`;
        if (intent.phase === "commit") end(key, "commit");
        else if (intent.phase === "cancel" || intent.phase === "restore") end(key, "cancel");
        else if (intent.phase === "start" || intent.phase === "update") {
          let session = live.get(key);
          if (!session || session.ended) live.set(key, (session = api.session(`gesture-${key}`)));
          const made = build({ intent, command, state: wm.getState(), events: result.events, id: command.id });
          session.set(made == null ? [] : Array.isArray(made) ? made : [made]);
        }
      });
      const preview = makeDisposable({}, () => {
        adapters.delete(preview);
        off();
        for (const key of [...live.keys()]) end(key, "cancel");
      });
      adapters.add(preview);
      return preview;
    },
  };

  const overlay = makeDisposable(api, () => {
    disposedFlag = true;
    unsubscribe?.();
    observer?.disconnect();
    view?.removeEventListener?.("scroll", scheduled, true);
    view?.removeEventListener?.("resize", scheduled);
    for (const adapter of [...adapters]) adapter.dispose();
    for (const entry of [...entries.values()]) drop(entry);
    layer.remove();
    restorePosition?.();
  }, ["detach", "destroy"]);
  if (wm?.own) {
    try {
      wm.own(overlay);
    } catch {
      /* a manager that is already gone owns nothing */
    }
  }
  return overlay;
};
