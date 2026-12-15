# Queries

[API reference](./README.md) › Queries

Read-only, pure functions over a state. They never mutate their input. Every query that is "per output" defaults to `state.focusedOutput`, so single-output code never passes an output. Sources: `src/state/queries.mjs`, `src/state/rules.mjs`, `src/state/derive.mjs` (`presentationContext`).

## Contents

- [Lookup](#lookup)
- [Outputs](#outputs)
- [Visibility and focus](#visibility-and-focus)
- [The window graph](#the-window-graph)
- [Stacking and painting](#stacking-and-painting)
- [Status sets](#status-sets)
- [Rules](#rules)
- [Inspect and explain](#inspect-and-explain)
- [presentationContext](#presentationcontextstate)

## Lookup

| Query | Returns |
| --- | --- |
| `getWindow(state, id)` | The window record, or `undefined`. |
| `activeWorkspace(state)` | The active workspace **record** of the focused output (not its id; the id is `state.activeWorkspace`). |
| `focusedWindow(state)` | The focused window record, or `undefined`. |
| `windowsIn(state, workspaceId = state.activeWorkspace)` | That workspace's window records in workspace order, including invisible ones (minimized, children of hidden parents). |
| `directionOf(state)`, `isRtl(state)` | `config.direction` (`"ltr"` when missing), and whether it is `"rtl"`. |
| `boundsOf(state)` | `config.bounds`: `"none"` for an unbounded canvas, else `"stage"` (also when the key is missing on an older saved state). |

## Outputs

| Query | Returns |
| --- | --- |
| `focusedOutput(state)` | The focused output **record** (the id is `state.focusedOutput`). |
| `outputsList(state)` | Every output record, in `outputOrder`. |
| `outputActiveWorkspace(state, outputId = state.focusedOutput)` | The **id** of that output's active workspace. |
| `outputOf(state, workspaceId)` | The id of the output a workspace belongs to. |
| `workspacesOf(state, outputId)` | That output's workspace records, in the output's order. |

## Visibility and focus

| Query | Returns |
| --- | --- |
| `isSticky(state, win)` | `true` when the window record, or any ancestor, has `sticky: true`: a dialog or popover of a sticky window is shown wherever its parent is. |
| `isVisible(state, id)` | `true` when the window exists; its status is not `"minimized"` or `"popped-out"`; it is not a hidden scratchpad window (`workspace: null`); its workspace is the active workspace **of that workspace's own output** (or the window is sticky, itself or through an ancestor); and its parent, if any, is visible (recursively). Which output has focus does not matter. |
| `visibleWindows(state, outputId = state.focusedOutput)` | Visible window records on that output: its active workspace's windows in workspace order, then sticky windows living on other workspaces of the same output. |
| `focusable(state, outputId = state.focusedOutput)` | Ids of `presentedWindows` that are not blocked by a modal, in the same order. `focus/next` cycles these. |
| `isPoppedOut(state, id)` | `status === "popped-out"`. |
| `isScratchpadHidden(state, id)` | A scratchpad window that is currently hidden (`scratchpad: true` and `workspace: null`). |

## The window graph

| Query | Returns |
| --- | --- |
| `childrenOf(state, id)` | Direct children (records whose `parent === id`). Backed by a parent → children index built once per `state.windows` object, so the window-tree queries (`modalTarget`, `isBlocked`, `descendantsOf`) and `derive`/`presentationContext` are linear in the number of windows. The returned list is shared: do not mutate it. |
| `descendantsOf(state, id)` | Ids of every descendant, in pre-order (child, its descendants, next child, …). |
| `modalTarget(state, id)` | The deepest open modal descendant reached by following modal children (not minimized, not popped out), or `id` itself when there is none. This is where focus goes when `id` is focused. |
| `isBlocked(state, id)` | `modalTarget(state, id) !== id`: an open modal descendant blocks input to this window. |
| `blockedWindows(state)` | Ids of every blocked window. |

## Stacking and painting

| Query | Returns |
| --- | --- |
| `stackingOrder(state)` | Every window id, bottom to top, across all layers and workspaces: the **logical** stack (`LAYERS` order, then `state.stack[layer]` order). |
| `paintOrder(state, outputId = state.focusedOutput)` | The **visual** order of the output's visible windows, bottom to top, exactly as `derive` paints them: background-layer windows, then the tiled base (in workspace order), then every other visible window by stacking order. If a visible window is fullscreen, just that window followed by its descendants. |
| `presentedWindows(state, outputId = state.focusedOutput)` | The visible windows `derive` actually presents: all of `visibleWindows`, or, while a window is fullscreen, just that window and its descendants. |
| `fullscreenWindow(state, outputId = state.focusedOutput)` | The visible fullscreen window record on an output, or `undefined`. `window/fullscreen` keeps one per output; if a workspace switch brings two into view, the one covering the focused window (itself or an ancestor) wins, else the topmost. |
| `isDescendantOf(state, id, ancestor)` | Is `id` a child, grandchild, ... of `ancestor`? |
| `inTiledBase(state, win)` | Takes a window **record**. It is `true` when the window is laid out by the workspace layout: `role: "window"`, `mode: "tiled"`, not sticky, not maximized, not hidden in the scratchpad (`workspace: null`), and the workspace layout is not `floating`. Tiled windows paint above the background layer and beneath everything else, whatever their position in `state.stack`. |

## Status sets

| Query | Returns |
| --- | --- |
| `poppedOutWindows(state)` | Popped-out window records. |
| `scratchpadWindows(state)` | Every scratchpad window record, shown **or** hidden. |
| `stickyWindows(state)` | Sticky window records. |
| `urgentWindows(state)` | Urgent ids that still exist, oldest first. |

## Rules

Declarative window rules, in the spirit of xmonad `ManageHooks`, i3 `for_window` and EWMH window types. `config.rules` is an ordered array of `{ id, match?, set?, enabled?, priority?, lifetime? }`. Rules are applied by [`window/create`](./commands.md#windowcreate) (creation-time defaults) and kept in force on existing windows (continuous policies); they are managed one at a time by the [`rule/*` commands](./commands.md#rule-commands) (see [the manager's rule handles](./manager.md#rules-individual-handles)) or replaced wholesale by [`rules/set`](./commands.md#rulesset) or `config/set { rules }`.

```js
[
  { match: { role: "dialog" }, set: { layer: "modal" } },
  { match: { idPrefix: "term-" }, set: { layer: "top", mode: "floating" } },
  { match: { titleRegex: "^Log " }, set: { status: "minimized" } },
  { set: { constraints: { minWidth: 200 } } },          // no match: applies to every window
]
```

**`match`** (every present field must agree; absent or empty matches everything):

| Field | Matches when |
| --- | --- |
| `role` | `win.role === role` (must be one of `ROLES`) |
| `id` | `win.id === id` |
| `idPrefix` | `win.id` starts with it |
| `title` | `win.title === title` |
| `titleRegex` | `new RegExp(titleRegex).test(win.title)`. It is a regex **source string**, compiled on every check so rules stay JSON-serializable. |
| `app` | `win.app === app` |
| `parent` | `win.parent === parent` |

String fields must be strings. `titleRegex` must compile.

**`set`**: the fields a rule may fill in, the same ones a create command can set:

| Field | Constraint |
| --- | --- |
| `mode` | `"tiled"` or `"floating"` |
| `layer` | one of `LAYERS` |
| `workspace` | a string. An unknown workspace makes the `window/create` itself reject (`unknown-workspace`). |
| `placement` | plain object, merged one level deep |
| `status` | one of `STATUSES` |
| `draggable` | boolean (`false` pins; `true` clears a pin) |
| `constraints` | plain object, merged one level deep; the placement is re-clamped |
| `anchor` | plain object or `null` |

A rule with any other top-level key, or unknown `match`/`set` keys, is invalid.

| Export | Description |
| --- | --- |
| `matchRules(state, win)` | Indices of `state.config.rules` whose `match` accepts `win` (a record or any window-shaped object), enabled or not, in list order. Applies nothing, and never throws: an uncompilable `titleRegex` simply fails to match. |
| `effectiveRules(state, win, { lifetime }?)` | Indices of the rules that would act on `win`: enabled and matching, **in application order** (lowest priority first, ties in list order). `lifetime` narrows to `"creation"` or `"continuous"`. |
| `rulesFor(state, id)` | `{ ok: true, id, matching, effective, governed }`: the three views kept apart (below), or `{ ok: false, outcome: "rejected", reason: "unknown-window", category: "missing" }`. |
| `listRules(state)`, `findRule(state, id)` | Every rule as a view `{ id, index, enabled, priority, lifetime, match, set }`; the index of a rule id (or -1). |
| `governedFields(win)` | The continuous policies in force on a window record: `{ field: { state: "applied", rule, value } \| { state: "displaced", rule, value, current } \| { state: "overridden" } \| { state: "claimed", keys } }`. `displaced`: the rule holds the field but the system moved it (another window took the screen, say); it is taken back when a fullscreen window leaves fullscreen or closes, or the rules change. |
| `validRules(rules)`, `validRule(rule)` | `true` when `rules` is an array of well-formed rules (ids optional), or one rule is. |
| `CONTINUOUS_FIELDS`, `LIFETIMES` | `["draggable", "constraints", "workspace", "mode", "layer", "status", "placement", "anchor"]`, `["creation", "continuous"]` |
| `MATCH_FIELDS` | `["role", "id", "idPrefix", "title", "titleRegex", "app", "parent"]` |
| `SET_FIELDS` | `["mode", "layer", "workspace", "placement", "status", "draggable", "constraints", "anchor"]` |

Precedence at `window/create`: the role defaults come first, then the enabled, matching **creation** rules in application order (a later one wins field by field), then the command's own explicitly set fields, which always win. Continuous rules are applied right after, by the reconciliation described below.

### Rule fields: identity, order, lifetime

| Field | Meaning |
| --- | --- |
| `id` | The stable handle. Unique in the list. A rule without one gets `rule-<n>` from `state.ruleSeq`, a counter that only goes up (an id you choose as `rule-<n>` moves it too), so within one state's history a removed rule's id is not generated again. Undo, `reset`, `restoreState` and `load` swap in states with an older counter, so the **manager** keeps a high-water mark that never goes down (the largest of every `ruleSeq` and `rule-<n>` id it has seen) and puts it into the `rule/add`, `rules/set` and `config/set { rules }` commands it dispatches (`ruleSeq`); a generated id is therefore never handed out twice by one manager, a stale handle to a removed rule stays stale, and the log replays to the same ids. |
| `enabled` | Default `true`. A disabled rule stays in the list, keeps its place and acts on nothing. Only `false` is stored. |
| `priority` | Default `0` (a finite number). Rules apply from the lowest priority to the highest, so **the highest wins a field**; equal priorities keep list order, so **the later rule wins a tie**. `rule/move` reorders within a priority. |
| `lifetime` | `"creation"` (default) or `"continuous"`. |

**Creation-time defaults vs continuous policies.** A `"creation"` rule is a default: it fills in a window's fields once, as `window/create` builds it, and then it is over. Adding, editing, enabling, disabling or removing it never touches a window that exists, and nothing it did is ever taken back, so a user's later edit can never be reset by it. A `"continuous"` rule is a policy: it governs a field of every window that matches it, for as long as it matches. Its `set` is limited to `CONTINUOUS_FIELDS`: `draggable`, `constraints`, `anchor` (plain record fields, written straight onto the window) and `workspace`, `mode`, `layer`, `status`, `placement` (structural). Any other key is `invalid-rule`.

**Structural fields run through the handlers.** A policy changes `mode`, `workspace`, `layer`, `status` and `placement` with the command a user would send (`window/set-mode`, `window/move-to-workspace`, `window/set-layer`, `window/minimize` / `maximize` / `fullscreen` / `restore`, `window/resize`), through the **same handler chain `update` uses**: a host `extensions` override of that command is the one that runs, and with a manager the geometry pipeline (`policies`, the edge magnet) wraps `window/resize`, so a continuous `placement` is clamped, adjusted or refused by a stage-bounds requirement exactly as a user's move would be. Layout trees, workspace lists, the stacking order (a layer change carries the window's same-layer descendants), the one-fullscreen-window rule and focus all stay consistent, and the handler's events and focus effects are part of the same command. A handler that refuses (a workspace that does not exist, a child that has a parent, a requirement that fails, an extension that throws, an `anchor.to` that is missing or is the window itself) leaves everything as it was: the policy is **skipped** for that window, with no lease and no partial apply (`window/policy-changed { change: "skipped", reason }` is emitted when the rules changed, not on every later command; a skipped policy that a later command retries stays silent). **A hidden scratchpad window takes no structural policy at all** (`skipped`, reason `hidden`: its workspace, mode, layer, status and placement are all left alone), and `window/fullscreen` on a hidden window is refused by the handler itself (`not-on-workspace`), so there are never two fullscreen windows. A skipped policy is tried again when the window or the rules change, when a workspace appears (`workspace`) and when a window appears or goes (`anchor`: a target that shows up later is anchored to then). `placement` is applied through `window/resize`, so constraints clamp it, and only the keys the rule names (`x`, `y`, `width`, `height`; `"center"` allowed for `x`/`y`) are governed: moving the window's other keys is not an override. `placement` merges across rules key by key, like `constraints`. A fields combination that fights (a `status: "fullscreen"` policy on two windows of one output) resolves the way the commands do: the later one takes the screen, and the other keeps its lease unmoved (it is not an override; see below).

**What the lease holds.** `applied` is what the field **stored**, which is not always what the rule asked for (a constraint, a geometry policy or a host handler can adjust it). Then the event is `adjusted` (not `applied`), and the lease keeps the ask as `requested`; later commands compare against it, so an adjusted policy is quiet (no events, no re-run) until the rules, the window's matching or the field change. A handler that stores nothing (a host override that does nothing) leaves the lease holding the unchanged value and `requested`.

**How a continuous policy behaves.** After every accepted command, windows that changed (all windows when the rules changed) are reconciled against the enabled continuous rules (see `src/state/policy.mjs`). For each governed field the window keeps a *lease* in `window.policy[field]`:

| Situation | Result |
| --- | --- |
| A rule starts to match (it was added or enabled, or the window's title/app/role/parent changed, or the window was just created) | The rule's value is written and a lease `{ rule, base, applied }` is stored (`applied`: what the field stored; `requested` when that differs); `base` is what the field held before. `constraints` merge over the window's own and the size is re-clamped, as at creation. Event `window/policy-changed { change: "applied" }`. |
| Several rules govern the field | The application order decides (priority, then list order); `constraints` merge key by key. If the winner changes the lease follows it (`updated`). |
| The **user** changes the field (`window/set-draggable`, `window/set-constraints`, `window/set-mode`, ...: a `window/*` command on that very window, or a state that arrives whole) | The lease becomes `{ overridden: true }` (`overridden`). **An override lasts as long as the window does: user edits always win.** The rules never write that field again, whatever their priority; editing, re-prioritising, reordering, disabling and re-enabling or removing and re-adding the rule, the window ceasing to match and matching again, and a bulk `setRules` do not change that. Only the user's own change counts. |
| The **system** moves the field (the fallback window when its workspace is removed, another window taking the screen from a fullscreen one, a parent's layer carrying its child, another policy) | Not an override: the lease stays. The rule takes the field again when the rules change or what it waited for appears (a removed workspace that is created again, say). |
| A create command sets a field itself (`mode`, `workspace`, `layer`, `anchor`, `draggable`, `constraints`; `undefined` does not count) | That field starts out `{ overridden: true }`, **whichever rules exist at the time or are added later**, so the result never depends on order. `placement` is claimed **key by key** (`{ claimed: ["x"] }`): the keys the command named are the user's, the rest is still governed. |
| An `anchor` target closes | The anchor is given back at once (`withdrawn`, reason `target-closed`) and the field is left alone from then on (overridden), so a new window that reuses the id is never anchored to silently. |
| `window/release-override { id, field }` (`wm.clearOverride(id, field)`) | The only way to lift an override: the marker goes (`window/override-released`) and the rules take the field at once if they still match (`window/policy-changed { change: "applied" }`). For `placement` it also lifts the keys a create command claimed. `unchanged` when the field is neither overridden nor claimed; `unknown-window`, `invalid-field` otherwise. |
| The match ends (the rule is disabled or removed, the window stops matching, or the rule vanishes in a bulk replacement) and the field still holds `applied` | The field goes back to `base` (`withdrawn`), through the same handler for a structural field. If the handler refuses (the base workspace was removed, say), the lease is let go and the field stays (`released`). |
| The match ends and the field is not the rule's any more | The user's value stays (`released`); an override marker stays too. |
| A `constraints` policy clamped the size and the match ends | The lease also remembers the size before the clamp (`size: { from, to }`). If the window is still at `to`, `from` is restored with the constraints; a size the user changed since is left alone. A looser limit (a replaced rule) is applied to the original size, not to the already clamped one. |

Applying a continuous rule to existing windows is a state change like any other: it is part of the same command (and undo step) that added the rule, it is replayed identically, and it serializes with the state.

**Matching, effective, governing.** `rulesFor(state, id)` (and `wm.rulesFor(target)`) keeps three questions apart: `matching` is every rule whose `match` accepts the window, enabled or not; `effective` is the enabled ones, in the order they apply (the last to set a field wins it); `governed` is what the continuous policies hold on the window *right now* (`applied` with the rule and value, or `overridden`). A rule can match without being effective (disabled) and be effective without governing anything (a creation rule, or one the user overrode).

## Inspect and explain

`rulesFor` says which rules touch a window. The rest of "why is this window like this?" is three more questions, answered with data only: what is true now (`inspectWindow`), why (`explainWindow`) and whether a command would work (`explainCommand`). The manager has the same three as `wm.inspect(target)`, `wm.explain(target, { topic? })` and `wm.explainCommand(command)`; they add what only a manager knows (the renderer's measurement, whether it is stale, the last geometry request and the registered policies). Sources: `src/explain.mjs`; the manager's wiring is in [the manager reference](./manager.md#inspect-and-explain).

**This is its own entry, `@johnhenry/window-algebra/explain`, and it is opt-in.** The functions below are exported from there, not from the main entry, and the manager does not import them: `createWindowManager({ explain })` takes the module (`import * as explain from "@johnhenry/window-algebra/explain"`) and installs `wm.inspect`, `wm.explain` and `wm.explainCommand` (without it they throw a `TypeError` that says so, and `wm.clone()` keeps it). A page that never asks "why?" does not carry the module (about 5 KB of the main bundle's gzip; see the size budgets).

| Function | Returns |
| --- | --- |
| `inspectWindow(state, id, context?)` | The facts (below), or `{ ok: false, outcome: "rejected", reason: "unknown-window", category: "missing" }` (`foreign-reference` for another manager's reference). |
| `explainWindow(state, id, { topic?, ...context })` | Coded `reasons` per topic: `geometry`, `visibility`, `focus`, `mode`, `rules` (`EXPLAIN_TOPICS`); with `topic`, just that one as `{ ok, id, topic, ...answer }`. An unknown topic is a `TypeError`. |
| `explainCommand(state, command, extensions?)` | A dry run of `command` and why it is or is not available: `{ ok: true, dryRun: true, command, target?, available, wouldBe, because, context }`. `ok` says the explanation was produced; `wouldBe` is what dispatching the command would return (`{ ok, outcome, reason?, category?, detail?, edits?, policies? }`, the [standard result](./errors.md#the-result-contract), without the state) and `available` is `wouldBe.ok`. |
| `explainResult(state, command, result)` | The same, for a result you already have (the manager's `explainCommand` runs its own evaluation, extensions and policies included, and hands the result here). |
| `inspectExtensions(state, { registered? })` | The [extension-data slot](./extensions.md) as facts: `{ ok: true, namespaces: [{ namespace, version, registered, supported?, bytes }] }` (`version`: the schema version the value was written at, 0 when none is recorded; `registered`/`supported`: whether, and at which version, a registration covers it; `bytes`: the size as JSON). The manager has it as `wm.inspectExtensions()`. `explainCommand` / `explainResult` of `extension/set` and `extension/remove` also carry `namespace`, and their rejections (`invalid-namespace`, `invalid-extension-data`, `future-extension-version`) have English words in `MESSAGES`. |
| `describeReason(reason, messages?)` | The words for a reason (any one in `reasons`, `because` or `context`): English by default, or from your `messages` table (see below). |
| `REASON_CODES`, `EXPLAIN_TOPICS`, `MESSAGES` | The closed set of reasons below, the topics, and the English table. |

`context` (pure queries take it as an argument and never read anything): `measured` (a renderer's `measure()` result by id), `stale` (a render is still pending, so `measured` describes the previous state), `stage` (for resolving `"center"`), `last` (the last geometry request for the window), `policies` (the registered geometry policies as data) and `extensions` (the handlers the `window/focus` dry run goes through: the manager passes its own, so a host override of `window/focus` is what `explain` reports). The manager reads the renderer's `measure()` only for `inspect`; `explain` never asks it to measure.

### What `inspectWindow` reports

| Field | Meaning |
| --- | --- |
| `geometry.requested` | The last geometry request the manager saw for the window: `{ command, fields, outcome, edits, reason?, via? }`. `fields` is what was asked, `edits` says per field what was asked and what was accepted, `outcome` may be `rejected` (with `reason`), and `via` names the window whose edit moved this one (a companion). `null` when none was seen, and after an undo, a redo, `load` or `reset` (the request no longer describes the state), or when the window was closed and re-created. It is the *last command's* request, not a history. |
| `geometry.accepted` | The placement the core stored: what the window is asked to be (it may hold `"center"` or a CSS length). |
| `geometry.measured` | The renderer's measurement: `{ ok: true, rect, source: "measured" }`, or `{ ok: false, reason, category: "missing" }` with `"unmeasured"` (no renderer or nothing measured for it), `"not-shown"` (a window nothing is mounted for) or `"stale"` (`stale: true`, and `previous` is the old rectangle: a render is pending). |
| `geometry.resolved` | The `windowGeometry` answer: the best numeric rectangle there is, or why there is none (`stale: true` when it ignored a stale measurement). |
| `limits` | `constraints` (the stored size limits), `limiting` (the reasons of the limits the stored size sits on now) and `sources` (per constraint field: `{ type: "rule", rule }`, `{ type: "override" }` for a user's own edit, or `{ type: "window" }`). |
| `snapping` | `config.snap` with defaults filled in. |
| `visibility`, `focus`, `blocked`, `positionedBy`, `rules`, `policies` | Booleans and ids: shown / presented, focused / `canFocus` (a `window/focus` dry run succeeds) / `inFocusOrder` (focus cycling reaches it), the modal blocking it, what positions it (`stage`, `layout`, `css` or `placement`), `rulesFor`'s three lists, and the registered policies with the report of the last edit. |

### Reasons

A reason is data only: `{ reason, effect, ...detail }`. `reason` is stable (the key is `reason` everywhere, as on a rejected result; there is no `code`); `effect` is `allows`, `blocks`, `limits` or `info`; the detail (`rule`, `policy`, `field`, `by`, `value`, ...) is what that reason carries. There is no message in it: `describeReason(reason, messages?)` supplies the words. `messages` maps a reason name to a template (`"Largeur maximale : {value}px"`: `{name}` is replaced by that key of the reason, or of its `detail`, and a list is joined with commas) or to a function of the reason; an entry your table lacks falls back to the English one (`MESSAGES`), and a reason nobody has words for is described by its name. So a page shows reasons in any language without the library carrying one. The pure queries and the manager produce a reason only from a fact in the state, a real dry run or a report the policy pipeline made, never from the order in which things happened, and a command's own rejection is reported under its own [rejection reason](./errors.md#every-rejection-reason).

| Topic | Codes |
| --- | --- |
| visibility | `visible`, `minimized`, `popped-out`, `in-scratchpad`, `workspace-missing`, `other-workspace` (`workspace`, `active`), `sticky`, `parent-hidden` (`parent`), `covered-by-fullscreen` (`by`: shown, but not presented) |
| focus | `focused`, `blocked-by-modal` (`modal`), `not-on-workspace`, `not-visible`, `restored-on-focus`, `switches-workspace`, `ends-fullscreen`. The blockers come from a `window/focus` dry run, so they are exactly what the command would say; `popped-out` is shared with visibility |
| mode (what positions it) | `tiled-by-layout` (`layout`), `floating-mode`, `floating-layout`, `sticky-floats`, `positioned-by-role` (`role`), `maximized`, `fullscreen`, `placement-ignored` (a move or resize changes only the stored placement) |
| geometry: size limits | `min-width`, `max-width`, `min-height`, `max-height`, `aspect-ratio`, `width-increment`, `height-increment` (`field`, `value`, `source`, `limiting`), or `unconstrained` |
| geometry: snapping and the last edit | `snap-zones`, `edge-magnet` (configuration of the input adapter, not a claim that it acted), `adjusted` (`field`, `requested`, `accepted`), `policy-applied`, `policy-limited` (a requirement changed fields), `policy-suppressed` (`policy`, `because`: `bypassed`, `not-applicable`, `outweighed`, `overridden`, ..., and `by`), `size-limit` (the accepted size IS a limit the request went past, and no policy changed that field: an exact match, never a guess) |
| rules | `matched`, `effective`, `disabled`, `creation-only` (applies once, at creation), `governing` (the rule holds the field now), `outranked` (`by`: a higher priority or later rule sets the same field), `overridden-by-user` (a user's own edit holds the field), `claimed-by-user` (a create command set the field or placement keys itself), `displaced` (the system moved a governed field; the rule takes it back), `lease-adjusted` (`requested` vs `applied`: a handler or geometry policy changed what the rule asked), `hidden-in-scratchpad` (a structural rule skips a scratchpad window), `anchor-target-missing` |

**Geometry.** `explain(..., { topic: "geometry" })` is `{ value, limited, limiting, reasons }`: `limited` says a size limit is binding now; with no limit, no rule and no policy it is `unconstrained` and `limiting` is empty. The reasons also carry what the last edit did: the policies that changed it, the preferences that lost and to whom, and each adjusted field.

**Rules.** `{ value, matching, effective, governed, matched, suppressed, overridden, limiting, reasons }`: `matched` is every matching rule with its own reasons, `suppressed` the disabled ones, `overridden` the rules (and fields) that lost to another rule or to a user's edit, `limiting` the rules that govern the window's size limits now, `leases` each governed field as `governedFields` reports it (plus `requested` when adjusted). A rule's withdrawal when an anchor's target closes is an event (`window/policy-changed`, `withdrawn`, `target-closed`); the state then shows the field as overridden. A rule that does not match is not mentioned.

**A dry run.** `because` holds only what the dry run produced: the rejection (its `reason` is the real rejection reason, `detail` is its detail), the adjustments and the policies that limited the result. `context` is the target window's current state (hidden, blocked by a modal, positioned by something other than its placement), offered as background, **never as the cause**: a window that is minimized and a `window/move` that was rejected for another reason list the minimized state under `context` and the real reason under `because`. A dry run changes nothing: not the state, history, log, subscribers, renderers or the remembered request.

```js
// runnable
import { createWindowManager } from "@johnhenry/window-algebra";
import * as explain from "@johnhenry/window-algebra/explain";

const wm = createWindowManager({ explain });   // installs wm.inspect / wm.explain / wm.explainCommand
wm.create({ id: "scratch", mode: "floating", placement: { x: 0, y: 0, width: 100, height: 100 } });
wm.create({ id: "editor", mode: "floating", placement: { x: 0, y: 0, width: 100, height: 100 } });
wm.dispatch({ type: "window/to-scratchpad", id: "scratch" });
console.log(wm.explainCommand({ type: "window/focus", id: "scratch" }).wouldBe.reason); // "not-on-workspace"
wm.explainCommand({ type: "window/focus", id: "scratch" });
// { ok: true, dryRun: true, available: false,
//   wouldBe: { ok: false, outcome: "rejected", reason: "not-on-workspace", category: "conflict" },
//   because: [{ reason: "not-on-workspace", effect: "blocks" }],
//   context: [{ reason: "in-scratchpad", effect: "blocks" }] }
explain.describeReason({ reason: "in-scratchpad", effect: "blocks" });   // "It is hidden in the scratchpad (it belongs to no workspace)."
wm.explain("editor", { topic: "geometry" }).reasons.filter((r) => r.effect === "limits");
wm.inspect("editor").geometry;  // { requested: { command: "window/resize", fields: { width: 900 }, outcome: "adjusted", … },
                                //   accepted: { …, width: 760 }, measured: { ok: false, reason: "stale", category: "missing", stale: true, … }, resolved }
```

## `presentationContext(state)`

The non-layout facts `compile` needs, as a plain object:

| Field | Contents | Used by `compile` for |
| --- | --- | --- |
| `direction` | `directionOf(state)` | `dir="rtl"` on the root, mirrored placements |
| `bounds` | `boundsOf(state)` | `data-wm-bounds="none"` and `overflow: visible` on the root |
| `focused` | `state.focus.window` | `data-focused` |
| `blocked` | ids blocked by a modal | `data-wm-blocked`, `aria-disabled` |
| `titles` | `{ id: title }` | `aria-label`, tab text |
| `modes` | `{ id: mode }` | `data-mode` |
| `statuses` | `{ id: status }`, only windows whose status is not `normal` | `data-status` |
| `roles` | `{ id: role }` | `data-role`, ARIA role |
| `pinned` | ids with `draggable: false` | `data-wm-draggable="false"` |
| `sticky` | sticky ids | `data-wm-sticky` |
| `scratchpad` | scratchpad ids | not used by `compile`; available to custom renderers |
| `urgent` | `urgentWindows(state)` | `data-wm-urgent` on views and tab buttons |
| `modal` | ids with `modal: true` | `aria-modal="true"` on dialogs |
