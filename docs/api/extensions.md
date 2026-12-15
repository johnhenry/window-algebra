# Extension data

[API reference](./README.md) › Extension data

A package that layers something on top of window-algebra (links between windows, annotations, a solver's bookkeeping) needs somewhere to keep its own data that is part of the state: saved and restored with it, undone with it, replayed with it, and not mixed up with anything the library itself reads. That is the **extension-data slot**: `state.extensions`, `{ [namespace]: { version, value } }`. It was added in 0.3.0 (`STATE_VERSION` 4). Sources: `src/state/extension-data.mjs` (the slot's rules and registrations), the `extension/*` and `window/set-data` handlers in `src/state/update.mjs`, and the manager's wiring in `src/manager.mjs`.

[Constrain](https://github.com/johnhenry/constrain) is the package this slot was added for: it keeps window links here, under its own namespace and version (see its Window Algebra guide), and shares the result and transaction contract with this library ([the shared contract](https://github.com/johnhenry/constrain/blob/main/docs/shared-contract.md)). The names below (`example/links`) are examples, not Constrain's.

The second half of this page is the other thing a layered package needs: a view of the **whole** proposed edit from inside a geometry policy (`ctx.proposal`, `ctx.root`, `checkAll`). It lives in [the manager reference](./manager.md#the-joint-proposal-ctxproposal-ctxroot-and-checkall); the two together are how an adapter can keep links in the state and verify them across companions.

## Contents

- [The slot](#the-slot)
- [Commands](#commands)
- [The manager API](#the-manager-api)
- [Registration](#registration)
- [Load, restore, replay and clone](#load-restore-replay-and-clone)
- [Isolation](#isolation)
- [Snapshot, diff, explain and policies](#snapshot-diff-explain-and-policies)
- [Window data](#window-data)
- [Limits](#limits)
- [Using it with the joint proposal](#using-it-with-the-joint-proposal)

## The slot

```js
state.extensions
// { "example/links": { version: 1, value: { links: [...] } }, ... }
```

- A **namespace** is a package-like string: non-empty, at most 128 characters, not an `Object.prototype` key.
- Each namespace is one **envelope**, `{ version, value }`, replaced atomically: the data and the schema version it was written at can never disagree (there is no parallel versions map). `version` is a non-negative integer, 0 when no registration stamped one; it is what a registered `migrate(fromVersion, value)` is called with.
- A **value** is plain JSON: `null`, booleans, finite numbers, strings, arrays and plain objects of those. It is checked and copied in **one pass** (every property is read exactly once, so a getter or a proxy cannot answer differently to the check and to the store), and the deep-frozen copy that was checked is the copy that is stored, logged and replayed. The caller's object never reaches the state. Own enumerable string keys are kept; symbol keys and non-enumerable properties are dropped; an object with a `null` prototype (`Object.create(null)`) is accepted and stored as a plain object. Limits are under [Limits](#limits).
- A namespace nobody registered is **kept untouched**: never validated against anything, never migrated, and it round-trips verbatim (with its version) through `serialize`, `snapshot`, `load`, `restoreState`, `clone` and replay. Several packages can share one state without knowing about each other. (Its *shape*, the envelope and the JSON, is still checked where a state arrives.)
- In a policy the slot is `ctx.state.extensions[ns]?.value`.

## Commands

| Command | Does |
| --- | --- |
| [`extension/set`](./commands.md#extensionset) `{ namespace, value, version? }` | Store `value` under `namespace` as `{ version, value }`. Event `extension/changed { namespace }`; setting what is already there (same value, same version) is `unchanged`: no event, no history step, nobody notified. |
| [`extension/remove`](./commands.md#extensionremove) `{ namespace }` | Drop the envelope. Removing nothing is `unchanged`. |
| [`window/set-data`](./commands.md#windowset-data) `{ id, data }` | Replace a window's `data` (see [Window data](#window-data)). |

They are ordinary commands, so they get everything a command gets: history (one undo step, `history: false`, `history.ignore`), the log and `replay`, `gesture` coalescing, `batch`, `transaction` and `simulate`, `subscribe` notifications, and the typed result (`ok`, `outcome`, `reason`, `category`, `detail`). A refusal is `invalid-namespace`, `invalid-extension-data` or `limit-exceeded` (category `invalid` for the first two, `conflict` for `limit-exceeded`; `detail: { namespace, reason, ... }`; `window/set-data` is `invalid-window-data`); see [Errors](./errors.md). The **manager stamps the version**: the command that is logged carries `version` (the registration's for a registered namespace, 0 for any other, whatever the caller sent) and the one deep-frozen copy of the value, so `replay` without the registry reproduces the same envelopes.

## The manager API

| Member | Description |
| --- | --- |
| `wm.extensionData(namespace)` | The stored value (not the envelope), or `undefined`. With no argument, `{ [namespace]: value }`. Always a **deep-frozen copy**, never the live state (writing throws); read `wm.state.extensions[ns].version` for the version. Change data with the setters. |
| `wm.setExtensionData(namespace, value, meta?)` | `extension/set`. `meta` is `{ gesture?, immediate?, history? }` as for `move`. |
| `wm.removeExtensionData(namespace, meta?)` | `extension/remove`. |
| `wm.setData(id, data, meta?)` | `window/set-data`. |
| `wm.extensionNamespaces` | The registered namespaces and versions, `[{ namespace, version }]`. |
| `wm.inspectExtensions()` | The slot as facts (needs `createWindowManager({ explain })`); see [Snapshot, diff, explain and policies](#snapshot-diff-explain-and-policies). |

The staged manager of [`transaction`/`simulate`](./manager.md#transactions-and-simulation) has `extensionData`, `setExtensionData`, `removeExtensionData` and `setData` too, reading and writing the staged state. A data edit and placements in one callback are **one transaction and one undo step**, and a refusal anywhere (a failed validation, a policy's `checkAll`) rolls all of it back:

```js
wm.transaction((tx) => {
  tx.setExtensionData(NS, { links: [["a", "b"]] });
  tx.move("a", { x: 250 });          // b follows (a policy's companions)
}, { name: "Link a and b" });
wm.undo();                           // the links and both placements go back together
```

## Registration

```js
// runnable
import { createWindowManager } from "@johnhenry/window-algebra";

const wm = createWindowManager({
  extensionData: {
    "example/links": {
      version: 1,
      validate: (value) => (Array.isArray(value?.links) ? true : { reason: "needs-links", detail: { got: typeof value } }),
      migrate: (fromVersion, value) => (fromVersion < 1 ? { links: value.pairs ?? [] } : value),
    },
  },
});
console.log(wm.setExtensionData("example/links", { links: [] }).ok); // true
console.log(wm.setExtensionData("example/links", { nope: 1 }).reason); // "invalid-extension-data"
```

| Field | Meaning |
| --- | --- |
| `version` | Required. The schema version the package writes and understands: an integer, 0 or more. |
| `validate(value)` | Required. `true` when the value is acceptable, or `{ reason, detail? }`. It gets a copy. A throw, or any other answer, refuses the value. |
| `migrate(fromVersion, value)` | Optional. Returns the value at `version` from one written at `fromVersion` (below `version`; 0 when no version is recorded). It gets a copy and does the whole step (it is one call, not one per version). Without it, older data refuses the load (`detail.reason: "no-migration"`). |

What a registration does:

- **Set.** `extension/set` on a registered namespace runs `validate` first (on a copy, so a `validate` that mutates its argument changes nothing stored) and stamps the registration's `version` (a `version` claimed on the command is ignored). A refusal is `invalid-extension-data` with `detail: { namespace, reason, ...yourDetail }` and changes nothing. This holds for `wm.dispatch`, `simulate`, `explainCommand`, `batch` and `transaction` alike: the validating handler is part of the manager's `extensions`.
- **Arrival.** Wherever a state arrives (see the next section), each registered namespace that is present is brought to its `version` by `migrate` and then validated; data already at the current version is only validated.
- **A bad payload refuses the whole state.** `invalid-extension-data` (the data fails `validate`, a `migrate` throws or returns nothing, or there is no `migrate` for older data), `invalid-state` (the slot or an envelope is malformed, see below) or `future-extension-version` (the data was written at a version above the registration's; `detail: { namespace, version, supported }`), both category `invalid`. Nothing is half loaded.
- **Unregistered namespaces** are never validated against a registration.
- **A caller-supplied `version` for an unregistered namespace is ignored** (stamped 0): only a registration can say which schema a value is at.

Registrations are read once, when the manager is built; later changes to the object have no effect. A malformed registration (not an object, a bad `version`, no `validate`, a `migrate` that is not a function, an invalid namespace) is a programmer error and throws `TypeError` from `createWindowManager`. `createExtensionData(registrations)` builds the same registry for use with `createState` and `replay` (below); passing a registry where registrations are expected is fine.

## Load, restore, replay and clone

| Where | What happens |
| --- | --- |
| `createState({ extensions, extensionData? })` | The values are checked and copied once (plain JSON, within the limits) and wrapped in their envelopes; with `extensionData`, registered namespaces are validated and stamped with their `version`. A bad one throws `WindowAlgebraError`. |
| `createWindowManager({ state, extensionData })` | The given state is **migrated exactly like `load`** (a version 3 state gets its empty slot), its slot is checked, and its registered data migrated and validated. A failure throws `WindowAlgebraError` (a `TypeError` with `reason`, `category`, `detail`; there is no earlier state to keep). The baseline `origin` is the prepared state. |
| `wm.load(x)` / `wm.restoreState(x)` | `x` is migrated to the current `STATE_VERSION`, its slot checked, then its registered data prepared. A failure leaves the manager untouched: `load` returns `null`, `restoreState` returns the rejection (`reason`, `category: "invalid"`, `detail`; no `code`), and both notify `state/load-rejected { reason, category, detail }`. The WA state is preserved. |
| `replay(state, commands, extensions?, { extensionData })` | The starting state is migrated, its slot checked and its registered data prepared. A start that cannot be prepared **throws `WindowAlgebraError`** (`invalid-extension-data`, `future-extension-version`, `invalid-state`, `limit-exceeded`) instead of being replayed as given. Without the option the start is replayed as it is. The manager's own replays (an edit session settling its history) do not validate again: every command in the log was validated when it was dispatched. `replay(wm.origin, wm.log, wm.extensions, { extensionData })` equals `wm.state`. |
| `wm.clone(overrides?)` | The clone has the same registrations (and the data); `overrides.extensionData` replaces them. |

**What "a malformed slot" is** (refused as `invalid-state`, category `invalid`, `detail: { reason, namespace? }`): `extensions` that is not a plain object (a string, an array, `null`), a key that is not a valid namespace, an envelope that is not exactly `{ version, value }`, a `version` that is not a non-negative integer. A `value` that is not storable JSON is `invalid-extension-data`; more than 64 namespaces or 2 MB in all is `limit-exceeded`. An absent `extensions` reads as empty.

**The `detail.reason` values of these refusals.** They are public: a host can branch on them. All come with `detail.namespace` where one applies.

| Refusal | `detail.reason` | Meaning |
| --- | --- | --- |
| `invalid-state` | `extensions-not-an-object` | The slot is not a plain object. |
| `invalid-state` | `bad-namespace` | A key of the slot is not a valid namespace. |
| `invalid-state` | `bad-envelope` | An envelope is not exactly `{ version, value }`. |
| `invalid-state` | `bad-version` | An envelope's `version` is not a non-negative integer (the offending value is in `detail.version`). |
| `invalid-extension-data` | `bad-version` | `extension/set` carried a `version` that is not a non-negative integer. |
| `invalid-extension-data` | `validate-threw` | A registration's `validate` threw. |
| `invalid-extension-data` | `migrate-threw` | A registration's `migrate` threw (`detail.version` is the version it was called with). |
| `invalid-extension-data` | `migrate-returned-nothing` | A registration's `migrate` returned `undefined`. |
| `invalid-extension-data` | `no-migration` | Older data has no `migrate` to bring it to the registered version. |
| `invalid-extension-data` | your own | The `reason` a `validate` returned as `{ reason, detail? }`, or `not-json`, `too-large` and the other value checks. |

## Isolation

Nothing but the `extension/*` commands writes `state.extensions`, and the `extension/*` commands write nothing else:

- `setRules`, `rules/set`, `rule/*` and `config/set` never touch it, and a rule list never contains it. (`config/set` refuses an `extensions` key: it is not configuration.) This is the difference from keeping data as inert entries in `config.rules`, where replacing the rules wipes it.
- Closing, moving or re-creating windows leaves it alone; the slot does not know about windows. A package that keeps window ids in its data owns their cleanup (see [Using it with the joint proposal](#using-it-with-the-joint-proposal)).
- `reset()` goes back to the baseline `origin`, slot included; `undo`/`redo` restore whole states, slot included.

## Snapshot, diff, explain and policies

- `snapshot()`, `serialize()` and the saved state hold `extensions` (the envelopes, versions included).
- `diffStates(a, b).extensions` is `{ added, removed, changed }` namespaces (`changed`: in both, value differs); `changes` also lists the leaf differences under the `extensions` path.
- `inspectExtensions(state, { registered? })` (`@johnhenry/window-algebra/explain`; `wm.inspectExtensions()`) lists the namespaces as `{ namespace, version, registered, supported?, bytes }` (`version` is the envelope's). `explainCommand` of an extension command carries `namespace`, and its rejections have words in `describeReason`.
- A geometry policy reads the slot as `ctx.state.extensions` (the envelopes), a read-only view (writing throws and the policy faults `policy-threw`).

## Window data

A window's `data` is an opaque payload settable at creation (`window/create { data }`). Since 0.3.0 `window/set-data { id, data }` (`wm.setData(id, data)`) replaces it later, with history, log and replay like any command. `window/set-data` takes **plain JSON** only, checked and copied like extension data (one pass, the same `MAX_EXTENSION_BYTES` cap; `invalid-window-data` with `detail: { id, reason, path? }` otherwise), so a state stays serializable; setting an equal value is `unchanged`. It is not namespaced or versioned: for validated, migratable data use the slot. (`window/create { data }` keeps accepting any payload.)

## Limits

| Limit | Value |
| --- | --- |
| Namespace length | 128 characters (`MAX_NAMESPACE_LENGTH`) |
| One value, as JSON | 262144 bytes (`MAX_EXTENSION_BYTES`) |
| Nesting | 64 deep (this also stops a cycle) |
| Values visited by one check | 200000 (a value that shares sub-objects many times is refused as `too-large` after that many visits, in milliseconds, before it can exhaust memory) |
| Namespaces in the slot | 64 (`MAX_EXTENSION_NAMESPACES`); one more is `limit-exceeded` |
| The whole slot, as JSON | 2097152 bytes (`MAX_EXTENSION_SLOT_BYTES`); more is `limit-exceeded` |
| Value type | plain JSON only: no `undefined`, holes in arrays, functions, symbols, `bigint`, `NaN`/`Infinity`, `Date`, `Map`, class instances or an own `__proto__` key |

`limit-exceeded` is category `conflict` (well formed, but over a limit) with `detail: { namespace?, limit: "namespaces" | "bytes", max }`; replacing or removing a namespace is always possible. The slot is for small bookkeeping, not for documents: every undo step holds the whole state, and `snapshot` and `diffStates` walk it, so keep values small.

What it does **not** do: it does not validate unregistered data, it does not migrate between namespaces, it does not clean up after windows that close, and it is not a place for secrets (it is serialized with the state).

## Using it with the joint proposal

The two features are designed to be used together. An adapter that links windows keeps the links in the slot and verifies them over the final joint placement (`linksHold` reads a window the command did not change from `ctx.state`, and `whoBrokeIt` reads `ctx.settled[id].changedBy` to name the policy that moved a linked window away from what the link asked for):

```js
const NS = "example/links";
const wm = createWindowManager({
  extensionData: { [NS]: { version: 1, validate: (v) => Array.isArray(v?.links) || { reason: "needs-links" } } },
  policies: [
    // companions: a linked window follows the edited one (reads the links from ctx.state.extensions)
    { name: "links-follow", prefer: () => null, companions: (rect, ctx) => followLinks(ctx.state.extensions[NS]?.value.links, ctx.id, rect) },
    // checkAll: a host requirement that clamped a companion would silently break a link; refuse the whole edit instead
    { name: "links-hold", kind: "requirement", checkAll: (ctx) => linksHold(ctx.state.extensions[NS]?.value.links, ctx) || { ok: false, reason: "link-broken", detail: { blockedBy: whoBrokeIt(ctx.settled) } } },
  ],
});
```

`ctx.proposal`, `ctx.root` and `checkAll` are described with the geometry policies: [The joint proposal](./manager.md#the-joint-proposal-ctxproposal-ctxroot-and-checkall).
