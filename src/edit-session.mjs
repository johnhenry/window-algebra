/**
 * Programmatic interactive edits (`wm.beginEdit`): a pointer-drag-shaped session for custom controls, keyboard resizing
 * and scripts, built from the same parts as a native gesture (docs/api/manager.md, "Edit sessions"):
 *
 * - every update is an ordinary `window/move` / `window/resize` carrying the session's gesture token and a gesture intent
 *   (`start`, `update`, `commit`, `cancel`), so the geometry policy pipeline, partial edits and history coalescing all apply;
 * - a session is one history step (labeled) and one log entry; a cancel puts the window and every window a policy moved
 *   along with it back in one command, and a session that ends where it began leaves no history step;
 * - one session at a time per manager; sessions end when committed, cancelled, disposed, superseded (undo, redo, `load`,
 *   `reset`) or when the target window is closed.
 *
 * It holds a handle on the manager (`host`), never a manager of its own. No DOM.
 */
import { reject } from "./state/outcome.mjs";
import { createGestureIntent, GESTURE_SOURCES, RESIZE_EDGES } from "./state/gesture.mjs";
import { inTiledBase } from "./state/queries.mjs";
import { edit as editOf } from "./state/outcome.mjs";
import { trackGesture, noteResult, restoreOf, unrestoredOf } from "./state/gesture-restore.mjs";
import { proposeEdit, EDIT_KINDS, EDIT_MODIFIERS, modifierProblem } from "./interaction/edit.mjs";
import { makeDisposable } from "./lifecycle.mjs";

const OPTIONS = ["kind", "edge", "label", "source", "magnet", ...EDIT_MODIFIERS];
const FIELDS = ["x", "y", "width", "height"];
const finite = (value) => typeof value === "number" && Number.isFinite(value);
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const pickDefined = (source, fields) => Object.fromEntries(fields.filter((field) => source?.[field] !== undefined).map((field) => [field, source[field]]));
const pickNumbers = (source, fields) => Object.fromEntries(fields.filter((field) => finite(source?.[field])).map((field) => [field, source[field]]));
const sameValue = (a, b) => FIELDS.every((field) => Object.is(a?.[field], b?.[field]));

/** Check an options object: programmer errors throw `TypeError`. Returns the normalized options. */
const readOptions = (options) => {
  if (options === undefined) options = {};
  if (!isObject(options)) throw new TypeError("wm.beginEdit(target, options): options must be an object.");
  for (const key of Object.keys(options)) if (!OPTIONS.includes(key)) throw new TypeError(`wm.beginEdit(): unknown option "${key}".`);
  const kind = options.kind ?? "move";
  if (!EDIT_KINDS.includes(kind)) throw new TypeError('wm.beginEdit(): kind is "move" or "resize".');
  if (options.edge !== undefined && (kind !== "resize" || !RESIZE_EDGES.includes(options.edge) || options.edge === "pinch")) {
    throw new TypeError(kind === "resize" ? 'wm.beginEdit(): edge is "n", "s", "e", "w", "ne", "nw", "se" or "sw".' : "wm.beginEdit(): edge belongs to a resize.");
  }
  const source = options.source ?? "programmatic";
  if (!GESTURE_SOURCES.includes(source)) throw new TypeError(`wm.beginEdit(): source is one of ${GESTURE_SOURCES.join(", ")}.`);
  if (options.label !== undefined && (typeof options.label !== "string" || !options.label.trim() || options.label.length > 128)) throw new TypeError("wm.beginEdit(): label is a string of 1 to 128 characters.");
  if (options.magnet !== undefined && !isObject(options.magnet)) throw new TypeError("wm.beginEdit(): magnet is { distance, targets }.");
  const modifiers = readModifiers("wm.beginEdit()", options, kind);
  return { kind, edge: options.edge ?? (kind === "resize" ? "se" : undefined), source, label: options.label, magnet: options.magnet, modifiers };
};

/** The modifiers in `source` (an options object or an update's second argument), validated for `kind`. */
const readModifiers = (what, source, kind, strict = what.startsWith("session.")) => {
  if (source === undefined) return {};
  if (!isObject(source)) throw new TypeError(`${what}: modifiers must be an object.`);
  const out = {};
  for (const key of Object.keys(source)) {
    if (!EDIT_MODIFIERS.includes(key)) {
      if (strict) throw new TypeError(`${what}: unknown modifier "${key}" (${EDIT_MODIFIERS.join(", ")}).`);
      continue;
    }
    const problem = modifierProblem(key, source[key]);
    if (problem) throw new TypeError(`${what}: ${problem}.`);
    if ((key === "aspect" || key === "center") && kind === "move" && source[key] !== undefined && source[key] !== false && source[key] !== null) throw new TypeError(`${what}: ${key} applies to a resize.`);
    if (source[key] !== undefined) out[key] = source[key];
  }
  return out;
};

/** An update's input: `{ dx?, dy? }` (pointer displacement since the start) or a partial `{ x?, y?, width?, height? }`. */
const readInput = (what, input, kind) => {
  if (!isObject(input)) throw new TypeError(`${what}: takes { dx, dy } or a partial { x, y, width, height }.`);
  const keys = Object.keys(input).filter((key) => input[key] !== undefined);
  const delta = keys.filter((key) => key === "dx" || key === "dy");
  const fields = keys.filter((key) => FIELDS.includes(key));
  const unknown = keys.filter((key) => !delta.includes(key) && !fields.includes(key));
  if (unknown.length) throw new TypeError(`${what}: unknown field "${unknown[0]}"; it takes { dx, dy } or some of { ${kind === "move" ? "x, y" : "x, y, width, height"} }.`);
  if (delta.length && fields.length) throw new TypeError(`${what}: give a pointer displacement ({ dx, dy }) or absolute fields, not both.`);
  if (kind === "move" && fields.some((key) => key === "width" || key === "height")) throw new TypeError(`${what}: a move session takes x and y (and dx, dy), not a size.`);
  return delta.length ? { delta: pickDefined(input, delta) } : { fields: pickDefined(input, fields) };
};

/**
 * @param {object} host what the manager gives it
 * @param {() => object} host.getState
 * @param {(command: object) => object} host.dispatch the manager's `dispatch`
 * @param {Map<string, string>} host.labels history labels by gesture token (read by the manager when it records a step)
 * @param {(token: string, mode: "commit"|"cancel") => void} host.settle make the session's history one step (commit) or none (cancel) once it ends
 * @param {(token: string) => void} host.ended a session ended: forget what the manager kept for it
 */
export const createEditSessions = (host) => {
  const open = new Set();
  // Session tokens count per manager, so a log never depends on what other managers did in the same process.
  let sequence = 0;

  const begin = (id, rawOptions) => {
    const options = readOptions(rawOptions);
    const state = host.getState();
    const refuse = (reason, detail) => rejectedSession(reject(state, { type: "edit/begin", id }, reason, undefined, detail === undefined ? {} : { detail }));
    if (typeof id !== "string" || id === "" || !Object.hasOwn(state.windows, id)) return refuse("unknown-window");
    if (open.size > 0) return refuse("edit-in-progress", { id: [...open][0].target });
    const win = state.windows[id];
    if (inTiledBase(state, win) || win.status !== "normal") return refuse("not-floating");
    return openSession(id, options, state, win);
  };

  const openSession = (target, options, before, win) => {
    const token = `edit-${++sequence}`;
    const { kind, edge, source, label, magnet } = options;
    const origin = pickDefined(win.placement, FIELDS);
    const direction = before.config?.direction === "rtl" ? "rtl" : "ltr";
    const track = trackGesture(before, target);
    let status = "open";
    let started = false;
    let updates = 0;
    let adjusted = false;
    let raw = { fields: {} };
    let lastEdits = [];
    let modifiers = options.modifiers;
    if (label !== undefined) host.labels.set(token, label);

    const intent = (phase) => createGestureIntent({ id: token, kind, phase, edge, origin, source, direction });
    const typeOf = () => (kind === "move" ? "window/move" : "window/resize");
    const bypassOf = (m) => (m.bypass === true || Array.isArray(m.bypass) ? { bypass: m.bypass } : {});
    const refuse = (reason, detail) => reject(host.getState(), { type: "edit/update", id: target }, reason, undefined, detail === undefined ? {} : { detail });
    const finish = (next) => {
      status = next;
      open.delete(session);
      host.labels.delete(token);
      host.ended(token);
    };
    const closedAnswer = () => refuse("edit-closed", { status });
    /** `null` while the target can still be edited; otherwise the rejection (a vanished target closes the session). */
    const targetProblem = () => {
      const state = host.getState();
      if (!Object.hasOwn(state.windows, target)) {
        if (status === "open") finish("target-removed");
        return refuse("unknown-window");
      }
      const win = state.windows[target];
      return inTiledBase(state, win) || win.status !== "normal" ? refuse("not-floating") : null;
    };

    /** The geometry this input proposes: `{ patch }`, or the rejection. */
    const propose = (input, given) => {
      const read = readInput("session.update(input)", input, kind);
      const per = readModifiers("session.update(input, modifiers)", given, kind);
      const state = host.getState();
      const win = state.windows[target];
      // Numbers, except that an absolute `x`/`y` may be a string (`"center"`, a CSS length): the command itself judges those.
      const bad = Object.entries(read.fields ?? read.delta).find(([key, value]) => !(finite(value) || (read.fields && (key === "x" || key === "y") && typeof value === "string")));
      if (bad) return { rejection: refuse("invalid-geometry", { field: bad[0] }) };
      if (read.delta) {
        const previous = raw.delta ?? {};
        raw = { delta: { dx: read.delta.dx ?? previous.dx ?? 0, dy: read.delta.dy ?? previous.dy ?? 0 } };
      } else {
        // An absolute patch after a delta continues from where the delta (without modifiers) put the window.
        const base = raw.delta ? (proposeEdit({ kind, edge, direction, origin, raw, constraints: win.constraints }).patch ?? {}) : raw.fields;
        raw = { fields: { ...base, ...read.fields } };
      }
      modifiers = { ...options.modifiers, ...per };
      const out = proposeEdit({ kind, edge, direction, origin, raw, constraints: win.constraints, modifiers });
      return out.ok ? { patch: out.patch } : { rejection: refuse(out.reason, out.detail) };
    };

    const send = (phase, fields) => {
      const command = { type: typeOf(), id: target, ...fields, gesture: token, intent: intent(phase), ...bypassOf(modifiers), ...(magnet ? { magnet } : {}) };
      const out = host.dispatch(command);
      noteResult(track, out);
      return out;
    };

    /** The put-back: phase `cancel` when the owner cancels, `restore` when it is for another reason (a commit that was refused). */
    const putBack = (phase = "cancel") => {
      const restore = restoreOf(track, host.getState());
      const fields = kind === "move" ? pickDefined(origin, ["x", "y"]) : pickDefined(origin, FIELDS);
      const out = host.dispatch({ type: typeOf(), id: target, ...fields, gesture: token, intent: intent(phase), ...(restore ? { restore } : {}) });
      return out;
    };

    const summary = (to) => ({ id: token, target, kind, label, from: { ...origin }, to: { ...pickDefined(to, FIELDS) }, updates, adjusted });

    const session = {
      ok: true,
      id: token,
      target,
      kind,
      edge,
      source,
      label,
      origin: Object.freeze({ ...origin }),
      get status() {
        return status;
      },
      get open() {
        return status === "open";
      },
      get closed() {
        return status !== "open";
      },
      get updates() {
        return updates;
      },

      /** Propose a new geometry; refused updates leave the session open. */
      update(input, given) {
        if (status !== "open") return closedAnswer();
        const gone = targetProblem();
        if (gone) return gone;
        const step = propose(input, given);
        if (step.rejection) return step.rejection;
        if (Object.keys(step.patch).length === 0) return { ok: true, outcome: "unchanged", state: host.getState(), events: [], effects: [], edits: [], proposal: {} };
        const out = send(started ? "update" : "start", step.patch);
        if (out.ok && out.outcome !== "unchanged") {
          started = true;
          updates += 1;
        }
        if (out.ok) {
          lastEdits = out.edits ?? [];
          adjusted = out.outcome === "adjusted" || adjusted;
        }
        return { ...out, proposal: step.patch };
      },

      /**
       * End the edit and keep it: one history step. With `input` it is the final proposal (one command); without it the
       * window's current geometry is committed (a policy may settle it, snap on release). A refused commit puts everything back.
       */
      commit(input, given) {
        if (status !== "open") return closedAnswer();
        const gone = targetProblem();
        if (gone) return gone;
        let fields;
        let proposal = {};
        if (input !== undefined) {
          const step = propose(input, given);
          if (step.rejection) return step.rejection;
          fields = proposal = step.patch;
        } else if (started) {
          const placement = host.getState().windows[target].placement;
          fields = kind === "move" ? pickDefined(placement, ["x", "y"]) : pickNumbers(placement, FIELDS);
        }
        if (fields === undefined || Object.keys(fields).length === 0) {
          host.settle(token, "commit");
          finish("committed");
          return { ok: true, outcome: "unchanged", state: host.getState(), events: [], effects: [], edits: [], proposal, summary: summary(host.getState().windows[target].placement) };
        }
        const out = send("commit", fields);
        if (!out.ok) {
          // The adapter's rule: a refused commit is a cancel, so the window does not stay where a requirement refuses it.
          const back = putBack("restore");
          host.settle(token, "cancel");
          finish("cancelled");
          return { ...out, cancelled: true, restored: back.ok };
        }
        if (out.outcome !== "unchanged") {
          started = true;
          updates += 1;
          lastEdits = out.edits ?? [];
          adjusted = out.outcome === "adjusted" || adjusted;
        }
        const to = host.getState().windows[target].placement;
        const changed = !sameValue(to, origin);
        host.settle(token, "commit");
        finish("committed");
        return { ...out, outcome: changed ? (adjusted ? "adjusted" : "applied") : "unchanged", edits: lastEdits.length ? lastEdits : out.edits, proposal, summary: summary(to) };
      },

      /**
       * End the edit and undo it: the window (and every window a policy moved with it) goes back, unrelated changes stay. A
       * companion that something else moved after the session did is left where it is and named in `unrestored`.
       */
      cancel() {
        if (status !== "open") return closedAnswer();
        return cancelNow("cancelled");
      },
    };
    /** Put everything back and end the session with `final` as its status (`cancelled`; `disposed` when the manager goes). */
    const cancelNow = (final) => {
      const state = host.getState();
      const nothing = { ok: true, outcome: "unchanged", state, events: [], effects: [], edits: [], unrestored: [] };
      if (!Object.hasOwn(state.windows, target)) {
        // The target is gone: nothing to put back (companions stay where they were moved; undo takes them back).
        finish(final === "cancelled" ? "target-removed" : final);
        return nothing;
      }
      if (!started) {
        finish(final);
        return nothing;
      }
      const unrestored = unrestoredOf(track, state);
      const out = putBack();
      host.settle(token, "cancel");
      finish(final);
      return { ...out, unrestored };
    };
    makeDisposable(session, () => {
      if (status === "open") session.cancel();
    });
    // `closed` says whether the session still takes edits (committed, cancelled and removed sessions are closed too), not only whether it was disposed.
    Object.defineProperty(session, "closed", { get: () => status !== "open", configurable: true, enumerable: false });
    /** End the session for `next` (a status); with `restore` its window is put back first. Not part of the public surface. */
    Object.defineProperty(session, "close", {
      enumerable: false,
      value: (next, { restore = false } = {}) => {
        if (status !== "open") return;
        if (restore && Object.hasOwn(host.getState().windows, target)) cancelNow(next);
        if (status === "open") finish(next);
      },
    });
    open.add(session);
    return session;
  };

  /** A session that never opened: it carries the rejection and answers every call with it. */
  const rejectedSession = (rejection) => {
    const answer = () => rejection;
    const session = { ...rejection, status: "rejected", open: false, closed: true, update: answer, commit: answer, cancel: answer };
    makeDisposable(session, () => {});
    Object.defineProperty(session, "closed", { value: true, configurable: true, enumerable: false });
    return session;
  };

  return {
    begin,
    /** A closed, rejected session for a refusal the manager decides (foreign reference, disposed). */
    refuse: (id, reason) => rejectedSession(reject(host.getState(), { type: "edit/begin", id }, reason)),
    /** End every open session: `restore` puts its window back first (manager disposal); otherwise the state is left as it is. */
    closeAll(status, options) {
      for (const session of [...open]) session.close(status, options);
    },
    /** Is `token` the gesture token of a session that is open? */
    owns: (token) => token != null && [...open].some((session) => session.id === token),
    /**
     * A geometry command that is not the session's own changed windows: a session whose target is among them is superseded
     * (its window is left as that command made it; nothing is put back).
     */
    noteForeign(command, out) {
      if (open.size === 0) return;
      const touched = new Set([command?.id, ...(out.edits ?? []).map((entry) => entry.id)]);
      for (const session of [...open]) if (command?.gesture !== session.id && touched.has(session.target)) session.close("superseded");
    },
    /** Notifications from the manager: a closed target ends its session. */
    noteEvents(events) {
      for (const event of events) {
        if (event.type !== "window/closed") continue;
        for (const session of [...open]) if (session.target === event.id) session.close("target-removed");
      }
    },
    get active() {
      return open.size;
    },
  };
};
