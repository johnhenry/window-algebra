/**
 * Disposal, shared by the manager's observations and every browser binding.
 *
 * `Disposable` and `Symbol.dispose` come from TypeScript's `esnext.disposable` lib (TypeScript 5.2+, on by default for
 * `target`/`lib` `esnext`). JSR does not allow a `/// <reference lib>` in a published declaration file, so a
 * project that targets an older lib adds `"lib": [..., "esnext.disposable"]` to its tsconfig (or sets `skipLibCheck`).
 */

/**
 * A resource you release with `dispose()` or `using`. Idempotent: the second call does nothing, and a release that
 * throws still leaves it `closed`. The older names (`detach()` on sync, palette, pop-outs, direction and stage,
 * `destroy()` on the renderer, calling the function `attachInput` returns) are aliases of `dispose()`.
 */
export interface Disposer extends Disposable {
  dispose(): void;
  readonly closed: boolean;
}
