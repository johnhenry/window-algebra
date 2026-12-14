/**
 * Frame-coalescing commits: many commands, one DOM commit per frame
 * (in the spirit of double-buffered, transactional compositor state).
 * Only the most recently scheduled task runs.
 *
 * The scheduler is callable (`schedule(task)`) and returns that task's cancel token, `{ cancel() }`: it drops the
 * task if it is still the pending one (and its frame when nothing else is), and does nothing once the task ran or
 * another task replaced it, so a consumer can cancel its own task without touching anyone else's. The scheduler
 * itself has `cancel()` (drop whatever is pending and its frame) and `flush()` (run the pending task now, if any).
 * All are safe to call at any time.
 *
 * `cancelFrame` undoes `requestFrame`. It defaults to the matching browser/timer cancel only when `requestFrame` is
 * the default too: a custom `requestFrame` without a `cancelFrame` is never handed to a cancel function that did not
 * make its handle, and cancelling then marks the task cancelled (the frame still fires and finds nothing to run).
 *
 * @param {(fn: () => void) => unknown} [requestFrame] default `requestAnimationFrame`, else a 16 ms timeout
 * @param {(handle: unknown) => void} [cancelFrame] undoes `requestFrame` (default for the default `requestFrame` only)
 */
export const createFrameScheduler = (requestFrame, cancelFrame) => {
  if (requestFrame === undefined) {
    if (globalThis.requestAnimationFrame) {
      requestFrame = globalThis.requestAnimationFrame.bind(globalThis);
      cancelFrame ??= globalThis.cancelAnimationFrame?.bind(globalThis);
    } else {
      requestFrame = (fn) => setTimeout(fn, 16);
      cancelFrame ??= clearTimeout;
    }
  }
  let pending = null;
  let queued = false;
  let handle;
  const settle = () => {
    // A frame that is asked for and then not needed: undo it when we know how, else it fires and finds nothing.
    if (queued && typeof cancelFrame === "function" && handle !== undefined) {
      cancelFrame(handle);
      queued = false;
      handle = undefined;
    }
  };
  const schedule = (task) => {
    const mine = { task };
    pending = mine;
    if (!queued) {
      queued = true;
      handle = requestFrame(() => {
        queued = false;
        handle = undefined;
        const run = pending;
        pending = null;
        run?.task();
      });
    }
    return {
      cancel() {
        if (pending !== mine) return;
        pending = null;
        settle();
      },
    };
  };
  schedule.cancel = () => {
    pending = null;
    settle();
  };
  schedule.flush = () => {
    const run = pending;
    schedule.cancel();
    pending = null;
    run?.task();
  };
  return schedule;
};

/** Run tasks immediately (tests, server rendering). */
export const immediateScheduler = (task) => task();
