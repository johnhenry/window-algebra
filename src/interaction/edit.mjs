/**
 * The geometry a programmatic interactive edit proposes (`wm.beginEdit`): pointer-style deltas or partial absolute
 * fields, shaped by the modifiers a pointer drag has (axis lock, aspect ratio, centered resize, opposite-edge
 * anchoring). Pure: no DOM, state or dispatch; the session feeds it the window's starting placement and size limits.
 *
 * Precedence, highest first (each line wins over the ones below it):
 *  1. the window's own size limits (`constraints`) and the geometry policy pipeline: they run after this proposal
 *     and are never overridden by it;
 *  2. axis lock: a locked dimension never changes, so an aspect ratio cannot change it either;
 *  3. aspect ratio: the dimension the pointer is not leading follows;
 *  4. centered resize: the window's center stays put (and a pointer delta counts twice: both edges move);
 *  5. opposite-edge anchoring (the default): the edge opposite the grabbed one stays put;
 *  6. explicit `x`/`y` of an absolute patch beat the positions derived by 4 and 5.
 * Bypassing the snap preferences (`bypass`) is not a modifier of this proposal: it skips preferences in the pipeline.
 */
import { constrainSize } from "../geometry/rect.mjs";

/** The two kinds of edit session. */
export const EDIT_KINDS = Object.freeze(["move", "resize"]);
/** The per-update modifiers. */
export const EDIT_MODIFIERS = Object.freeze(["axis", "aspect", "center", "bypass"]);

const FLIP = { e: "w", w: "e", ne: "nw", nw: "ne", se: "sw", sw: "se" };
const finite = (value) => typeof value === "number" && Number.isFinite(value);
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** The reason a modifier value is not usable, or `undefined`. */
export const modifierProblem = (key, value) => {
  if (value === undefined) return undefined;
  if (key === "axis") return value === "x" || value === "y" || value === null ? undefined : 'axis is "x", "y" or null';
  if (key === "aspect") return value === true || value === false || value === null || (finite(value) && value > 0) ? undefined : "aspect is true (keep the starting ratio), a positive width / height number, or false";
  if (key === "center") return typeof value === "boolean" ? undefined : "center is a boolean";
  if (key === "bypass") return value === true || value === false || (Array.isArray(value) && value.every((name) => typeof name === "string")) ? undefined : "bypass is true, false or an array of policy names";
  return `unknown modifier "${key}"`;
};

/** A proposal that cannot be computed: carries the stable rejection reason. */
const fail = (reason, detail) => ({ ok: false, reason, detail });

/**
 * @param {object} input
 * @param {"move"|"resize"} input.kind
 * @param {string} [input.edge] the grabbed edge or corner, physical ("se" by default); resize only
 * @param {"ltr"|"rtl"} [input.direction]
 * @param {Partial<{x:number|string,y:number|string,width:number,height:number}>} input.origin the placement the edit began from
 * @param {object} input.raw the request: `{ delta: { dx, dy } }` (pointer displacement since the start, physical) or `{ fields }` (absolute, partial)
 * @param {object} [input.constraints] the window's size limits
 * @param {{ axis?: "x"|"y"|null, aspect?: boolean|number|null, center?: boolean }} [input.modifiers]
 * @returns {{ ok: true, patch: object } | { ok: false, reason: string, detail?: object }}
 */
export const proposeEdit = ({ kind, edge = "se", direction = "ltr", origin, raw, constraints, modifiers = {} }) => {
  const rtl = direction === "rtl";
  const { axis = null, aspect = null, center = false } = modifiers;
  const need = (field) => (finite(origin?.[field]) ? origin[field] : undefined);
  const missing = (...fields) => {
    const field = fields.find((name) => need(name) === undefined);
    return field === undefined ? null : fail("invalid-geometry", { field, reason: "the placement has no number for it (a delta, an aspect ratio or a centered resize needs one)" });
  };
  const explicit = raw.fields ?? {};
  const patch = {};

  if (kind === "move") {
    let x = explicit.x;
    let y = explicit.y;
    if (raw.delta) {
      const wrong = missing("x", "y");
      if (wrong) return wrong;
      // `dx` is physical (positive moves the window right on screen); `x` is measured from the inline-start edge.
      x = origin.x + (rtl ? -raw.delta.dx : raw.delta.dx);
      y = origin.y + raw.delta.dy;
    }
    // A locked axis holds the starting value (an absolute patch may only name the free one).
    if (axis === "x") y = origin?.y;
    if (axis === "y") x = origin?.x;
    if (x !== undefined) patch.x = x;
    if (y !== undefined) patch.y = y;
    return { ok: true, patch };
  }

  // ---- resize. Everything is in placement coordinates (x from inline-start), so the physical edge is flipped under rtl.
  const grabbed = rtl ? (FLIP[edge] ?? edge) : edge;
  const factor = center ? 2 : 1;
  let width;
  let height;
  if (raw.delta) {
    const wrong = missing("width", "height");
    if (wrong) return wrong;
    const dx = rtl ? -raw.delta.dx : raw.delta.dx;
    const dy = raw.delta.dy;
    width = origin.width + (grabbed.includes("e") ? dx : grabbed.includes("w") ? -dx : 0) * factor;
    height = origin.height + (grabbed.includes("s") ? dy : grabbed.includes("n") ? -dy : 0) * factor;
  } else {
    width = explicit.width ?? origin?.width;
    height = explicit.height ?? origin?.height;
  }
  const sized = (field) => finite(origin?.[field]);
  // 2. axis lock
  if (axis === "x" && sized("height")) height = origin.height;
  if (axis === "y" && sized("width")) width = origin.width;
  // 3. aspect ratio (not with an axis lock: the locked dimension cannot move)
  let lead;
  if (aspect !== null && aspect !== false && axis === null) {
    const wrong = aspect === true ? missing("width", "height") : null;
    if (wrong) return wrong;
    const ratio = aspect === true ? origin.width / origin.height : aspect;
    if (finite(width) && finite(height) && ratio > 0) {
      const horizontal = grabbed === "e" || grabbed === "w";
      const vertical = grabbed === "n" || grabbed === "s";
      const widthLeads = horizontal || (!vertical && Math.abs(width / (origin.width || 1) - 1) >= Math.abs(height / (origin.height || 1) - 1));
      lead = widthLeads ? "width" : "height";
      if (widthLeads) height = width / ratio;
      else width = height * ratio;
    }
  }
  if (finite(width)) width = Math.max(0, width);
  if (finite(height)) height = Math.max(0, height);
  // 1. size limits come first for positions: the anchored edge must stay put at the size the window will really have
  //    (the window enforces them again on its own, so this only keeps anchoring and centering exact).
  if (finite(width) && finite(height) && constraints) ({ width, height } = constrainSize({ width, height }, constraints, { preserve: lead }));
  if (finite(width)) patch.width = width;
  if (finite(height)) patch.height = height;
  // 4. centered resize, else 5. opposite-edge anchoring: where the window's position goes.
  const place = (field, size, startSize, lowSide) => {
    const start = need(field);
    if (start === undefined || !finite(size) || !finite(startSize)) return undefined;
    if (center) return start - (size - startSize) / 2;
    return grabbed.includes(lowSide) ? start + (startSize - size) : start;
  };
  const x = place("x", width, origin?.width, "w");
  const y = place("y", height, origin?.height, "n");
  // 6. explicit x/y of an absolute patch win over the derived ones.
  if (explicit.x !== undefined) patch.x = explicit.x;
  else if (x !== undefined) patch.x = x;
  if (explicit.y !== undefined) patch.y = explicit.y;
  else if (y !== undefined) patch.y = y;
  return { ok: true, patch };
};
