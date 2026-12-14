/**
 * What a floating gesture needs to be undone completely: the placements of every window when the gesture began, and
 * which windows a policy moved along with the one being dragged (its `companions`). A cancel (or a refused commit)
 * then puts all of them back in ONE command: the primary window's own fields plus `restore`, a map of id to the
 * placement to return to, so the log replays to exactly the state the live manager reached.
 *
 * Plain data, no DOM: the input adapters and programmatic edit sessions (`wm.beginEdit`) both use it.
 */

const FIELDS = ["x", "y", "width", "height"];

const copyPlacement = (placement) => Object.fromEntries(FIELDS.filter((field) => placement?.[field] !== undefined).map((field) => [field, placement[field]]));

/** Start tracking a gesture on window `id`: placements are snapshotted now, before anything moves. */
export const trackGesture = (state, id) => ({
  id,
  snapshot: Object.fromEntries(Object.entries(state.windows).map(([wid, win]) => [wid, copyPlacement(win.placement)])),
  touched: new Set(),
});

const moved = (a, b) => FIELDS.some((field) => !Object.is(a?.[field], b?.[field]));

/**
 * Note the windows a dispatched command's result says were moved along with the gesture's window, and where the gesture
 * left each one (read from the result's state), so a cancel can tell a companion it moved from one something else moved since.
 */
export const noteResult = (track, result) => {
  for (const id of result?.policies?.companions ?? []) {
    if (id === track.id) continue;
    track.touched.add(id);
    const win = result.state?.windows?.[id];
    if (win) (track.left ??= {})[id] = copyPlacement(win.placement);
  }
};

/** A companion the gesture touched that something else has moved since: where the gesture left it is known and it is not there now. */
const movedSince = (track, id, win) => track.left?.[id] !== undefined && moved(win.placement, track.left[id]);

/**
 * The `restore` map for a cancel: every companion the gesture touched that still exists and is not where it began, except one
 * that something else moved after the gesture left it (an unrelated change wins; see `unrestoredOf`).
 */
export const restoreOf = (track, state) => {
  const out = {};
  for (const id of track.touched) {
    const win = state.windows[id];
    const began = track.snapshot[id];
    if (!win || !began || !moved(win.placement, began) || movedSince(track, id, win)) continue;
    out[id] = began;
  }
  return Object.keys(out).length ? out : undefined;
};

/** The companions a cancel leaves where they are, because something else moved them after the gesture did. */
export const unrestoredOf = (track, state) => [...track.touched].filter((id) => state.windows[id] && track.snapshot[id] && moved(state.windows[id].placement, track.snapshot[id]) && movedSince(track, id, state.windows[id]));
