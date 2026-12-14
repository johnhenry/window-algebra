/**
 * Disposal conventions, shared by the manager, observations and every browser binding. Internal: not an export.
 *
 * A disposable has `dispose()` and `[Symbol.dispose]()` (the same function), a `closed` flag, and is idempotent:
 * the release runs once, a second call does nothing, and a throwing release still leaves it closed. Legacy names
 * (`detach()`, `destroy()`) stay as aliases of `dispose` so existing callers keep working.
 */
const afterDispose = new WeakMap();
/** Call `fn` once `target` (made by `makeDisposable`) is disposed, however that happens; `false` when it is not one or is closed already. */
export const whenDisposed = (target, fn) => {
  const list = afterDispose.get(target);
  if (!list || target.closed) return false;
  list.push(fn);
  return true;
};

export const makeDisposable = (target, release, aliases = []) => {
  let closed = false;
  const after = [];
  afterDispose.set(target, after);
  const dispose = () => {
    if (closed) return;
    closed = true;
    try {
      release();
    } finally {
      for (const fn of after.splice(0)) fn();
    }
  };
  const define = (name, value) => Object.defineProperty(target, name, { value, configurable: true, writable: true, enumerable: false });
  define("dispose", dispose);
  define(Symbol.dispose, dispose);
  for (const alias of aliases) define(alias, dispose);
  Object.defineProperty(target, "closed", { get: () => closed, configurable: true, enumerable: false });
  return target;
};
