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

/** Note the windows a dispatched command's result says were moved along with the gesture's window. */
export const noteResult = (track, result) => {
  for (const id of result?.policies?.companions ?? []) if (id !== track.id) track.touched.add(id);
};

/** The `restore` map for a cancel: every companion the gesture touched that still exists and is not where it began. */
export const restoreOf = (track, state) => {
  const out = {};
  for (const id of track.touched) {
    const win = state.windows[id];
    const began = track.snapshot[id];
    if (!win || !began) continue;
    if (FIELDS.some((field) => !Object.is(win.placement?.[field], began[field]))) out[id] = began;
  }
  return Object.keys(out).length ? out : undefined;
};
