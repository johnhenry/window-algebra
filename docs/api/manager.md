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
- [Rules: individual handles](#rules-individual-handles)
- [Subscribe, observe and dispose](#subscribe-observe-and-dispose)
- [Observing one window or a selection](#observing-one-window-or-a-selection)
- [Resolved geometry: `placement` and `rect`](#resolved-geometry-placement-and-rect)
- [History, log and replay](#history-log-and-replay)
- [Gestures](#gestures)
- [Gesture intent](#gesture-intent)
- [Geometry policies](#geometry-policies)
- [Edit sessions: `beginEdit`](#edit-sessions-beginedit)
- [Inspect and explain](#inspect-and-explain)
- [Serialize and load](#serialize-and-load)
- [Snapshot, restore, clone and reset](#snapshot-restore-clone-and-reset)
- [Rejections the manager adds](#rejections-the-manager-adds)

## Options

```js
createWindowManager({
  state,       // initial state (default: createState())
  layouts,     // extra/override layout interpreters, used by derive and by the unknown-layout check
  modifiers,   // extra/override layout modifiers for derive
  extensions,  // extra/override command handlers for update, keyed by command type (typed: see "TypeScript types")
  policies,    // ordered geometry policies every floating move/resize/detach passes through (see "Geometry policies")
  extensionData, // registrations for the extension-data slot { [namespace]: { version, validate, migrate? } } (see ./extensions.md)
  companionDepth, // how many hops of policy `companions` are followed (default 1; see "Companions of companions")
  explain,     // the inspect/explain module (import * as explain from "@johnhenry/window-algebra/explain"): installs wm.inspect/explain/explainCommand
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
| `subscribe(listener)` | Returns an unsubscribe function; see [Subscribe, observe and dispose](#subscribe-observe-and-dispose) for `observe`, `observeWindow`, `observeSelector` and `dispose`. `listener(state, events, command)` after every dispatch, and after undo, redo and load (with `command` = `null`). It is called even when a command was rejected (the rejection is in `events`). Returns an unsubscribe function. |
| `subscribeGestures(listener)` | `listener({ intent, command, result })` after every dispatched command that carries a [gesture `intent`](#gesture-intent), whether it changed anything or not (a `commit` that settles nothing sends no `subscribe` notification, yet it is what ends the gesture) or was rejected. Not called for `simulate` or inside a transaction. Returns an unsubscribe function. `overlay.gesturePreview` is built on it. |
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
| `clearOverride(id, field)` | `window/release-override` |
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
| `checkpoint(label?, meta?)` | `history/checkpoint` (`meta` takes `gesture`, `immediate`, `history`); see [hosts that record their own undo steps](#hosts-that-record-their-own-undo-steps) |
| `setData(id, data, meta?)` | `window/set-data` (`data: undefined` clears it) |
| `setExtensionData(namespace, value, meta?)` | `extension/set` (validated against its [registration](./extensions.md#registration), if any) |
| `removeExtensionData(namespace, meta?)` | `extension/remove` |

There is no convenience method for `window/set-layer`, `window/set-title`, `window/set-constraints`, `window/detach`, `workspace/remove`, `workspace/rename`, `workspace/reorder`, `output/reorder`, `window/from-scratchpad`, `layout/to-tree`, `layout/rotate-split` or `config/set`. Use `dispatch`.

## Results: `ok`, `outcome`, `edits`, `change`

`update`, `batch`, `wm.dispatch`, `wm.simulate` and every convenience method return one discriminated shape. Branch on `ok`, then `outcome`. The vocabulary (`ok`, `outcome`, `reason`, `category`, `edits`) is the one defined in [the shared contract](https://github.com/johnhenry/constrain/blob/main/docs/shared-contract.md), used by window-algebra, [Constrain](https://github.com/johnhenry/constrain) and ecmanim; the table below is how this library applies it.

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

The callback receives a **staged manager**: the same command methods (`move`, `edit`, `focus`, `dispatch`, `setExtensionData`, `removeExtensionData`, `setData`, ...), plus `state`, `getState`, `extensionData(ns)`, `placement`, `ref`, `refs` and a pure `simulate`, so a data edit and placements are one transaction and one undo step. Each command is validated against the state the previous one produced.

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

[Constrain](https://github.com/johnhenry/constrain)'s `simulate(fn)` and `transaction(fn, { name })` follow the same contract (see [the shared contract](https://github.com/johnhenry/constrain/blob/main/docs/shared-contract.md)), so a host can run one callback against each library and commit only when both candidates are acceptable.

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

## Rules: individual handles

`wm.setRules(list)` still replaces the whole list. To change one policy without rebuilding it, every rule has a stable `id` ([Queries › Rules](./queries.md#rules) has the rule fields; [Commands › Rule commands](./commands.md#rule-commands) the commands):

| Member | Description |
| --- | --- |
| `rules` | Every rule as a view `{ id, index, enabled, priority, lifetime, match, set }`, in list order. |
| `rule(idOrHandle)` | The **handle** for a rule id: one frozen object per id, owned by this manager. Throws `TypeError` for an empty id or another manager's handle. |
| `addRule(rule, { index }?)` | Add a rule. A successful result also has `id` and `handle`. |
| `replaceRule(target, rule)`, `removeRule(target)`, `enableRule(target)`, `disableRule(target)`, `toggleRule(target)`, `moveRule(target, index)` | `target` is an id or a handle. All return the standard `{ ok, outcome, ... }` result. |
| `rulesFor(windowTarget)` | `{ ok, id, matching, effective, governed }` (see [Queries › Rules](./queries.md#rules)), or `{ ok: false, outcome: "rejected", reason, category }` for an unknown window or a foreign reference. |

A handle has `id`, `exists`, `rule` (the live view, or `undefined`), `enable()`, `disable()`, `toggle()`, `replace(rule)`, `move(index)` and `remove()`; `String(handle)` and JSON are the id. Like a [window reference](#window-references) it is an **identity, not a record**: it survives edits, undo/redo and `load`; when the rule is removed it goes **stale** (`exists` is `false` and every operation is rejected `unknown-rule`, category `missing`); a rule added later with the same id makes it name that rule again. A handle from another manager is rejected `foreign-reference`; a window reference passed as a rule target is `invalid-id`. Inside a `transaction()` or `simulate(fn)` callback a handle acts on the **staged** manager (and `exists`/`rule` read the staged state), exactly like the callback's own `addRule` and friends, so `handle.disable()` joins the transaction. The staged manager also has `rules` and `rulesFor`, but not `rule()`. `wm.clearOverride(id, field)` hands a field a user's edit has been holding back to the continuous rules ([Queries › Rules](./queries.md#rules)).

```js
const { handle } = wm.addRule({ match: { app: "term" }, lifetime: "continuous", set: { draggable: false } });
handle.disable();            // the terminals are draggable again (unless the user pinned them)
handle.enable();             // pinned again
handle.remove().ok;          // true; handle.exists === false
```

**Recipe: apply or remove a group of policies.** Give the group's rules ids with a common prefix and move them in one transaction, which is one undo step and one notification, and all or nothing:

```js
const policies = [
  { id: "focus:pin-terms", lifetime: "continuous", match: { app: "term" }, set: { draggable: false } },
  { id: "focus:min-editor", lifetime: "continuous", match: { app: "editor" }, set: { constraints: { minWidth: 320 } } },
];
wm.transaction((s) => policies.forEach((rule) => s.addRule(rule)), { name: "Enter focus mode" });
// ...and to leave it: every rule of the group, whatever else was added since
wm.transaction((s) => { for (const rule of s.rules) if (rule.id.startsWith("focus:")) s.removeRule(rule.id); }, { name: "Leave focus mode" });
```

A repeated id fails the whole transaction (`duplicate-rule-id`), so a half-applied group is impossible. Fields a user changed keep the user's value for good: removing the group does not reset them, and neither does adding it again (use `wm.clearOverride(id, field)` to hand one back). A generated id is never reused, even after undo; the ids above are chosen, so they can be added again after the group is removed.

## Subscribe, observe and dispose

Every long-lived thing in the library follows one convention: it can be released with `dispose()` (or `using`, through `Symbol.dispose`); releasing is **idempotent** (a second call does nothing; a release that throws still leaves it closed); and it has a `closed` flag.

| Member | Description |
| --- | --- |
| `subscribe(listener)` | The original API, unchanged: `listener(state, events, command)` after every dispatch, undo, redo and load. Returns a plain **unsubscribe function** (calling it twice is fine). |
| `observe(listener, options?)` | The same listener as a **disposable observation**: `{ dispose(), [Symbol.dispose](), closed, flush(), cancel(), pending }`. `options.initial` delivers the current state at once (`events` `[]`, `command` `null`); `options.schedule` coalesces (below). |
| `dispose()` / `[Symbol.dispose]()` / `closed` | Stop the manager for good (below). |
| `own(resource)` | Hand a resource to the manager so `dispose()` releases it (below). |

```js
const off = wm.subscribe((state, events, command) => paint(state));   // callable detacher, as before
{
  using sub = wm.observe((state) => paint(state));                    // released at the end of the block
}
```

`subscribe(listener)` never gives you a disposable and `observe` never an unsubscribe function: pick by what you want to hold. Neither is overloaded; the targeted forms have their own names (next section). Notification semantics: delivery is synchronous and in subscription order; a listener added during a notification starts with the next one, one removed (or disposed) during it before its turn is skipped; the same function subscribed twice is two subscriptions. Nothing is delivered during `simulate` or inside a `transaction` callback (one notification per committed transaction), and these methods throw `TypeError` if called from inside such a callback.

**Scheduled (coalesced) observation.** `{ schedule }` takes any `(task) => void`, such as `createFrameScheduler()`. The listener then runs once per scheduled task (one task is requested per pending delivery, not per notification) with the **last** state (and every event and the last command since it last ran), not once per command; `flush()` delivers a pending one now, `cancel()` drops it, and `dispose()` drops it too (a disposed observation never gets a pending callback). Default delivery stays synchronous.

**`dispose()`.** After it: pending commits are dropped (the manager cancels the last task it handed to `schedule` through the cancel token the scheduler returned, if it returned one; a scheduler shared with other consumers keeps theirs, and any other queued task of the manager is a no-op), every observation is closed, owned resources are released last in, first out, and the manager only reads: `dispatch`, `transaction`, `batch`, `restoreState` and `reset` are rejected `disposed` (category `conflict`), `load` returns `null`, `undo`/`redo` do nothing, `subscribe`/`observe` return closed handles; `getState`, `simulate`, `serialize` and `snapshot` still work. Renderers and bindings you handed it are **yours**: disposing the manager does not destroy them (give them to `own()` if you want that). A throwing owned release does not stop the rest; the first error (or an `AggregateError`) is thrown at the end.

**Owned resources and the bindings.** Every binding is disposable the same way: `attachInput(...)` returns a function that detaches when called (as before) and is also a `Disposer`; `createDomRenderer` has `dispose()` (and `destroy()` as an alias), after which `commit` is ignored; `attachSync`, `attachPopouts`, `createPalette`, `attachDirection` and `attachStage` have `dispose()` with `detach()` as an alias. A stage's `dispose()` releases its bindings last in, first out, also cancels its queued frame and never disposes the manager it was given. `createFrameScheduler()` gained `cancel()` and `flush()`, and `schedule(task)` returns a cancel token for that one task.

```js
using wm = createWindowManager({ history: true });
using stage = attachStage(host, { wm });      // disposed first (reverse order), the manager second
// reconnect with fresh resources: dispose the stage, attach another to the same manager
stage.dispose();
const next = attachStage(host, { wm });       // renders the current state at once
```

## Observing one window or a selection

For an inspector that must not redraw on every manager event:

| Member | Description |
| --- | --- |
| `observeWindow(target, listener, options?)` | `target` is an id or a [window reference](#window-references). `listener(change, info)` runs when that window's **record** changes: `change` is `{ id, exists, window, previous, kind }`. |
| `observeSelector(selector, listener, options?)` | `listener(value, previous, info)` runs when `selector(state)` changes. |
| `subscribeWindow(...)`, `subscribeSelector(...)` | The same, returning an unsubscribe function. |

`info` is `{ state, events, command, initial }`: the notification that caused the delivery. `options` are `{ initial?, schedule?, equals?, onError? }` (`observe` takes the first two).

- **Initial delivery.** Off by default. With `initial: true` the current value is delivered before the call returns (`kind: "initial"`, `previous` `undefined`, `info.initial` `true`).
- **Previous and next.** `previous` is the last value *delivered* (the value at subscription for the first delivery), so a listener always sees the true transition even if the manager notified several times in between.
- **Missing versus unchanged.** A window that does not exist is `exists: false`, `window: undefined`. A window that did not change delivers *nothing*. They are never confused: the `kind` is `"initial"`, `"added"` (the id has a window now), `"removed"` (it has none) or `"changed"`.
- **Close, ID reuse and undo.** Identity is the id (as for references). Closing delivers `removed`; creating a window with that id later delivers `added`. Inside one transaction, close plus re-create is a `changed` with `reused: true` (a different window that has the same id), delivered even if the record came back equal. Undo, redo and `load` replace the state and deliver whatever that does to the record (`added` for a restored window, `changed`, `removed`).
- **Equality.** `equals` is `"is"` (`Object.is`, the default for a selector), `"shallow"`, `"deep"` (structural, the default for a window record) or `(a, b) => boolean`. A delivery happens only when the value differs from the last delivered one.
- **Selector errors.** A throwing selector (or `equals`) never reaches the command that triggered it and never closes the observation. The error goes to `onError(error)`, or is rethrown asynchronously (`queueMicrotask`) without it; the value counts as unchanged, and the next read that works is delivered normally.
- **Unrelated changes.** Focus changes, other windows' edits and config changes deliver nothing to a window observation. The record does not hold focus; to watch focus, select it: `observeSelector((s) => s.focus.window, ...)`.
- **Atomic batches.** A `transaction`/`batch` notifies once, so a targeted observation gets one delivery with `previous` from before the whole step. A rolled-back one notifies nobody targeted (the rejection is a full-listener matter).
- **Reentrant updates.** A listener may dispatch. Delivery is depth-first and always reads the *current* state, so a later listener never sees a stale value or one it already got.
- **Scheduling.** With `schedule`, a burst of edits is one delivery with the last value; a burst that returns to the last delivered value delivers nothing; an unchanged selection schedules no work at all; an edit made by a scheduled listener is delivered by a later task, never recursively. `flush()`, `cancel()` and `dispose()` work as above.

```js
using inspector = wm.observeWindow(wm.ref("editor"), ({ exists, window }) => show(exists ? window : null), { initial: true });
wm.observeSelector((s) => s.windows.editor?.title ?? null, setTitle, { schedule: frame });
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
| `undoLabel`, `redoLabel` (getters) | The name of the step `undo()`/`redo()` would take: a transaction's `name`, a checkpoint's `label`, else the [command catalog](./palette.md) title (several commands: the first title and `(+n more)`), else the command type; `"Load state"` for a `load()`; `null` when there is no step. Ignored commands never become the label. |
| `canUndoWhere(where)`, `canRedoWhere(where)` | Whether an undo (redo) step exists whose commands satisfy `where`; see [Undoing only some steps](#undoing-only-some-steps). |
| `log` (getter) | The commands applied since `origin`, excluding undone ones. A gesture contributes its coalesced commands. Ignored commands (`history.ignore`, `history: false`) are included. |
| `origin` (getter) | The state `log` replays from: the initial state, or the last successfully `load()`ed one. |

The invariant: `replay(wm.origin, wm.log)` deep-equals `wm.getState()`, through undo, redo, gestures and loads. Without the `history` option there is no undo, but the log is still kept.

Only commands that change state are recorded: a rejected or `unchanged` command leaves history, the log and subscribers alone (the one exception is [`history/checkpoint`](#hosts-that-record-their-own-undo-steps), which is never `unchanged`). A transaction is one step (see [Transactions](#transactions-and-simulation)); `simulate(command, options)` is a `TypeError` (the second argument is a state); undo and redo move over it whole, `undo({ where })` matches on any of its commands, and a new step clears redo (and `redoLabel`). History traversal is by whole steps: a step is never partly undone. History entries are whole states (`createHistory`/`record`/`undo`/`redo` are also exported for use with any reducer; see below). The default limit is 100 steps.

### Hosts that record their own undo steps

A host often has changes that window-algebra does not hold (a text edit, an agent step) but wants on the same undo stack as the layout. Since 0.2.0 a command that changes nothing is `unchanged` and leaves no step, so such a host cannot borrow one. `wm.checkpoint(label?, meta?)` (the command `history/checkpoint { label?, gesture? }`) records exactly **one undo step with no change to the state** (the state is a new object with equal content, so it is never `unchanged`); the step is logged, replays to an equal state, and shows `label` in `undoLabel` / `redoLabel` (without one, the catalog title "Checkpoint"). It also works on the staged manager inside `transaction` and `simulate` (`tx.checkpoint("note")`), where it is part of the transaction's single step.

```js
const wm = createWindowManager({ history: true });
const external = [];                                    // the host's own undo actions, one per checkpoint

const edit = (label, apply, revert) => {
  apply();
  wm.checkpoint(label);                                  // one undo step for what the host just did
  external.push({ revert, redo: apply });
};

// Mirror the manager's history onto the host's own actions: undo and redo
// notify `history/changed`, and a checkpoint announces itself as `history/checkpointed`.
wm.subscribe((state, events, command) => {
  for (const event of events) {
    if (event.type === "history/checkpointed") { /* a step was recorded; command.label is its name */ }
    if (event.type === "history/changed") { /* run the matching host action: compare wm.undoLabel / wm.redoLabel */ }
  }
});
```

What it does and does not do:

- Undoing the step restores the state before it (equal content); window-algebra never runs the host's action. The host attaches its own by listening: a `subscribe` listener sees `history/checkpointed` (with the dispatched command as its third argument) when the step is recorded and `history/changed` after an undo or redo, and `wm.log` holds the `history/checkpoint` command, so the host can match its action to the step by `label`, by a token in a gesture, or by counting checkpoints in the log.
- `history: false` on the command (`wm.checkpoint(label, { history: false })`) and `history.ignore` (`"history/checkpoint"`, `"history/*"`, a predicate) apply as for any command: it is logged and applied but is not a step. `history: true` on the command wins over `ignore`.
- A checkpoint carrying the token of the open `gesture` coalesces into that gesture's step (several checkpoints in a row with one token are one step). A gesture step holding other commands is labelled by its commands as usual.
- With `history` off there is no step to record; the checkpoint is still applied, logged and announced.
- `label`, if given, must be a non-blank string of at most 128 characters, like a transaction `name` (`invalid-label`).
- **Inside a gesture** the step is named by all its commands: a checkpoint followed by a move under one token reads "Drag note (+1 more)" (the first command's name decides which comes first), a move followed by the checkpoint reads "Move window (+1 more)".
- **Sync is per tab.** With `attachSync` a checkpoint reaches peers as an equal state, which a follower adopts without recording a step (a snapshot from a peer is not a command of its own history); each tab's checkpoints, undo stack and host actions are local to it. `attachPopouts` ignores it.
- **A palette or UI that mirrors steps** can hide it: `paletteEntries(state, { exclude: ["history/checkpoint"] })` (or `createPalette({ exclude })`), since it is a command for hosts to send, not for people to pick.

### Keeping commands out of undo

In an editor, clicking a window to select it should not be what Cmd+Z undoes. Name the command types that should be applied but never become an undo step:

```js
// runnable
import { createWindowManager } from "@johnhenry/window-algebra";

const wm = createWindowManager({
  history: {
    limit: 200,
    ignore: ["window/focus", "window/blur", "window/raise", "window/lower", "focus/next", "focus/previous"],
  },
});
wm.create({ id: "a", mode: "floating", placement: { x: 0, y: 0, width: 100, height: 100 } });
wm.create({ id: "b", mode: "floating", placement: { x: 0, y: 0, width: 100, height: 100 } });

wm.move("a", { x: 10, y: 10 });
wm.focus("b");          // applied, logged, notified; no undo step
wm.move("b", { x: 300, y: 50 });
wm.undo();              // undoes the move of b
console.log(wm.getState().windows.b.placement.x === 0);
wm.undo();              // undoes the move of a (and with it the focus of b, see below)
console.log(wm.getState().windows.a.placement.x === 0);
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

## Gesture intent

A final rectangle cannot say which edge the user grabbed. The input adapter (and any host) attaches an **intent** to the `window/move` and `window/resize` commands of a floating gesture; custom handlers and policies read it as `command.intent`.

```js
{ id: "g12.4",                       // stable for the whole gesture: the command's `gesture` token
  kind: "move" | "resize" | "snap",  // snap: a zone commit (a resize a snap path proposed)
  phase: "start" | "update" | "commit" | "cancel" | "restore",
  edge: "se",                        // resize only: the grabbed edge or corner, physical (on screen); "pinch" for a two-finger pinch
  logical: { inline: "end", block: "end" },   // the same edge in the writing direction
  origin: { x, y, width, height },   // the placement the gesture began from, as stored (never mirrored)
  source: "mouse" | "touch" | "pen" | "keyboard" | "programmatic",
  direction: "ltr" | "rtl" }
```

- **Phases are a field, not commands.** `start` is the first geometry command of the gesture, `update` the rest, `commit` one final geometry command on release carrying the current geometry (a policy may settle it, snap-on-release, otherwise it changes nothing and leaves no history, log entry, render or notification), `cancel` the command that puts the window back (Escape, `pointercancel`, a lost pointer capture; both moves and resizes, and a pinch), and `restore` a put-back for another reason (a window dropped on another workspace goes back to where it was before it moves there). Policies are never consulted for `cancel` or `restore`. All of them share the gesture's `gesture` token, so a whole gesture is still **one history step and one log entry** (see [Gestures](#gestures)). A press that never moves sends nothing.
- **A cancel puts everything back in one command.** The adapter remembers the placement of every window when the gesture begins and which ones a policy moved along with the dragged window (`result.policies.companions`). A `cancel` (or `restore`) command carries `restore: { [id]: placement }` for those, so the dragged window and its companions go back **atomically, in one logged command**, and `replay(wm.origin, wm.log, wm.extensions)` lands on exactly the state the live manager reached. A host that cancels by hand with companions in play passes `restore` itself; a window that was closed meanwhile is skipped, a malformed entry rejects the command (`invalid-geometry`) and keeps the state.
- **A refused commit is cancelled.** If the manager rejects the `commit` command (a requirement or a policy), the adapter sends a `cancel` (with the same `restore`) so the window does not stay in the violating place. The gesture is still one history step: the undo goes back to where it began. The same holds for a refused snap or drop.
- **A lost pointer is a cancel.** `lostpointercapture` on the element that captured the gesture's pointer (the handle, or the root for a tiled/tab drag) while the gesture is going cancels it. The event that follows our own release after `pointerup` is ignored.
- **Pinch.** A two-finger pinch (`attachInput({ touch: true })`, both pointers touch) sends `start`, `update` and `commit` (or `cancel`) with `kind: "resize"`, `source: "touch"` and `edge: "pinch"`: no single edge is grabbed (every edge moves, the window scales around the fingers' midpoint), so `logical` is `{}`, and a policy that needs an anchor reads `ctx.intent.origin`.
- **Coordinates.** `origin` and every geometry are stage units: on a transformed stage (`coordinates`) a screen-pixel drag is divided by the scale. `x` is measured from the inline-start edge, so under `rtl` the origin is *not* mirrored; `edge` stays physical (the east grip of an `rtl` window is its inline-start edge, `logical.inline: "start"`).
- **Keyboard.** `Alt+Shift+Arrow` and `Ctrl+Alt+Shift+Arrow` (`attachInput({ keyboard: true })`) each send one command with its own intent: `phase: "commit"`, `source: "keyboard"`, a fresh `id`, no `gesture` token (so each press stays its own undo step), and for a resize the physical edge that moves (`e`, or `w` under `rtl`, for the horizontal arrows; `s` for the vertical ones).
- **Programmatic.** `wm.move`, `wm.resize`, `wm.edit` and hand-written commands carry no intent unless you pass one (`wm.move(id, patch, { intent })`). Policies then see one implicit step: `{ kind: "move" | "resize", phase: "commit", source: "programmatic", implicit: true }`.
- A malformed intent is an `invalid-intent` rejection. `createGestureIntent`, `validIntent`, `logicalSides`, `GESTURE_KINDS` (`"move"`, `"resize"`, `"snap"`), `GESTURE_PHASES`, `GESTURE_SOURCES` (`"mouse"`, `"touch"`, `"pen"`, `"keyboard"`, `"programmatic"`) and `RESIZE_EDGES` are exported (`RESIZE_EDGES` includes `"pinch"`; `GESTURE_PHASES` includes `"restore"`). `origin` is typed `Partial<Placement>`.

## Geometry policies

`createWindowManager({ policies })` is the one documented, deterministic composition point for the geometry a **floating** window is proposed to take: `window/move`, `window/resize` (so every resize edge, the keyboard, `wm.edit` and the **snap** commit) and `window/detach` (a tiled window becoming floating). Tiled windows are positioned by their layout and never reach a policy. `policies` must be an array when given: anything else (`{}`, a number, `true`, `null`) throws `TypeError` from `createWindowManager` and `createGeometryPipeline`. Without policies the pipeline has no opinion: the command is exactly what it would have been and no result gains a `policies` field (the pipeline is still installed, because it carries the adapter's edge magnet; see below).

```js
const wm = createWindowManager({
  policies: [
    { name: "grid", prefer: (r) => ({ x: Math.round(r.x / 20) * 20, y: Math.round(r.y / 20) * 20 }) },        // a preference
    { name: "bounds", kind: "requirement", constrain: (r) => ({ x: clamp(r.x, 0, W - r.width) /* … */ }) },   // a requirement
    { name: "link", prefer: () => null, companions: (r, ctx) => ctx.id === "a" ? { b: { x: r.x + r.width + 10 } } : null },
  ],
});
```

The pipeline is a set of command handlers wrapping the built-in ones (and a host's own `extensions` for the same types, which it calls last), so it works anywhere `extensions` do: `createGeometryPipeline(policies).extensions` goes to `update`, `batch` and `replay` too, with no manager. It imports nothing outside this package; a solver (Constrain, say) is just a policy someone writes.

**Order of evaluation** for one proposal (the command's fields over the window's current numeric placement):

1. Tiled windows, and `cancel` and `restore` phases (the windows go back exactly, `command.restore` included), skip everything: `result.policies.bypassed` says `tiled`, `cancel` or `restore`. A command the built-in handler would refuse (unknown window, invalid values, bad intent) is refused by it (`bypassed: "missing"` for an unknown window).
2. `applies(ctx)` filters policies; `command.bypass` (`true`, or names) skips **preferences** only.
3. **Preferences answer, whole answers are weighed** (`prefer(rect, ctx)` returns the fields it wants; an answer is an **atomic group**). Answers are taken by `weight` (default 1) descending, a **tie going to the policy listed first**. An answer is accepted only if none of its fields was already decided, **with another value**, by a heavier accepted answer; otherwise the **whole answer is suppressed** (`outweighed`, `fields` lists all of them) and reported. A preference that answers with the value that was requested still **votes**: it decides that field, so a heavier "keep it at 100" beats a lighter grid that wants 96, whatever was requested. Answers that agree on a field's value do not clash. So a policy that answers `x` and `width` together (a west-edge resize that keeps the east edge fixed) is never half applied: with `anchor` (weight 1, `{ x, width }`) against `gridx` (weight 2, `{ x }`), `gridx` decides `x`, `anchor` is suppressed entirely and `width` is the requested one (the east edge moves); with `anchor` heavier, its whole answer is accepted, the east edge stays fixed and `gridx` is suppressed. The adapter's **edge magnet** is a built-in preference named `magnet` (weight 1, listed after every host policy, so an equal-weight host policy wins a tie; give a rival a weight under 1 to lose to it). It takes part only for a command that carries `magnet: { distance, targets }`, which the input adapter sets when `config.snap.magnet` is on, and can be bypassed by name like any preference. The name `magnet` is reserved.
4. **Requirements repair**: each `constrain(rect, ctx)` runs in list order, repeatedly, until they all agree (at most one pass per requirement plus one). Then the window's own size limits are applied (see [the joint proposal](#the-joint-proposal-ctxproposal-ctxroot-and-checkall)) and the requirements consulted once on the limited rect, and **every** requirement's `check` runs on the final rect. So a preference, listed before or after, cannot undo a requirement.
5. **Companions**: `companions(rect, ctx)` of the policies in effect return edits to *other* floating windows (`{ [id]: partialRect }`), derived from the final rect. Requirements repair and check them too (`ctx.companion = { of, depth, path }`, and `ctx.kind` is the companion's own edit kind, `resize` when its size changes, else `move`). By default only the edited window's own companions are followed; `companionDepth` follows chains ([below](#companions-of-companions)). The companion's own size limits are applied by the built-in handler, so its **stored** placement is checked against the requirements again; one that no longer holds (a `minWidth` that pushes it past the stage) rejects the whole command (`conflict`, `detail.companion`) and keeps the state.
6. The command (with the composed fields) goes to the built-in handler, so the window's size limits, including rule-applied ones, still apply; requirements are checked once more against what was **stored**.

Everything is one handler result: one event per window, one log entry, one undo step, one notification. Any failure rejects the whole thing and keeps the state, which is what makes multi-window edits atomic (they are also atomic inside `transaction` and `batch`).

`POLICY_KINDS` lists the two kinds (`"preference"`, `"requirement"`) and `PIPELINE_COMMANDS` the three command types the pipeline handles (`window/move`, `window/resize`, `window/detach`).

Policy fields: `name` (unique), `kind` (`"preference"` default or `"requirement"`), `weight` (preferences), `prefer`, `constrain`, `check`, `checkAll` (requirements; [below](#the-joint-proposal-ctxproposal-ctxroot-and-checkall)), `companions`, `applies`. A `prefer`/`constrain` answer is a partial `{ x, y, width, height }`; a move cannot change size and a field that is not a number (`"center"`) is closed, so those entries are ignored. `check` returns `true`, `false` or `{ ok, reason?, detail? }`; a failed check is always rejected as `policy-violation` (`conflict`) with the check's own `reason` in `detail.reason` (a reason of your own can never collide with a built-in one such as `unknown-window`). Policies must be pure functions of their arguments (`rect`, `ctx = { state, id, root, proposal, window, kind, intent, command, current, requested, companion?, stored? }`; `checkAll` gets a [`JointContext`](#the-joint-proposal-ctxproposal-ctxroot-and-checkall) instead): the log keeps the last command of a gesture and a replay must land on the same state. What a policy is handed is a copy it cannot change: `ctx.command` and `ctx.intent` are frozen copies, `ctx.state` and `ctx.window` are read-only views (writing throws, and the policy faults with `policy-threw`), `rect`, `current` and `requested` are frozen. Policies run on **every `pointermove`** of a gesture, so keep them cheap (no allocation-heavy search, no I/O).

**Rejections** (all `command/rejected`; the result is `{ ok, outcome, reason, category, detail? }`, there is no `code`): `policy-violation` (a `check` failed; the check's own reason is `detail.reason`; `conflict`), `incompatible-requirements` (requirements that keep changing each other's result, a repaired rect that fails its own check, or one a window's own size limit (`constraints`) clamps away again, root or companion; `conflict`; `detail.policies`), `unknown-window` (a companion that does not exist; `missing`), `companion-not-floating`, `conflicting-companions` (two policies ask different values of one companion field; `conflict`) and `companion-cycle` (a chain of companions came back to a window with different values; `conflict`; `detail.path`), `invalid-policy-result` and `policy-threw` (a policy returned something unusable, or threw: in `prefer`, `constrain`, `check`, `companions`, `applies`, or while its answer was read, a throwing getter included; `failed`; `detail.policy` and `detail.hook`).

**What can be bypassed.** Preferences only: by `bypass` on the command, by `applies`, or because a requirement overrode them. Requirements always hold; naming one in `bypass` is ignored and reported (`refusedBypass`). A soft preference that cannot be satisfied (a requirement moved its value, or a heavier one won) is never an error: it is *suppressed* and the result is `adjusted` (`edits` say what was asked and what was accepted).

**Effective and suppressed policies** (for `explain`): every geometry result carries

```js
result.policies = {
  kind: "move", phase: "update",
  effective:  [{ name: "grid", kind: "preference", weight: 1, fields: ["y"] }, { name: "bounds", kind: "requirement", fields: ["x"] }],
  suppressed: [{ name: "grid", kind: "preference", reason: "overridden", fields: ["x"], by: "bounds" }],
  // also: bypassed ("tiled" | "cancel" | "restore" | "missing"), refusedBypass, companions, hops (with companionDepth above 1)
};
```

`reason` is `bypassed`, `not-applicable`, `outweighed` (with `by`), `overridden` (with `by`: the requirement), `tiled`, `cancel`, `restore` or `missing`. A `detach` edit lists only what the command asked for: a tiled window detached with no position is `applied`, not `adjusted`, wherever a policy puts it. Batch and transaction `steps[i].policies` carry the per-step report, `simulate` returns exactly what a dispatch would commit (same pure function), and `wm.policies` / `describePolicies(policies)` list the registered policies as data.

**With rule policies (continuous rules and overrides).** The pipeline does not touch `draggable` or `constraints`, so a user's override of a rule-governed field is untouched and `window/release-override` behaves as before. A rule-applied (or overridden, user-set) size limit still clamps the composed proposal in the built-in handler; the requirements are re-checked on the stored geometry, so a limit cannot slip a violation past them.

**Replay.** The log holds the commands as dispatched, not the composed ones: replay with the same policies, `replay(wm.origin, wm.log, wm.extensions)`.

### Companions of companions

By default a policy's `companions` hook runs for the edited window only: a chain a, b, c stops at b. `createWindowManager({ companionDepth })` (and `createGeometryPipeline(policies, { companionDepth })`) follows the chain: with `companionDepth: 3`, the `companions` hooks of the same policies are asked about each companion in turn, up to 3 hops from the edited window. `1` is the default (the behaviour above); the most is `MAX_COMPANION_DEPTH` (16); anything else is a `TypeError` where the pipeline is built. It is opt-in because every hop calls every active policy's hook once more.

- **Bounded and deterministic.** Hops are followed breadth first, level by level, in policy order and in the order each policy names windows, so the order of edits, events and `edits` is the same on every run. A window takes part once: a window already in the chain is never edited a second time. The hooks of the windows at the last depth are not asked, so a chain longer than `companionDepth` simply stops there (`policies.depthLimitReached` says the last hop was reached; pick a depth that covers the longest chain you write).
- **Cycles.** A hook that names a window already in the edit (an earlier hop, or the edited window itself) is dropped when it asks for what the window already has (a cycle that converges), and rejected `companion-cycle` (`conflict`, `detail: { policy, id, field, path }`) when it asks for something else and the window is on the path that led here; a window reached by two different routes with different values is `conflicting-companions`, as at depth 1. Naming itself is `invalid-policy-result`, as at depth 1.
- **Atomic.** Every hop is computed and settled before anything is applied; one rejection anywhere (a requirement that fails for a far window, a size limit that pushes it out of bounds, a window that is missing or tiled) rejects the whole command and keeps the state. One command, one event per window, one log entry, one undo step.
- **Requirements hold for every window.** Each companion, at any depth, is repaired by the requirements' `constrain` and checked by their `check` with `ctx.companion = { of, depth, path }` (`of`: the window it hangs off, `depth`: hops from the edited window, `path`: the ids from the edited window to it), and its stored placement is re-checked after its own size limits.
- **Replay-stable.** It is the same pure function of the state, the command and the policies; `replay(wm.origin, wm.log, wm.extensions)` lands on the same state. A gesture's cancel restores every hop (`result.policies.companions` lists them all). **The depth is in the log:** when any policy has a `companions` hook, the manager logs every `window/move`, `window/resize` and `window/detach` with the `companionDepth` it ran at, and a pipeline follows a command's own `companionDepth` (1 to 16) over the one it was configured with, so a replay under another configured depth still lands on the same state. A manager with no companion policy logs commands exactly as given.
- **The report names each hop.** With `companionDepth` above 1 `result.policies.hops` is `[{ id, of, depth, policies }]` in the order applied, next to the flat `companions`, and `result.policies.depthLimitReached` is `true` when a window was moved at the last allowed hop: those windows' own `companions` hooks were not asked (see above), so if the chain is longer it was cut there. It is a "may have been cut", not a proof (the hooks are not run to find out).

```js
const chain = { name: "chain", prefer: () => null, companions: (r, ctx) => ({ a: { b: { x: r.x + 110 } }, b: { c: { x: r.x + 110 } } })[ctx.id] };
const wm = createWindowManager({ policies: [chain], companionDepth: 2 });
wm.move("a", { x: 20 });   // b and c follow; result.policies.hops = [{ id: "b", of: "a", depth: 1, … }, { id: "c", of: "b", depth: 2, … }]
```

### The joint proposal: `ctx.proposal`, `ctx.root` and `checkAll`

A policy hook sees one window at a time, but a requirement such as "these two windows keep their distance" is about the whole edit. Every hook (`applies`, `prefer`, `constrain`, `check`, `companions`) therefore also gets, in `ctx`:

- `ctx.root`: the id of the window the command edits (`ctx.id` is the window the hook is about: the same, or a companion).
- `ctx.proposal`: a **read-only** map `{ [windowId]: rect }` of the edit as it stands where the hook runs: the root's rect and every companion already decided, with `ctx.id` at the rect the hook is looking at. In `prefer` that is the root's requested rect; while the root is settled, the root at the rect being repaired or checked; while a companion is settled, the root's final rect (already limited by the root's own size limits: `constraints`, rule-applied and overridden ones included), the companions decided before it (each limited too) and the companion at its proposed rect. Size limits are applied to a window's rect right after its requirements settle and **before** anything is derived from it, so a width-link companion of a root capped at `maxWidth: 120` is asked for 120, not for the uncapped request. A policy cannot change it (writing throws and the policy faults with `policy-threw`, like `ctx.state`). A companion's `check` can therefore verify the joint placement, not only its own rect. A policy cannot change it (writing throws and the policy faults with `policy-threw`, like `ctx.state`). A companion's `check` can therefore verify the joint placement, not only its own rect.

```js
const keepAligned = {
  name: "aligned", kind: "requirement",
  check: (rect, ctx) => ctx.id !== "b" || !ctx.proposal.a || ctx.proposal.a.y === rect.y,   // b's check reads a's final rect
};
```

A check on a companion sees only what was decided before it. For a verdict over the **whole** final edit, a requirement may have `checkAll(ctx)`:

- **When it runs.** Once per accepted command, last (after the command's handler, its size limits and the continuous rule policies), **when the command changed the rect (`x`, `y`, `width`, `height`) of at least one floating window**, a window positioned by its `placement`. A window that is created floating counts (its rect is new); a `window/move`, `window/resize` or `window/detach` always counts. Every other command that changes a rect counts too: a cancel or restore (whose rects are judged, see below), `window/set-constraints` that clamps a size, `rules/set` and `config/set` when continuous rules change a placement, the mode changes that set a rect, and the same inside `batch`, `transaction`, `simulate`, `explainCommand` and replay. A command that changes **no** floating rect does not run it: minimize and restore, maximize and unmaximize, `window/move-to-workspace`, `workspace/activate`, `window/toggle-floating` and the other status, workspace or mode changes that leave every rect alone, a title, extension data or focus. (So a link that is already broken, because it was set after the windows moved, does not block an unrelated minimize.) It never runs for a rejected command, and not twice for one command.
- **What it sees.** `ctx.state` is the state **before** the command (read a window the command did not change from it); `ctx.proposal` holds the floating windows the command changed, as they will be stored (for `window/move`/`resize`/`detach` also the edited window and every companion, any depth); `ctx.command` is the frozen copy of the command, the same object in every hook of this command (a stable `WeakMap` key); `ctx.root` and `ctx.id` are the window the command names (`undefined` when it names none); `ctx.kind` is `move`, `resize`, `snap` or `detach` for those commands and `"other"` for any other; `ctx.changed` is the frozen array of the window ids whose rect changed (for a detach, the detached window); `ctx.stored` is `true`.
- **Provenance: `ctx.settled`.** `{ [windowId]: { requested, final, changedBy, askedBy? } }` for every window in `ctx.proposal`: `requested` is what was asked of it (the edited window's request, or the rect a policy's `companions` asked for), `final` what is stored, `changedBy` the policy names (and `"size-limits"`) that made `final` differ from `requested`, and for a companion `askedBy` the policies whose `companions` asked for it. A window changed by anything else (`set-constraints`, a rule) has `requested` equal to `final`, and `changedBy: ["size-limits"]` when its limits changed. This is how an adapter names the policy that broke a link (`detail.blockedBy`).
- **Verdict.** It answers like `check`: `true`, `false` or `{ ok, reason?, detail? }`. A failure rejects the **whole command** (`policy-violation`, `conflict`, `detail: { ...detail, policy, reason? }`: `policy` is always the policy's name and cannot be overridden by what the verdict carries), keeps the state, and is atomic in `transaction`/`batch`. It is a requirement hook: it cannot be bypassed, `applies(ctx)` can switch it off (for a command that is not move/resize/detach it gets this joint context: `ctx.kind` is `"other"`, and when the command created the window `ctx.window` is the window as created, not undefined), a throw is `policy-threw` (`detail.hook: "checkAll"`), and a requirement may have `checkAll` alone. Like every hook it must be a pure function of `ctx` (it can read the [extension-data slot](./extensions.md) through `ctx.state.extensions[ns]?.value`).

```js
// a host requirement clamps a companion: the link a and b were meant to keep no longer holds, so the edit is refused
const rectOf = (ctx, id) => ctx.proposal[id] ?? ctx.state.windows[id]?.placement;   // a window the command did not change is read from the state
const linked = { name: "links", kind: "requirement", checkAll: (ctx) => rectOf(ctx, "a").x === rectOf(ctx, "b").x ? true : { ok: false, reason: "link-broken", detail: { blockedBy: ctx.settled.b?.changedBy } } };
```

**Cancel and restore.** A cancel (`intent.phase: "cancel"`) or restore puts windows back and consults no preference. What happens to its rects depends on whether the manager recorded where the gesture began.

- **With a record** (the manager saw the gesture's first geometry command, the one carrying a `gesture` token; up to 64 gestures are remembered, the oldest forgotten first), the command is executed **as "go back to the recorded start"**: the manager substitutes the recorded placements itself, non-numeric values such as `"center"` included, for the command's own `x`/`y`/`width`/`height` and for every `restore` entry of a recorded window, and ignores the numbers the caller sent. It never refuses because the caller's numbers differ. The substituted command is what is logged (with `gestureStart` naming the windows it substituted, which the manager always overwrites), so a replay agrees. Where the gesture began needs no check; `checkAll` still runs when a rect changed.
- **Without a record** (the state was loaded, restored, undone, redone or reset mid-gesture, a 0.2.0 log with a bare cancel is replayed, a cancel carries no `gesture` token or one the manager never saw, or the bare pipeline runs with no manager), the caller's rects are accepted but **judged like any other edit**: every requirement's `check`/`constrain` must hold for each rect that changes a window, and `checkAll` runs on the result, so a restore is no way round a requirement. A failure is rejected with the normal policy reasons (`policy-violation`, `incompatible-requirements`, `detail.companion` for a `restore` entry). A put-back that changes nothing is a no-op, never a rejection. `load`, `restoreState`, `undo`, `redo` and `reset` mark every remembered gesture as lost (a later command with the same token does not record the present as the start); a new `start` phase records again.
- A `transaction`/`batch` records starts on its own copy of the map and hands it back only when it commits; `simulate(fn)` never writes to the live map. The input adapters and edit sessions always send the token.

## Edit sessions: `beginEdit`

A custom resize grip, keyboard resizing or a script should get what a pointer drag gets: intent, the geometry policies, partial edits, one undo step. `wm.beginEdit(target, options)` starts an **interactive edit session** of a floating window; the session is a handle with `update`, `commit`, `cancel` and disposal. Source: `src/edit-session.mjs` (the manager hands it `dispatch`) and `src/interaction/edit.mjs` (the pure geometry).

```js
using edit = wm.beginEdit("editor", { kind: "resize", edge: "se", label: "Resize editor", aspect: true });
if (!edit.ok) return report(edit.reason);          // a closed session carrying the rejection
for (const pointer of pointers) edit.update({ dx: pointer.x - start.x, dy: pointer.y - start.y }, { aspect: pointer.shift });
edit.commit();                                    // one undo step named "Resize editor"; leaving the block without it cancels
```

**Options** (`TypeError` when malformed): `kind` (`"move"` default, or `"resize"`; `EDIT_KINDS` lists both), `edge` (resize: `n s e w ne nw se sw`, default `se`, physical like the intent's), `label` (the history label, 1 to 128 characters; default the command's own title), `source` (the intent's source, default `programmatic`; `keyboard`, `touch`, `pen`, `mouse` for a control that stands in for them), `magnet` (`{ distance, targets }` for the built-in magnet, as on a pointer gesture) and the modifiers `axis`, `aspect`, `center`, `bypass` (`EDIT_MODIFIERS` lists the four), which are the defaults for every update.

**`update(input, modifiers?)`.** `input` is either a pointer-style displacement `{ dx, dy }` (**totals since the session began**, physical: positive is right and down on screen, also under `rtl`; a component you omit keeps its last value) or absolute fields `{ x, y, width, height }` (a move takes `x` and `y`; the fields merge into the session's running request, later ones win, as `wm.edit`'s partial patches do). Mixing the two in one call, an unknown field or a size on a move is a `TypeError`; an invalid value (`NaN`, a delta with no number to start from) is a rejection (`invalid-geometry`). Each update is one ordinary `window/move` or `window/resize` carrying the session's gesture token and an intent (`start` for the first update that changed something, then `update`), so the [geometry policies](#geometry-policies) shape it exactly as they shape a pointer drag, and the result is the usual one (`outcome`, `edits`, `policies`) plus `proposal`, the geometry the modifiers produced. An update that changes nothing sends no command. **A refused update** (a requirement, a size that cannot be) leaves the state and the session as they were: the next update may succeed. `modifiers` apply to that update only (a modifier key pressed mid-drag): the same `axis`, `aspect`, `center`, `bypass`.

**Precedence** (each line wins over the ones below it; the pure version is `proposeEdit`):

1. **Requirements, size limits.** The window's own `constraints` (rule-applied ones included) and the policy pipeline run after the proposal and are never overridden by it. The proposal is clamped to the size limits before anchoring and centering, so the anchored edge stays exact when a limit binds.
2. **`axis`** (`"x"` or `"y"`): a move keeps the other coordinate; a resize changes only that dimension. A locked dimension never changes, so it also outranks `aspect`.
3. **`aspect`** (resize; `true` keeps the starting ratio, a number is a width / height ratio): the dimension the pointer is not leading follows. An `e`/`w` edge leads with width, `n`/`s` with height, a corner with the dimension that changed more in proportion.
4. **`center`** (resize): the window's center stays put and a displacement counts twice (the opposite edge mirrors the grabbed one); an absolute `width`/`height` is the final size and the center stays. It is applied after `aspect`, so the ratio survives, and it replaces anchoring.
5. **Opposite-edge anchoring** (resize, the default): the edge opposite the grabbed one stays put (a `w` or `n` edge moves `x` or `y` with the size). Under `rtl` the physical edge is flipped into placement coordinates, where `x` is measured from the inline-start edge. **It holds when a requirement changes the size too**, not only a size limit: after the requirements settle, the geometry pipeline recomputes `x`/`y` from the fixed edge (or, for a centered resize, the fixed center) at the size the window really gets, for any resize that carries an intent with an edge (a pointer drag included). Only a resize that really was anchored that way is adjusted, and a requirement that moves the position itself wins (and is checked again).
6. **Explicit fields**: the `x` or `y` of an absolute patch beats a position derived by 4 or 5.

**Snap bypass.** `bypass: true` (or policy names) sends `command.bypass`, which skips **preferences** (grid, magnets) and never requirements; per update `bypass: false` turns it off again. A pointer-style snap zone is the input adapter's, not a policy.

**`commit(input?, modifiers?)`.** Ends the session and keeps it. Without `input` it sends one `commit`-phase command carrying the window's current geometry (a policy may settle it, snap on release); with `input` that is the final proposal, one command (a one-shot edit: `wm.beginEdit(id, { kind: "resize", source: "keyboard" }).commit({ dx: 10, dy: 0 })`). The session is **one history step** (the commands of a gesture collapse as in [Gestures](#gestures), and unrelated changes made in between do not split it: see "One step" below), named `label`, so `undoLabel` and `redoLabel` read it. The result is the commit's, with `outcome` for the whole session (`applied`, `adjusted` when any step was adjusted, `unchanged` when the window ended where it began), `edits` of the last proposal and `summary: { id, target, kind, label, from, to, updates, adjusted }`. A session that never changed anything commits as `unchanged` and leaves no step. **A commit that a policy refuses puts everything back** (as for the input adapter), in one command with `intent.phase: "restore"` (a put-back for a reason other than the owner cancelling), and the rejection comes back with `cancelled: true`.

**`cancel()`.** The window goes back to the placement the session began with, **and so does every window a policy moved along with it** (companions, at any `companionDepth`), in **one command** (`intent.phase: "cancel"`, `restore: { [id]: placement }`): policies are not consulted, the log replays to the live state, and nothing else is touched. Unrelated changes made while the session was open (another window moved, a focus change) stay. **A companion that something else moved after the session did stays where it is** (an unrelated change wins over a put-back; the session only undoes what it did), and the result's `unrestored` lists those ids (`[]` when every companion went back). The session leaves **no history step and no log entry** (see "One step").

**One step.** However many unrelated commands, transactions or pointer drags of other windows happen while a session is open, the session is one history step. When it ends, the log from its first command on is rebuilt from the state it started from: the unrelated changes in their original order (each still its own undo step), then, on commit, the session's commands as one labeled step after them; on cancel nothing of the session. The rebuilt log must reach the live state (it does for changes that do not touch what the session touched). When it does not (an unrelated change overwrote a companion the session had moved, say, so the order matters), the whole stretch becomes one step instead (the unrelated changes are not separately undoable then), because a step that shows an uncommitted position must never exist: **undo after a cancel never reaches a drag position, and `replay(wm.origin, wm.log)` still equals the state.**

**Closing.** `status` is `open`, then one of `committed`, `cancelled`, `disposed` (the manager was disposed: the window is put back first), `superseded` or `target-removed` (the window was closed: noticed at once; its companions stay where they were moved, and undo takes them back). `closed` is `true` for all of them. **Superseded** means somebody else took over: undo, redo, `load`, `restoreState` or `reset` replaced the state, **or a geometry command that is not the session's own edited its window** (a pointer drag from the input adapter, a plain `wm.move`/`wm.resize`, a transaction, a companion move by another window's edit: anything with a different gesture token, or none, that changes the target's geometry). The window stays exactly as that command made it and nothing is put back (the other edit is not lost to a late `cancel`); the session's earlier steps remain in history as they were. Commands on other windows, a focus change and a command that changes nothing do not supersede. **After a close, `update`, `commit` and `cancel` are rejected `edit-closed`** (`conflict`, `detail.status`): no throw and no change, so a late pointer event is harmless. A target that stops being floating (it was tiled, maximized or made fullscreen) makes `update` and `commit` reject `not-floating` but keeps the session open; one that is closed rejects `unknown-window` (`missing`) and ends it.

**Disposal.** `dispose()` and `[Symbol.dispose]()` cancel an open session and do nothing after a close (idempotent), so `using` is the safe shape: commit explicitly, and leaving the block any other way (a thrown error, an early return) cancels. `wm.own(session)` releases it with the manager, and `wm.dispose()` ends an open session `disposed`, putting its window back first. That holds wherever `dispose()` is called from, a subscriber or a `transaction` callback included: the manager ends fully disposed (a transaction whose callback disposed it keeps nothing and answers `disposed`).

**Overlapping sessions.** One session at a time per manager: `beginEdit` while another is open is refused `edit-in-progress` (`conflict`, `detail.id`: the window being edited), and the open one is untouched. It is the rule the input adapter already follows for pointers (a second pointer never stacks a gesture), and it is what keeps a session one history step. A pointer drag (or any other geometry command) of the session's own window while it is open supersedes it (above); one of another window does not.

**Refusals** come back as a closed session (`ok: false`, `status: "rejected"`, the rejection's `reason`, `category`, `state`, `events`; every method answers with it; `using` works): `unknown-window` (`missing`), `not-floating` (a window a layout positions, or one that is maximized or fullscreen), `edit-in-progress`, `foreign-reference` and `disposed`. Not available inside a `transaction`/`simulate` callback.

**The input adapter's keyboard move and resize** use the same geometry maths (`proposeEdit`: the grabbed edge, the window's size limits, opposite-edge anchoring, `rtl`) but keep their own contract (each key press is one command with `phase: "commit"`, `source: "keyboard"`, its own gesture token, so every press stays its own undo step) rather than going through a session. A custom keyboard control that wants a labeled step per press can use the one-shot `commit(input)` above; a control that handles Escape or a lost pointer capture calls `session.cancel()` (the demo's *Edit session* panel does both).

## Inspect and explain

`wm.inspect(target, { output?, stage? })`, `wm.explain(target, { topic?, output?, stage? })` and `wm.explainCommand(command)` are the pure [inspect and explain queries](./queries.md#inspect-and-explain) with what only the manager knows filled in. **They are opt-in:** the manager does not import the module (`@johnhenry/window-algebra/explain`), so `createWindowManager({ explain })` takes it (`import * as explain from "@johnhenry/window-algebra/explain"`), and without it the three methods throw a `TypeError` that says how to install it. What the manager fills in: the renderer's measurement (from `measure()`, or `measureOutput(output)` for another output; the one read at the edge, as `wm.rect` does; only `inspect` reads it, `explain` never asks the renderer to measure), whether it is **stale** (a render is still waiting in the `schedule`, so it describes the previous state), the last geometry request for the window and the registered policies. A reference works as a target; another manager's is `foreign-reference`; an unknown id is `unknown-window` (`missing`).

- **Requested, accepted, measured.** `inspect(id).geometry` keeps three things apart: `requested` is the last geometry command's request with its `edits` (what was asked, what was accepted, `rejected` with a `reason` when it was refused, `via` when another window's edit moved this one), `accepted` the stored placement, `measured` the renderer's rectangle or why there is none (`unmeasured`, `not-shown`, `stale`). The manager remembers one request per window, from `dispatch` and from committed transactions (a rolled-back one asked for nothing that was kept), and forgets them on undo, redo, `load`, `reset`, and when the window is closed; this is a diagnostic aid, not history.
- **Why.** `explain(id)` answers per topic (`geometry`, `visibility`, `focus`, `mode`, `rules`) with coded reasons: which size limits apply and whether one is binding, which rules matched, were outranked, were held off by a user's edit or are limiting, which geometry policies changed or limited the last edit and which were suppressed (bypassed, outweighed, overridden), why the window is or is not shown, why it can or cannot take focus (modal blocking included), and what positions it.
- **Before dispatching.** `explainCommand(command)` is `simulate` plus the reasons: a real dry run through the same handlers and policies a dispatch would use (`unknown-layout` and `foreign-reference` included), so `available` is exactly whether `dispatch` would accept it (`wouldBe` is what it would return: `{ ok, outcome, reason?, category?, detail?, edits?, policies? }`), `because` is the rejection or adjustment it really produced and `context` is the target's state as background. The explanation's own `ok` only says it was produced. It runs the same checks as `dispatch`, so on a disposed manager nothing is available (`wouldBe.reason` is `disposed`). It changes nothing and does not notify, render, log, touch history, or use up a rule id.
- **No fake causality.** A reason is produced from a fact in the state, a dry run or a report the pipeline made; nothing says one event "caused" another from the order they happened in, an adjusted field is only attributed to a size limit when the accepted value equals that limit and the request went past it, and the context of a rejected command is never presented as its cause.

```js
wm.inspect("editor").geometry.measured;                    // { ok: false, reason: "stale", stale: true, previous: { … } }
wm.explain("editor", { topic: "focus" }).reasons;          // [{ reason: "blocked-by-modal", effect: "blocks", modal: "confirm" }]
wm.explainCommand({ type: "window/resize", id: "editor", width: 5000 }).because;
explain.describeReason(wm.explain("editor", { topic: "focus" }).reasons[0]);   // the words, in English or from your own table
```

## Serialize and load

| Member | Description |
| --- | --- |
| `serialize()` | `JSON.stringify(getState())`. It includes `version`. A function layout spec does not survive. |
| `load(stateOrJSON)` | Accepts a state object or a JSON string. It parses and [migrates](./versioning.md) it, checks the [extension-data slot](./extensions.md#load-restore-replay-and-clone) (a malformed one is `invalid-state`) and, with the `extensionData` option, [each registered namespace's data](./extensions.md#registration), then installs it as the new present (recorded as an undo step when history is on), starts a new `origin`, renders, notifies `state/loaded`, and returns the loaded state. On failure it notifies `state/load-rejected { reason, version? }` (`invalid-json`, `invalid-state`, `future-version`, `no-migration-path`, and `invalid-extension-data` / `future-extension-version` with a `detail`), leaves the current state untouched and returns `null`. It never throws. |

## Snapshot, restore, clone and reset

Portable state and mounted surfaces are different things. **Portable** is the plain data in the state (windows, workspaces, config, rules, focus); it serializes, migrates and replays. **Mounted** is everything attached to a running page: renderers, surfaces, input adapters, subscriptions, schedulers, pending frames, `onEffect` and `onRejected`. Mounted things never go into a snapshot and are never copied.

| Member | Description |
| --- | --- |
| `snapshot()` | The portable state as detached plain data (`JSON.parse(serialize())`). The pure `snapshot(state)` and `diffStates` are unchanged. |
| `serialize()` / `load(x)` | As before: JSON, and a `null`-on-failure load. |
| `restoreState(snapshotOrJson)` | `load` with the standard result: `{ ok: true, outcome: "applied", state, events, effects }`, or a rejection (`reason` `invalid-json`/`invalid-state` with category `invalid`; `future-version` with `invalid` and `no-migration-path` with `conflict`) that leaves the manager untouched. (`restore(id)` is still the window command.) |
| `clone(overrides?)` | A new, independent manager (below). |
| `reset({ history }?)` | Back to the baseline (below). |

```js
const saved = wm.snapshot();            // keep it, store it, send it
wm.restoreState(saved).outcome;         // "applied"
wm.restoreState("{ nope").reason;       // "invalid-json"
```

**The baseline.** `wm.origin` is the manager's baseline: the state it was created with, or the last one `load`/`restoreState`/`reset` installed. `log` is what was applied since it, so `replay(wm.origin, wm.log)` always equals the state. Loading starts a new baseline; whether history is kept is decided by the `history` option, not by loading: with history on a load or restore is one undo step you can take back, and the undo stack from before it is retained.

**`reset()`.** Puts the baseline back. By default (`history: "keep"`) it is one undo step, so it can be taken back, and the log restarts. `{ history: "clear" }` forgets the undo and redo history and the log as well, leaving the baseline as the only state; `canUndo` is then `false`. When the state is already the baseline (and, for `"clear"`, there is nothing to forget) it is `unchanged`. It emits `state/reset`. A reset is **not** clearing the desktop: closing every window leaves config, workspaces, outputs and rules as they are, while a reset puts all of them back to the baseline (and so, windows too).

**`clone(overrides?)`.** A new manager over the *current* state. It shares the immutable state (so a function layout spec survives, which a JSON round trip would drop) and the configuration that is plain settings: `layouts`, `modifiers`, `extensions`, `drops`, `history` and `catalog`. It does **not** get a renderer, `renderers`, `schedule`, `onEffect`, `onRejected`, subscriptions, the log or the undo history: its `origin` is the state it was cloned at and its history starts empty (on, when the original had it on). Pass `overrides` (any of those options, plus `state`) to give it live parts of its own. Disposing either manager never affects the other.

## Rejections the manager adds

`update` cannot see the interpreter registry, so the manager refuses a layout type no interpreter knows (anything not in `LAYOUTS` or the `layouts` option). Otherwise every later render would throw in `derive`:

| Command | Checked field | Reason |
| --- | --- | --- |
| `layout/set` | `layout` | `unknown-layout` |
| `workspace/create` | `layout` | `unknown-layout` |
| `layout/toggle` | `a`, `b` | `unknown-layout` |

A function spec is never "unknown". The check also runs in `simulate`.

After `wm.dispose()` every command is rejected `disposed` (see [Subscribe, observe and dispose](#subscribe-observe-and-dispose)).

It also refuses a [window reference](#window-references) that belongs to another manager, in any command's `id`, `target`, `parent` or `anchor.to`:

| Command | Checked field | Reason |
| --- | --- | --- |
| any | `id`, `target`, `parent`, `anchor.to` | `foreign-reference` |

## Snapshot and diff

Pure, exported from the root entry:

| Export | Description |
| --- | --- |
| `snapshot(state)` | A detached plain-data copy (`JSON.parse(JSON.stringify(state))`; a function layout spec does not survive). Keep it, compare it, store it. |
| `diffStates(before, after)` | What changed, from states or snapshots: `{ empty, changes, windows, workspaces, outputs, focus, activeWorkspace, focusedOutput, config, extensions }`. |

`changes` lists every leaf difference as `{ path, op: "add" | "remove" | "replace", before?, after? }`; objects are compared key by key and arrays whole. `windows`, `workspaces` and `outputs` are `{ added, removed, changed }`: ids, and for `changed` a map from id to the top-level fields that differ. `focus` (the focused window id), `activeWorkspace` and `focusedOutput` are `{ before, after }` or `null`; `config` names the changed config keys; `extensions` is `{ added, removed, changed }` namespaces of the [extension-data slot](./extensions.md) (`changed`: present in both, value differs).

```js
const before = wm.getState();
wm.undo();
const { windows } = diffStates(before, wm.getState());   // windows.changed.a -> ["placement"]
```
