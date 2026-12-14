/**
 * Frame-coalescing commits: many commands, one DOM commit per frame
 * (in the spirit of double-buffered, transactional compositor state).
 * Only the most recently scheduled task runs.
 *
 * The scheduler is callable (`schedule(task)`) and also has `cancel()` (drop the pending task and its frame, so
 * nothing runs) and `flush()` (run the pending task now, if any). Both are safe to call at any time.
 *
 * @param {(fn: () => void) => unknown} [requestFrame] default `requestAnimationFrame`, else a 16 ms timeout
 * @param {(handle: unknown) => void} [cancelFrame] undoes `requestFrame` (default: the matching browser/timer cancel)
 */
export const createFrameScheduler = (
  requestFrame = globalThis.requestAnimationFrame?.bind(globalThis) ?? ((fn) => setTimeout(fn, 16)),
  cancelFrame = globalThis.requestAnimationFrame ? globalThis.cancelAnimationFrame?.bind(globalThis) : clearTimeout,
) => {
  let pending = null;
  let queued = false;
  let handle;
  const schedule = (task) => {
    pending = task;
    if (queued) return;
    queued = true;
    handle = requestFrame(() => {
      queued = false;
      handle = undefined;
      const run = pending;
      pending = null;
      run?.();
    });
  };
  schedule.cancel = () => {
    pending = null;
    if (queued && handle !== undefined && typeof cancelFrame === "function") {
      cancelFrame(handle);
      queued = false;
      handle = undefined;
    }
  };
  schedule.flush = () => {
    const run = pending;
    schedule.cancel();
    pending = null;
    run?.();
  };
  return schedule;
};

/** Run tasks immediately (tests, server rendering). */
export const immediateScheduler = (task) => task();
