# Errors

[API reference](./README.md) › Errors

The library draws one line. **Runtime input is rejected with a value; programmer errors throw.** Commands, saved state, drops and popup blockers are runtime input: they can be wrong at any moment in a running app, so they come back as events or result objects and never as exceptions. Constructing an invalid layout node, or registering a layout interpreter that returns garbage, is a bug in code, so it throws immediately with a message saying what was expected.

## Contents

- [Rejected, not thrown](#rejected-not-thrown)
- [The result contract](#the-result-contract)
- [Every rejection reason](#every-rejection-reason)
- [What throws](#what-throws)

## Rejected, not thrown

| Where | Shape |
| --- | --- |
| `update` / `wm.dispatch` / `wm.simulate` | `{ ok: false, outcome: "rejected", state: <unchanged>, events: [{ type: "command/rejected", command, id, reason }], effects: [], reason, category }` |
| `batch` / `wm.transaction` / `wm.batch` | the same, plus `failed: { index, command, reason, category }` and `steps`; the original state, no effects |
| `wm.load` | returns `null`; subscribers get `state/load-rejected { reason, version?, detail? }` |
| `wm.restoreState` | the standard rejection (`reason` is one of the load reasons, with its `category`, and for the extension reasons a `detail`), and the same `state/load-rejected` event |
| `migrate` | `{ ok: false, state: null, reason, version? }` |
| `validate` (layout trees) | `{ ok: false, errors: [{ path, message }] }` |
| `previewDrop`, `dropTargetAt` | `null` |
| `attachPopouts().popOut` | a `command/rejected` result (`popup-blocked`, `unknown-window`, `blocked`), with state and DOM untouched |
| `matchRules` | an uncompilable `titleRegex` simply doesn't match |

## The result contract

Every answer that says whether something worked has the same fields (`ok`, `outcome`, `reason`, `category`, `detail?`, `edits?`) and no other name for them: there is no `code`, anywhere. The fields, the four outcomes (`applied`, `adjusted`, `unchanged`, `rejected`) and the four categories (`invalid`, `missing`, `conflict`, `failed`) are defined once, for window-algebra, [Constrain](https://github.com/johnhenry/constrain) and ecmanim, in [the shared contract](https://github.com/johnhenry/constrain/blob/main/docs/shared-contract.md). What is specific to this library: the reasons below, and that it puts no `message` in a result (words come from `describeReason`).

`inspect`, `explain` and the reason objects use `reason` for the same kind of name (`{ reason, effect, ...detail }`), and `describeReason(reason, messages?)` turns one into words.

**An explanation is not a result.** `wm.explainCommand` / `explainCommand` / `explainResult` return `{ ok: true, dryRun: true, available, wouldBe, because, context, ... }`. That `ok` only says the explanation was produced. What dispatching the command would return is nested in `wouldBe` (`{ ok, outcome, reason?, category?, detail?, edits?, policies? }`), and `available` is `wouldBe.ok`. A rejected dry run is therefore `ok: true, available: false, wouldBe: { ok: false, reason, category }`: read `wouldBe` for the answer to "would it work?". `inspect`/`explain` of a window that does not exist are plain rejections (`ok: false`, `reason: "unknown-window"` or `foreign-reference`, `category: "missing"`), because there is nothing to explain. An edit session's calls (`update`, `commit`, `cancel`) answer with the usual result plus session fields (`proposal`, `summary`, `unrestored`).

## Every rejection reason

`reason` is the stable machine code. `category` is a closed set of four, the same four Constrain uses: `invalid` (malformed input), `missing` (names something that does not exist), `conflict` (well formed, but refused) and `failed` (an extension threw). An extension's `command/rejected` event may carry its own `category`, honoured only when it is one of the four; anything else is inferred from `reason`, and a reason that is not listed (an extension's own) is `conflict`, the default in all three libraries. A reason that is the same name in another library has the same category there: `limit-exceeded` and `duplicate-id` are `conflict` everywhere (a well-formed input that clashes with a limit or with what exists). The table is checked against the shared rules in `test/shared-contract.test.mjs`, which reads the vendored [`shared-contract.json`](../shared-contract.json).

| Category | Reasons |
| --- | --- |
| invalid | `invalid-command`, `invalid-id`, `future-version`, every `invalid-*` and `missing-*` reason (`invalid-geometry`, `invalid-config`, `missing-id`, ...), `unknown-command`, and the unknown enum values `unknown-layer`, `unknown-layout`, `unknown-mode`, `unknown-role`, `unknown-status`, `unknown-zone` |
| missing | `unknown-window`, `unknown-parent`, `unknown-workspace`, `unknown-output`, `unknown-split`, `unknown-rule`, `foreign-reference`, and every geometry-unavailable reason (below) |
| conflict | `duplicate-id`, `duplicate-rule-id`, `limit-exceeded`, `disposed`, and every policy refusal: `blocked`, `not-draggable`, `drag-disabled`, `not-tiled`, `not-bsp`, `not-resizable`, `too-small`, `has-parent`, `hidden-parent`, `last-workspace`, `last-workspace-on-output`, `last-output`, `no-urgent-window`, `empty-scratchpad`, `not-scratchpad`, `not-on-workspace`, `popup-blocked`, `companion-cycle`, `edit-in-progress`, `edit-closed`, `not-floating`, ... and any extension reason not listed |
| failed | `handler-threw`, `invalid-policy-result`, `policy-threw` |

| Reason | Commands (or source) |
| --- | --- |
| `handler-threw` | `update`: an extension handler threw, or returned a value that is not `{ state, ... }` |
| `invalid-command` | `update`: a non-object command, or one without a string `type` |
| `unknown-command` | `update`: no handler for `type` |
| `invalid-id` | `update`: a name field (`id`, `target`, `to`, `parent`, `workspace`, `output`, `fallback`) that is an `Object.prototype` key such as `__proto__` or `constructor`, or an `id`, `target`, `parent` or `anchor.to` that is an object (a window reference reached the pure core) or an `id`/`target` that is not a string |
| `missing-id` | `window/create`, `workspace/create`, `workspace/rename` (`to`), `output/create` |
| `duplicate-id` | `window/create`, `workspace/create`, `workspace/rename`, `output/create` |
| `unknown-parent` | `window/create` (any parent that is not an existing window, including `NaN` or `""`) |
| `unknown-window` | nearly every `window/*` command; `scratchpad/toggle`; `focus` subjects of `swap-next`/`move-before`/…; `attachPopouts` |
| `unknown-workspace` | `window/create` (after rules), `window/move-to-workspace`, `workspace/activate`, `workspace/remove`, `workspace/move-to-output`, every `layout/*` command except `rotate-split` |
| `unknown-output` | `workspace/create`, `workspace/move-to-output`, `output/remove`, `output/focus` |
| `unknown-layer` | `window/create`, `window/set-layer` |
| `unknown-mode` | `window/create`, `window/set-mode` |
| `unknown-role` | `window/create` |
| `unknown-status` | the status setters (internal guard; not reachable through the built-in commands) |
| `unknown-zone` | `window/drop`: not a `DROP_ZONES` value, or the interpreter maps it to no op |
| `unknown-split` | `layout/resize-split` |
| `foreign-reference` | the manager: any command whose `id` or `target` is a [window reference](./manager.md#window-references) from another manager |
| `unknown-layout` | the manager: `layout/set`, `workspace/create`, `layout/toggle` with a type no interpreter knows |
| `invalid-layout` | `layout/set`, `layout/toggle` |
| `invalid-ratio` | `layout/set-ratio` |
| `invalid-geometry` | `window/move`, `window/resize` (and so `wm.move`, `wm.resize`, `wm.edit` with a bad value) |
| `invalid-intent` | `window/move`, `window/resize` (a [gesture intent](./manager.md#gesture-intent) that is malformed) |
| `policy-violation`, `incompatible-requirements`, `companion-not-floating`, `conflicting-companions`, `companion-cycle` | the [geometry policy pipeline](./manager.md#geometry-policies) (`category` conflict, `detail` names the policies). `policy-violation` is the only reason a failed `check` is rejected with; the check's own reason is `detail.reason`, so it can never shadow a built-in one. A companion that does not exist is `unknown-window` (missing); a companion whose stored geometry breaks a requirement carries `detail.companion`. `companion-cycle` is a chain of companions ([`companionDepth`](./manager.md#companions-of-companions)) that came back to a window it had already edited, asking for different values (`detail.path`) |
| `edit-in-progress`, `edit-closed`, `not-floating` | [edit sessions](./manager.md#edit-sessions-beginedit) (`wm.beginEdit`; `category` conflict): another session is open (`detail.id`), the session already ended (`detail.status`: `committed`, `cancelled`, `disposed`, `superseded`, `target-removed`), or the window is not floating (positioned by a layout, maximized or fullscreen). The same session also answers `unknown-window` (missing), `foreign-reference` (missing), `disposed` and `invalid-geometry` |
| `invalid-policy-result`, `policy-threw` | the geometry policy pipeline: a policy returned something unusable or threw, in any hook or while its answer was read (`category` failed; `detail.policy`, `detail.hook`) |
| `invalid-constraints` | `window/set-constraints` |
| `invalid-path` | `layout/resize-split` |
| `invalid-field` | `window/release-override` (`field` is not one of `CONTINUOUS_FIELDS`) |
| `invalid-index` | `layout/resize-split`, `workspace/reorder`, `output/reorder`, `rule/add`, `rule/move` |
| `invalid-weights` | `layout/resize-split` |
| `missing-value` | `layout/resize-split` |
| `missing-weights` | `layout/resize-split` (a `delta` on columns/rows before any sizes are stored) |
| `not-resizable` | `layout/resize-split`, `layout/set-ratio` |
| `not-bsp` | `layout/rotate-split` |
| `invalid-config` | `config/set` |
| `invalid-rules` | `rules/set` |
| `invalid-rule` | `rule/add`, `rule/replace` (malformed rule, a `set` field a continuous rule cannot hold, or a replacement whose `id` differs) |
| `unknown-rule` | `rule/replace`, `rule/remove`, `rule/enable`, `rule/disable`, `rule/toggle`, `rule/move` (no rule has that id: a stale handle) |
| `duplicate-rule-id` | `rule/add`, `rules/set`, `config/set { rules }` (an id held twice) |
| `disposed` | the manager, after `wm.dispose()`: every command, `transaction`, `batch`, `restoreState` and `reset` (and `wm.explainCommand`, which runs the same checks: nothing is available) |
| `invalid-urgent` | `window/set-urgent` |
| `invalid-sticky` | `window/set-sticky` |
| `no-urgent-window` | `focus/urgent` |
| `empty-scratchpad` | `scratchpad/toggle` |
| `not-scratchpad` | `scratchpad/toggle`, `window/from-scratchpad` |
| `not-on-workspace` | `window/promote`, `window/swap`, `window/focus`, `focus/urgent`, `window/fullscreen` (a window hidden in the scratchpad, or a child of one) |
| `popped-out` | `window/focus` (a window that is popped out, or a child of one) |
| `not-visible` | `window/focus` (the target would still not be shown after the focus policy ran) |
| `hidden-parent` | `window/create` (the parent is hidden in the scratchpad) |
| `parent-on-other-workspace` | `window/create` (a modal dialog on another workspace than its parent) |
| `has-parent` | `window/move-to-workspace`, `window/to-scratchpad` (move the root ancestor instead) |
| `popup-blocked` | `attachPopouts().popOut` |
| `last-workspace` | `workspace/remove` |
| `last-workspace-on-output` | `workspace/remove`, `workspace/move-to-output` |
| `last-output` | `output/remove` |
| `missing-workspaces` | `output/create` |
| `different-workspaces` | `window/swap`, `window/drop`, `window/move-before`/`after` |
| `same-window` | `window/drop`, `window/move-before`/`after` |
| `not-tiled` | `window/drop`, `window/detach`, `window/swap-next`/`previous`, `window/move-before`/`after` |
| `not-draggable` | `window/drop`, `window/detach` |
| `drag-disabled` | `window/drop` (drag mode `off`), `window/detach` (`toFloating: "off"`) |
| `zone-disabled` | `window/drop` |
| `too-small` | `window/drop` (`tooSmall: "reject"` with `geometry`) |
| `blocked` | `window/drop`, `window/detach`, `window/pop-out` |
| `invalid-json`, `invalid-state`, `future-version` (invalid), `no-migration-path` | `wm.load` (`state/load-rejected`) and `migrate` (except `invalid-json`). `invalid-state` also covers a malformed extension-data slot on `wm.load` / `wm.restoreState` / `createWindowManager({ state })` / `replay(..., { extensionData })` (`category` invalid; `detail: { reason: "extensions-not-an-object" \| "bad-namespace" \| "bad-envelope" \| "bad-version", namespace? }`) |
| `invalid-label` | `history/checkpoint` (`category` invalid; `detail: { labelType, length? }`): `label` is given but is not a non-blank string of at most 128 characters |
| `invalid-namespace` | `extension/set`, `extension/remove` (`category` invalid): not a non-empty string of at most 128 characters, or an `Object.prototype` key (which is `invalid-id`) |
| `invalid-extension-data` | `extension/set` (`category` invalid; `detail: { namespace, reason, ... }`: the value is not plain JSON (`not-json`), too deep, or over `MAX_EXTENSION_BYTES` (`too-large`), or a registration's `validate` refused it, threw or answered nothing usable); also `wm.load` / `wm.restoreState` / `createWindowManager({ state })` when a registered namespace's stored data fails its registration (`validate-refused`, `no-migration`, `migrate-threw`, ...). A load refusal leaves the manager untouched. Every `detail.reason` of this and of `invalid-state` (`bad-envelope`, `bad-namespace`, `bad-version`, `extensions-not-an-object`, `validate-threw`, `migrate-returned-nothing`, ...) is listed in [Extension data](./extensions.md#load-restore-replay-and-clone) |
| `limit-exceeded` | `extension/set` and `wm.load` / `wm.restoreState` / `createWindowManager({ state })` (`category` conflict; `detail: { namespace?, limit: "namespaces" \| "bytes", max }`): the slot would hold more than 64 namespaces or 2 MB as JSON |
| `invalid-window-data` | `window/set-data` (`category` invalid; `detail: { id, reason: "not-json" \| "too-deep" \| "too-large", path? }`): the data is not plain JSON of a storable size |
| `future-extension-version` | `wm.load` / `wm.restoreState` / `createWindowManager({ state })` (`category` invalid; `detail: { namespace, version, supported }`): a registered namespace's data was written at a newer version than its registration supports |

### Reasons that are not rejections

`not-shown` and `unmeasured` are not rejection reasons. They are the `{ ok: false, reason, category }` of a *measurement* or a *resolved rectangle*, a query (so there is no `outcome`; the shared contract's query results have `ok`, `reason`, `category` and `detail?`, commands also have `outcome`). Their category is always `missing`: the geometry is not there to report, which is not a refusal (`unknown-window`, `not-shown`, `tiled`, `css-positioned`, `css-placement`, `no-stage`, `foreign-reference`, `unmeasured` and `stale`): `windowGeometry` and `wm.rect` answer `not-shown` for a window nothing is mounted for (see [Geometry](./geometry.md#requested-placement-and-resolved-rectangle)), and `wm.inspect(id).geometry.measured` answers `unmeasured` when no renderer measured it and `not-shown` or `stale` otherwise ([Queries](./queries.md#inspect-and-explain)). They never appear in a `command/rejected` event.

## What throws

| Function | Throws | When |
| --- | --- | --- |
| `view` | `TypeError` | the id is not a non-empty string |
| `row`, `column`, `grid`, `stack`, `overlay`, `container` | `TypeError` | options are not a plain object (including "a node where options were expected": you forgot the options argument), a child is not a node, or the kind is unknown |
| `place`, `size`, `gap`, `inset`, `anchor`, `modifier` | `TypeError` | the same checks; `anchor` also requires a string `options.to` |
| `fromJSON` | `TypeError`, `SyntaxError` | an invalid tree (all errors listed), or invalid JSON text |
| `transform` (and every transform built on it) | `TypeError` | the input is not a node |
| `derive` / `wm.present` / a render | `TypeError` | no interpreter for the workspace's layout type, or an interpreter that returned a non-node. The manager rejects unknown types up front to prevent this. |
| `createState` | `TypeError` | `workspaces` is empty; an `extensions` namespace or value that is invalid (not plain JSON, too large), or that a registration in `extensionData` refuses: a `WindowAlgebraError` (a `TypeError` with `reason`, `category: "invalid"` and `detail`) |
| `createWindowManager` | `TypeError` | `extensionData` is malformed (not an object keyed by valid namespaces, a registration without an integer `version` of at least 0 or without a `validate` function, a `migrate` that is not a function); a given `state` that `wm.load` would refuse (a future version, a malformed slot, registered extension data that fails its registration): a `WindowAlgebraError` with `reason` (`future-version`, `invalid-state`, `invalid-extension-data`, `future-extension-version`, `limit-exceeded`), `category` and `detail`, named in the message |
| `replay` | `WindowAlgebraError` | `options.extensionData` is given and the starting state's slot is malformed or its registered data cannot be prepared |
| `createResize` | `TypeError` | an unknown edge |
| `wm.move`, `wm.resize`, `wm.edit` | `TypeError` | a patch that is not a plain object, an unknown field, a field that belongs to the other method, or the removed positional form (see [Migrating to 0.2.0](../migration/0.2.0.md)). A bad *value* is an `invalid-geometry` rejection instead. |
| `wm.ref` | `TypeError` | an empty or non-string id, or a reference from another manager |
| `wm.rule` | `TypeError` | an empty or non-string id, or a handle from another manager |
| `wm.subscribe`, `wm.observe*` | `TypeError` | a listener (or selector) that is not a function, a bad target, an unknown option or `equals`; a foreign reference as the target; any call from inside a `simulate`/`transaction` callback |
| `wm.reset` | `TypeError` | `history` is not `"keep"` or `"clear"` |
| `wm.own` | `TypeError` | a value that is not a function or an object with `dispose`, `detach` or `destroy` |
| `wm.dispose` | whatever an owned resource threw | after releasing all the others (several failures: an `AggregateError`) |
| `createCoordinateSpaces(...).convert` | `TypeError` | an unknown space or output, an ambiguous output, or a non-positive scale |
| `defineHandlers` | `TypeError` | not an object, or a value that is not a function |
| `defineWindowAlgebraElement` | `Error` | no `customElements`/`HTMLElement` available and none passed in |
| an extension handler | whatever it throws | `update` does not catch exceptions from your handlers; keep them pure and total |

A built-in command handler that throws is a bug. The test suite asserts rejections for malformed input command by command, and explicitly asserts "never throws and never mutates state" (on deep-frozen state) for `layout/resize-split` and the docking-tree commands (`test/update.test.mjs`, `test/tree.test.mjs`).
