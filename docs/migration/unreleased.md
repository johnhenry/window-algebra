# Migrating to the next release (unreleased)

[Documentation](../api/README.md) › Migrating to the next release

This release aligns the failure results with the contract shared with [Constrain](https://github.com/johnhenry/constrain) and ecmanim ([the shared contract](https://github.com/johnhenry/constrain/blob/main/docs/shared-contract.md)). The change is in the values of `category` and in where it appears; no command, event or state shape changes (`STATE_VERSION` stays 4).

## What changed

| Where | Before | After |
| --- | --- | --- |
| `windowGeometry`, `resolvePlacement`, `wm.rect` failures (`unknown-window`, `not-shown`, `tiled`, `css-positioned`, `css-placement`, `no-stage`, `foreign-reference`) | `{ ok: false, reason }`, no `category` | `{ ok: false, reason, category: "missing" }` |
| `inspect(...).geometry.measured` failures (`unmeasured`, `not-shown`, `stale`) | `{ ok: false, reason }`, no `category` | `{ ok: false, reason, category: "missing" }` |
| `limit-exceeded` (extension-data slot over 64 namespaces or 2 MB) | `category: "invalid"` | `category: "conflict"` |
| `future-version` (a snapshot newer than this build, `restoreState`, `createWindowManager({ state })`) | `conflict` | `invalid` (the shared contract lists it) |
| A reason that is not in the table (an extension's own) | `conflict` | `conflict` (unchanged, now the same default in all three libraries) |
| `duplicate-id` | `conflict` | `conflict` (unchanged; now the rule everywhere) |

A geometry result is a query, not a command, so it has `ok`, `reason`, `category` and `detail?` but no `outcome`. Unavailable geometry is `missing` (the geometry is not there to report), never a refusal.

## Code that may notice

Code that branched on `category` for `limit-exceeded` now sees `conflict`, and a test that compares a whole geometry failure with `deepEqual` needs the new field:

```js
// runnable
import { createState, update, windowGeometry } from "@johnhenry/window-algebra";

const state = update(createState(), { type: "window/create", id: "a", mode: "tiled" }).state;
const answer = windowGeometry(state, "a", { stage: { width: 800, height: 600 } });
console.log(answer); // { ok: false, reason: "tiled", category: "missing" }
console.log(answer.category === "missing"); // the reason is still what to branch on
```

Branch on `reason` for behaviour and on `category` for coarse handling; do not assume that a reason name shared by two libraries has the same category unless this table says so (it does for `limit-exceeded` and `duplicate-id`).
