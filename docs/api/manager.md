# The manager

[API reference](./README.md) › The manager

`createWindowManager` is the imperative facade, `wm.focus("editor")`, over the pure core. It is a coordinator, not a god object. It holds the current state, runs `update`, keeps optional undo history and a command log, notifies subscribers, and hands the derived presentation to one or more renderers on a schedule. It runs anywhere: with no renderer it is a headless state machine. Source: `src/manager.mjs`.

## Contents

- [Options](#options)
- [State access and dispatch](#state-access-and-dispatch)
- [Rendering and outputs](#rendering-and-outputs)
- [Convenience methods](#convenience-methods)
- [Results: `ok`, `outcome`, `edits`, `change`](#results-ok-outcome-edits-change)
- [Transactions and simulation](#transactions-and-simulation)
- [Geometry edits: `move`, `resize`, `edit`](#geometry-edits-move-resize-edit)
- [Window references](#window-references)
- [Resolved geometry: `placement` and `rect`](#resolved-geometry-placement-and-rect)
- [History, log and replay](#history-log-and-replay)
- [Gestures](#gestures)
- [Serialize and load](#serialize-and-load)
- [Rejections the manager adds](#rejections-the-manager-adds)

## Options

```js
createWindowManager({
  state,       // initial state (default: createState())
  layouts,     // extra/override layout interpreters, used by derive and by the unknown-layout check
  modifiers,   // extra/override layout modifiers for derive
  extensions,  // extra/override command handlers for update, keyed by command type (typed: see "TypeScript types")
  drops,       // extra/override drop interpreters, keyed by layout type
  renderer,    // { commit(renderTree, opts?), measure?() }: renders the FOCUSED output
  renderers,   // { [outputId]: renderer }: one renderer per output
  schedule,    // (task) => void, default immediateScheduler; createFrameScheduler() coalesces per frame
  history,     // false (default) | true (limit 100) | number (limit) | { limit?, ignore? }
  onEffect,    // (effect, wm) => void, for every non-render effect (i.e. { type: "focus", id })
  onRejected,  // (rejection, command, wm) => void, once per command/rejected event a dispatch produces
} = {}) → wm
```

When `drops` is given, the drag-and-drop command handlers (`window/drop`, `swap-next`, `swap-previous`, `move-before`, `move-after`, `set-draggable`) are rebuilt over `{ ...DROPS, ...drops }`. Your own `extensions` still take precedence over them.

## State access and dispatch

| Member | Description |
| --- | --- |
| `getState()` / `state` (getter) | The current state. |
| `dispatch(command)` | Runs the command through `simulate` (so manager-level rejections apply), commits the new state if it changed, records history and the log, runs effects (`render` → the renderers; anything else → `onEffect`), notifies subscribers, and returns the [result](#results-ok-outcome-edits-change). An `unchanged` result makes no undo step, log entry or notification. `dispatch(command, { context: true })` adds `change`. |
| `simulate(command, state = getState(), options?)` | A dry run: the same result `dispatch` would return, with no history, render, log or notification. The drag preview uses it so custom extensions and drops apply. |
| `simulate(fn, options?)`, `transaction(fn, options?)`, `batch(commands, options?)` | Several steps on a staged manager; see [Transactions and simulation](#transactions-and-simulation). |
| `subscribe(listener)` | `listener(state, events, command)` after every dispatch, and after undo, redo and load (with `command` = `null`). It is called even when a command was rejected (the rejection is in `events`). Returns an unsubscribe function. |
| `extensions` | The command handlers passed to `update`: your `extensions`, plus the rebuilt drop handlers when `drops` was given. |
| `drops` | The drop-interpreter registry in effect (`DROPS` plus `drops`). |

## Rendering and outputs

| Member | Description |
| --- | --- |
| `present(state = getState(), { output }?)` | `{ tree, render }`: `derive` (with the manager's `layouts`/`modifiers`) and `compile` (with `presentationContext`) for an output (default: the focused one). |
| `render(command?)` | Schedules a commit on every renderer: `renderer` gets the focused output's tree, and each `renderers[outputId]` gets its own output's tree. The commit options are `{ immediate: true }` when `command` carries a `gesture` token or `immediate: true`, so a drag never animates. |
| `setRenderer(outputId, renderer?)` | Attaches or replaces the renderer for one output, then renders. Passing no renderer detaches it. |
| `measure()` | The single `renderer`'s `measure()`, or `{}`. |
| `measureOutput(outputId)` | That output's renderer's `measure()`, or `{}`. |

To drive several stages, give each output its own renderer **and** its own input adapter bound to that output:

```js
wm.setRenderer("hdmi", createDomRenderer({ root: right }));
attachInput({ root: right, wm, output: "hdmi", present: (s) => wm.present(s, { output: "hdmi" }) });
```

## Convenience methods

Each is a thin `dispatch` of one command, and returns what `dispatch` returns. Every method whose first parameter is a window (`id`, and `target` where there is one) takes a plain id **or** a [window reference](#window-references).

| Method | Command |
| --- | --- |
| `create(options)` | `window/create` (`options` is the payload) |
| `close(id, rest?)` | `window/close` |
| `focus(id, rest?)` | `window/focus` |
| `blur()` | `window/blur` |
| `focusNext()`, `focusPrevious()` | `focus/next`, `focus/previous` |
| `focusUrgent()` | `focus/urgent` |
| `raise(id, rest?)`, `lower(id, rest?)` | `window/raise`, `window/lower` |
| `move(id, { x?, y? }, meta?)` | `window/move` (see [Geometry edits](#geometry-edits-move-resize-edit)) |
| `resize(id, { width?, height? }, meta?)` | `window/resize` |
| `edit(id, { x?, y?, width?, height? }, meta?)` | `window/move` or `window/resize`, one command |
| `ref(id)`, `refs` | [window references](#window-references) |
| `placement(id)`, `rect(id, { stage, output }?)` | [requested placement and resolved rectangle](#resolved-geometry-placement-and-rect) |
| `setMode(id, mode)` | `window/set-mode` |
| `toggleFloating(id, rest?)` | `window/toggle-floating` |
| `minimize(id)`, `maximize(id)`, `fullscreen(id)`, `restore(id)` | status commands |
| `toggleMaximize(id)`, `toggleFullscreen(id)` | `window/toggle-maximize`, `window/toggle-fullscreen` |
| `popOut(id)`, `popIn(id)` | `window/pop-out`, `window/pop-in` (state only; use [`attachPopouts`](./browser.md#attachpopouts) for the real popup) |
| `promote(id, rest?)` | `window/promote` |
| `swap(id, target)` | `window/swap` |
| `drop(id, target, zone, rest?)` | `window/drop` (`rest` may carry `geometry`, `gesture`) |
| `swapNext(id)`, `swapPrevious(id)` | `window/swap-next`, `window/swap-previous` |
| `moveBefore(id, target?)`, `moveAfter(id, target?)` | `window/move-before`, `window/move-after` |
| `setDraggable(id, draggable)` | `window/set-draggable` |
| `setUrgent(id, urgent = true)` | `window/set-urgent` |
| `moveToWorkspace(id, workspace)` | `window/move-to-workspace` (dispatch it yourself for `follow: true`) |
| `toScratchpad(id)` | `window/to-scratchpad` |
| `toggleScratchpad(id?)` | `scratchpad/toggle` |
| `setSticky(id, sticky = true)` | `window/set-sticky` |
| `toggleSticky(id)` | `window/toggle-sticky` |
| `createWorkspace(id, options?)` | `workspace/create` (`options`: `layout`, `output`, `activate`) |
| `activateWorkspace(id)` | `workspace/activate` |
| `createOutput(id, options?)` | `output/create` (`options`: `workspaces`, `focus`) |
| `removeOutput(id, options?)` | `output/remove` (`options`: `fallback`) |
| `focusOutput(id)` | `output/focus` |
| `moveWorkspaceToOutput(id, output, options?)` | `workspace/move-to-output` (`options`: `activate`) |
| `setLayout(layout, workspace?)` | `layout/set` |
| `setRatio(ratio, options?)` | `layout/set-ratio` (`options`: `workspace`, `id`) |
| `resizeSplit(path, { delta } \| { weights }, options?)` | `layout/resize-split` (`options`: `workspace`, `index`) |
| `toggleLayout(a?, b?, workspace?)` | `layout/toggle` |
| `setRules(rules)` | `rules/set` |

There is no convenience method for `window/set-layer`, `window/set-title`, `window/set-constraints`, `window/detach`, `workspace/remove`, `workspace/rename`, `workspace/reorder`, `output/reorder`, `window/from-scratchpad`, `layout/to-tree`, `layout/rotate-split` or `config/set`. Use `dispatch`.

## Results: `ok`, `outcome`, `edits`, `change`

`update`, `batch`, `wm.dispatch`, `wm.simulate` and every convenience method return one discriminated shape. Branch on `ok`, then `outcome`. The vocabulary is shared with [Constrain](https://github.com/johnhenry/constrain): the same `ok`, `outcome` values, `reason` and `edits`.

| `ok` | `outcome` | Meaning | Extra fields |
| --- | --- | --- | --- |
| `true` | `applied` | The state changed as asked. | `state`, `events`, `effects`, `edits` |
| `true` | `adjusted` | Accepted, but a requested value was changed (a size clamped to `constraints`). | same; at least one `edits` entry has `requested !== accepted` |
| `true` | `unchanged` | The state is equal to the one passed in, and `state` is that same reference. | same. No undo step, log entry or notification (effects still run) |
| `false` | `rejected` | Nothing changed: `state` is the input, `effects` is `[]`. | `reason`, `category`, `events` (the `command/rejected` event), `message?`, `detail?` |

```js
const out = wm.resize("a", { width: 9999 });
if (out.ok) console.log(out.outcome, out.edits);
// "adjusted" [{ path: "a.width", id: "a", field: "width", requested: 9999, accepted: 350 }]
else console.warn(out.reason); // "unknown-window"
```

- **`reason`** is the stable machine code and is also the `command/rejected` event's `reason` (every one is in [errors](./errors.md#every-rejection-reason); an extension may add its own). **`category`** is one of `invalid`, `missing`, `conflict`, `failed` (the table is in [errors](./errors.md#every-rejection-reason)). There is no `code` field. `onRejected` and `command/rejected` events are unchanged.
- **`edits`** lists each value a geometry command asked for (`window/move`, `window/resize`, `window/detach`): `path` is `"<id>.<field>"`; `id` and `field` are always set too, so read those: an id may contain dots, and the field is what follows the last dot. It is `[]` for other commands. A custom handler may return `edits` too; an unequal pair makes the outcome `adjusted`. `"center"` is accepted as given.
- **Outcomes of other commands.** The outcome is derived from the result, so every command has one: a focus that changes nothing is `unchanged`, a close is `applied`, a missing window is `rejected`.
- **`change`** (opt-in, `{ context: true }`) is `{ diff, context }`. `diff` is [`diffStates`](#snapshot-and-diff) between the states (empty for `unchanged` and `rejected`). `context.requested` are the windows the commands name (`id`, `target`; a no-op or rejected request still names its windows), `adjusted` the windows with an adjusted edit, `affected` the other windows that changed, `steps` one `{ index, type, requested, affected }` per command and `provenance` maps each window to the step indices that named or changed it. It costs a snapshot per step, so keep it out of drag loops.

## Transactions and simulation

```js
const out = wm.transaction((m) => {
  m.resize("left", { width: 400 });
  m.edit("right", { x: 400, width: 380 });
}, { name: "Resize pair" });
```

The callback receives a **staged manager**: the same command methods (`move`, `edit`, `focus`, `dispatch`, ...), plus `state`, `getState`, `placement`, `ref`, `refs` and a pure `simulate`. Each command is validated against the state the previous one produced.

- **On success** the staged state is committed as **one undo step** (`undoLabel` is `name`), **one render** and **one notification** (the subscriber's `command` is `{ type: "transaction", name?, commands }`). `wm.log` holds the commands that changed state, individually, so `replay(wm.origin, wm.log)` still equals the state. The result is the usual one plus `steps` (per command: `index`, `command`, `ok`, `outcome`, `edits` or `reason`/`category`); `edits` are concatenated and the outcome is `adjusted` if any step was.
- **On failure** (a step is rejected) the callback keeps running, the step's rejection is returned to it, and at the end nothing is kept: state, history and log are untouched, effects are discarded, and the result is `rejected` with the first failing step's `reason` and `failed: { index, command, reason, category }`. Subscribers and `onRejected` hear that one rejection.
- **Gestures.** Starting a transaction (even one that fails or changes nothing) closes any open gesture: reusing its `gesture` token afterwards starts a new undo step instead of extending the earlier one. `gesture` tokens on commands inside a transaction do not coalesce; they belong to the one transaction step, which `wm.log` records as the transaction's commands.
- **Failed runs.** With `context: true` a rejected run reports `change.context.rolledBack: true`: an empty `diff`, `steps` that say what was asked, and no `affected` or `provenance`. Staged `dispatch` takes no options (it throws `TypeError`); `context` goes on the transaction or simulate call.
- **Effects.** Across the steps only `render` (one) and `focus` (the last) collapse; custom effects all run, in order.
- **`unchanged`** (nothing differs, including an empty callback) makes no step and no notification.
- **A throw** rolls everything back and is rethrown.
- **Never async, never nested.** An `async` callback throws `TypeError` before it runs; a callback that returns a promise throws after it ran, and its staged edits are discarded. `async`, generator and async generator functions are refused (and are a type error). Calling `simulate`, `transaction`, `batch`, `dispatch`, `undo`, `redo`, `load`, `setRenderer` or `render` on the outer manager inside a callback throws `TypeError` (read-only calls such as `getState`, `placement` and `simulate(command)` are fine), as do `undo`, `transaction` and the like on the staged one. The staged manager stops working when the callback returns (a deferred use throws `TypeError`).
- **Rollback covers manager edits only.** Network calls, DOM writes and your own variables are not undone.
- **History flags.** A transaction is one undo step unless every command that changed state is ignored (`history.ignore`, `history: false`); then it is logged but is not a step. A `gesture` token on a command inside a transaction is ignored.
- **`simulate(fn, { state?, context? })`** runs the same callback on a staged manager and never commits: no notification, render, effect, history, log or state change, whatever happens. The same callback gives the same result under `simulate` and `transaction`. `simulate(command, state?, options?)` is unchanged.
- **`batch(commands, { name?, context? })`** is a transaction of a list that stops at the first rejection; the pure equivalent is [`batch(state, commands, extensions?, options?)`](./commands.md) (exported from the package).

Constrain's `simulate(fn)` and `transaction(fn, { name })` follow the same contract, so a host can run one callback against each library and commit only when both candidates are acceptable.

## Geometry edits: `move`, `resize`, `edit`

```js
wm.move("a", { x: 40 });                       // y, width and height are kept
wm.move("a", { x: "center", y: "center" });
wm.resize("a", { width: 300 });                // height and position are kept; size limits apply
wm.edit("a", { x: 40, width: 300 });           // one atomic command for a mixed change
wm.edit("a", { x: 40, y: 60 }, { gesture });   // optional metadata: gesture, immediate, history
```

| Method | Fields | Dispatches |
| --- | --- | --- |
| `move` | `x`, `y` (a number, or `"center"`) | `window/move` |
| `resize` | `width`, `height` (finite numbers ≥ 0) | `window/resize` |
| `edit` | all four | `window/move` when no size field is present, otherwise `window/resize` (which also carries `x` and `y`) |

- **Omitted fields are preserved.** A key that is absent or `undefined` never reaches the command, so `wm.log` holds exactly what was asked for.
- **Atomic.** A mixed edit is one command: one event (`window/moved` for position only, otherwise `window/resized`; a mixed edit emits `window/resized` alone, and its `placement` carries the new position too, so a subscriber that tracks position should read `placement` from both events), one log entry, one undo step, one notification, one render. If any field is invalid the whole edit is rejected (`invalid-geometry`) and nothing changes. The size half goes through `constrainSize`, so the native limits (`minWidth`..`maxHeight`, aspect ratio, increments) and the `window/resized` placement (the constrained one) are the same as for `window/resize`.
- **An empty patch is a no-op:** no command, log entry, undo step, notification or event; the result is `{ state, events: [], effects: [] }`. Naming a window that does not exist (or another manager's reference) is still reported as a rejection, under the method's own command type (`wm.resize("ghost", {})` is a `window/resize` rejection).
- **Invalid values are rejections.** A non-number, a non-finite number, `null` or a negative size is `command/rejected` with reason `invalid-geometry` (and `onRejected` is called), as for any command.
- **Programmer errors throw `TypeError`:** a patch that is not a plain object (a `Date`, a `Map` or a class instance counts: it is never read as an empty patch), an unknown key (`{ w: 3 }`; TypeScript catches this only for object literals, so a non-literal patch with an excess key is this run-time `TypeError`), a key that belongs to the other method (`move("a", { width: 3 })`), and the removed positional form (`move("a", 10, 10)`, whose message points at [the migration guide](../migration/0.2.0.md)).
- **Centering.** `"center"` is stored as a request, so the window stays centred through later size changes; a numeric `x` or `y` replaces it. Under `rtl`, `x` is the offset from the inline-start (right) edge; nothing is flipped for you (see [Geometry](./geometry.md#physical-and-logical-edges)).
- **Metadata** (the optional third argument) is limited to `gesture`, `immediate` and `history`; it cannot change the command's `type` or `id`. Absolute runs sharing a `gesture` (`move` with both `x` and `y`, or all four fields of `resize`) still coalesce into one log entry.
- **`simulate(command, state?)`** is unchanged and still takes commands: `wm.simulate({ type: "window/resize", id: "a", width: 300 })`. The methods above are sugar over `dispatch`; use [`transaction`](#transactions-and-simulation) to change several windows atomically (they work on the staged manager too).

## Window references

A reference is a stable, manager-owned handle for a window **id**: an identity, not a snapshot of a record and not a rectangle.

```js
const a = wm.ref("a");          // the same frozen object every time: wm.ref("a") === a
a.id;                           // "a"
a.exists;                       // is there a window with this id right now?
a.window;                       // the current record (looked up live), or undefined
wm.refs;                        // references to every window now, in state order

wm.focus(a);
wm.edit(a, { x: 40 });
wm.swap(a, wm.ref("b"));
JSON.stringify(a);              // "\"a\""
```

| Situation | Behavior |
| --- | --- |
| Where it is accepted | Every convenience method that takes a window (`id`, `target`), plus `placement` and `rect`. `dispatch` and `simulate` also normalize a reference found in a command's `id`, `target`, `parent` or `anchor.to` (types only allow strings there). The pure `update` never sees one: it rejects an object where an id belongs as `invalid-id`. |
| What gets logged | Plain ids. `wm.log`, history, `serialize()`, `simulate` results and `onRejected`'s `command` never contain a reference, so serialized commands stay portable and `replay(wm.origin, wm.log)` is unchanged. |
| An id that does not exist | `wm.ref("ghost")` is allowed (a reference can be taken before `create`): `exists` is `false`, `window` is `undefined`, and `wm.refs` does not list it. Using it is the normal `unknown-window` rejection. `wm.ref("")` or a non-string throws `TypeError`. |
| Immutable updates | `ref.window` is looked up in the current state each time, so it never retains an old record: a record you read earlier stays as it was, and `ref.window` is the new one. |
| Closed | The reference lives on: `exists` is `false` and commands are rejected `unknown-window`. |
| Recreated under the same id | The same reference names the new window (identity is the id). A record retained from before is still the old one. |
| Undo, redo, `load` | References follow the id: undoing a close makes `exists` `true` again; `load` of a saved state makes the references of its windows live. |
| Another manager's reference | Refused as a `command/rejected` with reason `foreign-reference` (no state change, no log entry, `onRejected` is called). `wm.rect(foreign)` reports `{ ok: false, reason: "foreign-reference" }`, `wm.placement(foreign)` is `undefined`, and `wm.ref(foreign)` throws `TypeError`. |

**How this differs from the other kinds of reference.** A window reference identifies *which window*; it carries no position or size. A numeric `Rect` is a resolved rectangle ([Geometry](./geometry.md#requested-placement-and-resolved-rectangle)), and a Constrain expression reference (a symbolic `Rect<Expression>`, such as "the right edge of window `a`") is a *relationship* between geometry, resolved by Constrain, and is not interchangeable with a window reference. If a Constrain expression needs a window, give it `ref.id`. The manager keeps its references in a weak cache: while you hold a reference, `wm.ref(id)` returns that same object (including across close and re-creation); a reference nobody holds is collected, so ids that were only referenced transiently do not accumulate. `wm.refs` is one frozen array per state (`wm.refs === wm.refs` until the state changes).

TypeScript: `WindowRef` is a branded interface (it cannot be forged from an object literal), `WindowTarget = string | WindowRef`, and `refs` is `readonly WindowRef[]`. A command's `id` stays `string`, so a reference passed to `dispatch` in a literal is a type error.

```ts
const a: WindowRef = wm.ref("a");
wm.focus(a);                                   // ok
wm.dispatch({ type: "window/focus", id: a.id }); // ok: commands keep plain ids
wm.dispatch({ type: "window/focus", id: a });    // error
wm.focus({ id: "a" });                         // error: not a reference
```

## Resolved geometry: `placement` and `rect`

`wm.placement(id)` is the window's **requested** placement (its `x`/`y` may be `"center"` or a CSS length). `wm.rect(id, { stage }?)` is the **resolved** numeric rectangle in stage space, or an explicit statement that there is none:

```js
wm.rect("a");   // { ok: true, rect: { x, y, width, height }, source: "measured" | "placement" | "stage", space: STAGE_SPACE }
wm.rect("t");   // { ok: false, reason: "tiled" }
```

It uses the renderer's `measure()` first (`{ output }` reads that output's renderer instead of the focused one's), then the placement of a floating window, and reads no DOM itself. A window that is not shown is `not-shown` even if a measurement exists. While a render is still waiting in the `schedule` (a deferred scheduler), the measurement describes the previous state, so it is **stale**: `wm.rect` ignores it, answers from the placement (or the unavailable reason) and adds `stale: true` to the result. Once the commit runs, the fresh measurement is used again. See [Geometry › Requested placement and resolved rectangle](./geometry.md#requested-placement-and-resolved-rectangle) for the reasons and when a measurement is required.

## History, log and replay

| Member | Description |
| --- | --- |
| `undo(options?)`, `redo(options?)` | Step through history (requires the `history` option) and return the new state. When the state changes they render and notify `history/changed`, followed by `window/focused`/`window/blurred` (and a `focus` effect) if the restored state has a different focused window, so keyboard focus follows. |
| `canUndo`, `canRedo` (getters) | Whether a step is available. |
| `undoLabel`, `redoLabel` (getters) | The name of the step `undo()`/`redo()` would take: a transaction's `name`, else the [command catalog](./palette.md) title (several commands: the first title and `(+n more)`), else the command type; `"Load state"` for a `load()`; `null` when there is no step. Ignored commands never become the label. |
| `canUndoWhere(where)`, `canRedoWhere(where)` | Whether an undo (redo) step exists whose commands satisfy `where`; see [Undoing only some steps](#undoing-only-some-steps). |
| `log` (getter) | The commands applied since `origin`, excluding undone ones. A gesture contributes its coalesced commands. Ignored commands (`history.ignore`, `history: false`) are included. |
| `origin` (getter) | The state `log` replays from: the initial state, or the last successfully `load()`ed one. |

The invariant: `replay(wm.origin, wm.log)` deep-equals `wm.getState()`, through undo, redo, gestures and loads. Without the `history` option there is no undo, but the log is still kept.

Only commands that change state are recorded: a rejected or `unchanged` command leaves history, the log and subscribers alone. A transaction is one step (see [Transactions](#transactions-and-simulation)); `simulate(command, options)` is a `TypeError` (the second argument is a state); undo and redo move over it whole, `undo({ where })` matches on any of its commands, and a new step clears redo (and `redoLabel`). History traversal is by whole steps: a step is never partly undone. History entries are whole states (`createHistory`/`record`/`undo`/`redo` are also exported for use with any reducer; see below). The default limit is 100 steps.

### Keeping commands out of undo

In an editor, clicking a window to select it should not be what Cmd+Z undoes. Name the command types that should be applied but never become an undo step:

```js
const wm = createWindowManager({
  history: {
    limit: 200,
    ignore: ["window/focus", "window/blur", "window/raise", "window/lower", "focus/next", "focus/previous"],
  },
});

wm.move("a", { x: 10, y: 10 });
wm.focus("b");          // applied, logged, notified; no undo step
wm.move("b", { x: 300, y: 50 });
wm.undo();              // undoes the move of b
wm.undo();              // undoes the move of a (and with it the focus of b, see below)
```

Or mark a single command, the way `immediate` is marked: `{ type: "window/raise", id, history: false }` (and `wm.focus(id, { history: false })`). `history: true` on a command records it even when its type is in `ignore`. Both are no-ops without the `history` option.

An ignored command:

- **Changes the state, notifies subscribers, runs its effects and is in `log`**, like any other command. The log has to contain it: `replay(wm.origin, wm.log)` still deep-equals `wm.getState()` at every point, through undo, redo, gestures and loads.
- **Pushes no undo step and leaves `canUndo`/`canRedo` alone.** It does not clear the redo stack, so selecting a window between undo and redo keeps redo available.
- **Rides along with the step before it.** History holds whole states, so `undo()` restores the state as it was before the last recorded step: an ignored change made since that step is rolled back with it, and `redo()` brings both back. (Undo never stops at a focus-only state, which is what the list is for.) An ignored command dispatched before any recorded step stays: there is nothing to undo.
- **Made after an undo, is discarded by the next undo or redo.** Redo restores the exact state that was undone (and undo steps back from it), so a focus or raise made while redo was available does not survive either. A recorded command after it clears redo as usual and keeps it.
- **With a gesture token**: an ignored command that carries the token of the gesture still open (the last step) joins that gesture's step. Otherwise it does not open a gesture, so a drag that starts with an ignored `window/raise` is one undo step for its moves only, and a plain click that only raises or focuses leaves no step. An ignored command *without* the token ends an open gesture, as any other command does.

`ignore` entries are exact command types, `"family/*"` patterns (a trailing `*` matches any type with that prefix: `"focus/*"`), or predicates over the command (`(command) => command.type.startsWith("window/") && command.id === pinned`), so a whole class of gestures can be left out without listing every type.

Which commands count as "focus and stacking" is the application's call; the manager has no built-in list. `window/blur`, `window/raise`, `window/lower`, `focus/next` and `focus/previous` change only focus and stacking (with `config.focusRaises`, a focus also raises). `window/focus` also switches to the window's workspace (and output) when it is elsewhere, and `focus/urgent`, `output/focus` and `workspace/activate` switch workspaces too; whether such a switch should be undoable is up to you.

### Undoing only some steps

`wm.undo({ where })` and `wm.redo({ where })` take a filter over a step's commands (a gesture's step holds its coalesced commands; a `load()` marker holds none). `undo` goes back through the nearest step whose commands satisfy `where`, undoing the steps after it on the way; `redo` goes forward through the next matching step, redoing the steps before it. Nothing matching is a no-op that returns the current state. It is still one `history/changed` notification, one render, and `replay(wm.origin, wm.log)` still equals the state.

```js
const isLayout = (commands) => commands.some((c) => c.type.startsWith("layout/") || c.type === "window/move");
if (wm.canUndoWhere(isLayout)) wm.undo({ where: isLayout });
```

History holds whole states, so this cannot take back one step while keeping a later one that does not match; it skips back over non-matching steps, it does not reorder them.

### Why was a command refused

`onRejected(rejection, command, wm)` is called once per `command/rejected` event a `dispatch` produces (including the manager's own `unknown-layout`), after subscribers are notified; `rejection` is the event (`{ type, command, id, reason }`, see [errors](./errors.md#every-rejection-reason)). Gestures that stream commands call it for each refused one. It is not called for `simulate`, for `update` used directly, or for `state/load-rejected`.

### History helpers (exported)

| Export | Description |
| --- | --- |
| `createHistory(present, { limit = 100 }?)` | `{ past: [], present, future: [], limit }` |
| `record(history, nextPresent)` | Pushes a new present and clears the future. It is a no-op (same history) when `nextPresent === history.present`. The oldest entry is dropped past `limit`. |
| `undo(history)`, `redo(history)` | Move one step. They return the same history when a step is unavailable. |
| `canUndo(history)`, `canRedo(history)` | Booleans. |

## Gestures

Commands that carry the same `gesture` token **consecutively** form **one history step and one log entry**. The input adapter tags every `window/move`/`window/resize` of a floating drag, every `layout/resize-split` of a splitter drag, and a floating window's final drop/snap/workspace move with the drag's token. Within a gesture, runs of **absolute** setters on the same window collapse to their last command: `window/move` with both `x` and `y`, or `window/resize` with `x`, `y`, `width` and `height`. So a whole drag logs as one command, and a replay still lands exactly. Any other command in the gesture is kept.

A token is only extended while nothing has been undone since. A gesture command dispatched right after an undo starts a new entry.

## Serialize and load

| Member | Description |
| --- | --- |
| `serialize()` | `JSON.stringify(getState())`. It includes `version`. A function layout spec does not survive. |
| `load(stateOrJSON)` | Accepts a state object or a JSON string. It parses and [migrates](./versioning.md) it, then installs it as the new present (recorded as an undo step when history is on), starts a new `origin`, renders, notifies `state/loaded`, and returns the loaded state. On failure it notifies `state/load-rejected { reason, version? }` (`invalid-json`, `invalid-state`, `future-version`, `no-migration-path`), leaves the current state untouched and returns `null`. It never throws. |

## Rejections the manager adds

`update` cannot see the interpreter registry, so the manager refuses a layout type no interpreter knows (anything not in `LAYOUTS` or the `layouts` option). Otherwise every later render would throw in `derive`:

| Command | Checked field | Reason |
| --- | --- | --- |
| `layout/set` | `layout` | `unknown-layout` |
| `workspace/create` | `layout` | `unknown-layout` |
| `layout/toggle` | `a`, `b` | `unknown-layout` |

A function spec is never "unknown". The check also runs in `simulate`.

It also refuses a [window reference](#window-references) that belongs to another manager, in any command's `id`, `target`, `parent` or `anchor.to`:

| Command | Checked field | Reason |
| --- | --- | --- |
| any | `id`, `target`, `parent`, `anchor.to` | `foreign-reference` |

## Snapshot and diff

Pure, exported from the root entry:

| Export | Description |
| --- | --- |
| `snapshot(state)` | A detached plain-data copy (`JSON.parse(JSON.stringify(state))`; a function layout spec does not survive). Keep it, compare it, store it. |
| `diffStates(before, after)` | What changed, from states or snapshots: `{ empty, changes, windows, workspaces, outputs, focus, activeWorkspace, focusedOutput, config }`. |

`changes` lists every leaf difference as `{ path, op: "add" | "remove" | "replace", before?, after? }`; objects are compared key by key and arrays whole. `windows`, `workspaces` and `outputs` are `{ added, removed, changed }`: ids, and for `changed` a map from id to the top-level fields that differ. `focus` (the focused window id), `activeWorkspace` and `focusedOutput` are `{ before, after }` or `null`; `config` names the changed config keys.

```js
const before = wm.getState();
wm.undo();
const { windows } = diffStates(before, wm.getState());   // windows.changed.a -> ["placement"]
```
