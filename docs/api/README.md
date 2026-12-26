# window-algebra API reference

The complete reference for every public export of `@johnhenry/window-algebra`. It is organised by area. Each page was written against the source in `src/` and the tests in `test/`. If a page and the code disagree, the code is right and the page has a bug.

For the rationale, prior art and open questions, see the design document, [`docs/PRD.md`](../PRD.md). For a guided tour, start with the [README](../../README.md).

## Pages

| Page | Covers |
| --- | --- |
| [State](./state.md) | The state shape (windows, workspaces, outputs, focus, stack), `createState`, `createWorkspace`, `createOutput`, `createWindowRecord`, `LAYERS`, `ROLES`, `STATUSES`, `DEFAULT_OUTPUT`, and every `config` key with its default (`DEFAULT_CONFIG`, including `drag`, `rules`, `urgency`, `snap`). |
| [Commands](./commands.md) | `update`, `reduce`, `replay`, `COMMANDS`, extensions, the `{ state, events, effects }` protocol, and **all 70 built-in commands**: payload fields, events emitted, effects and rejection reasons. |
| [Events and effects](./events.md) | Every event type (50, including the manager's `history/changed`, `state/loaded` and `state/load-rejected`), its fields and which commands emit it, and the two effect types. |
| [Queries](./queries.md) | Every read-only query (`isVisible`, `focusable`, `paintOrder`, `modalTarget`, …), the rule helpers (`matchRules`, `validRules`, `MATCH_FIELDS`, `SET_FIELDS`) `inspectWindow`/`explainWindow`/`explainCommand` with their reason codes, and `presentationContext`. |
| [Layout algebra](./algebra.md) | The eleven primitives and every option each one accepts, `container`/`modifier`, the type guards, `validate`, `fromJSON`, and all tree transforms (`transform`, `walk`, `fold`, `mirror`, `rotate`, …). |
| [Layouts and modifiers](./layouts.md) | `derive`, `LAYOUTS` and every layout type's spec options, the derived-layout functions (`masterStack`, `spiral`, `dock`, …), the BSP and docking-tree helpers, split sizing (`layout/resize-split` paths), and layout modifiers (`MODIFIERS`, `withModifiers`, …). |
| [Drag and drop](./drops.md) | Drop semantics per layout, `DROPS`, drop interpreters (`orderDrops`, `createDropHandler`, `dropInterpreterFor`), the drag-mode helpers, and the pure pointer helpers (`dropZoneAt`, `dropTargetAt`, `previewDrop`, `zoneRect`). |
| [compile and CSS](./compile.md) | `compile`, the render-tree shape, element keys, every attribute and CSS mapping, `toHTML`, `styleText`, `tracks`, `px`, `anchorName`, `tabId`/`panelId`, `SPLITTER_SIZE`, `BASE_CSS` and its custom properties. |
| [Theming](./theming.md) | The `--wa-*` custom properties (colours, radii, spacing, focus ring, splitter, title bar, window chrome, shadows, ghost), their light, dark and `prefers-contrast: more` defaults, `THEME_TOKENS`, `THEME_CSS`. |
| [Geometry and interaction](./geometry.md) | The `Point`/`Size`/`Rect` types, requested placement versus resolved rectangle (`placementOf`, `resolvePlacement`, `windowGeometry`), physical and logical edges, coordinate spaces (`createCoordinateSpaces`), the `geometry` namespace (rects, `constrainSize`, `sizeToCells`, …), `positionPopup`, move/resize/ratio gesture math (including `createPinch`, `updatePinch`, `swipeOf`), and snap zones and magnetism. |
| [The manager](./manager.md) | `createWindowManager`: options, every method and getter, object-based `move`/`resize`/`edit`, window references (`ref`, `refs`), gestures, edit sessions (`beginEdit`), `inspect`/`explain`, geometry policies, the command log, `load`/`serialize`, multiple renderers. |
| [Browser adapters](./browser.md) | `createDomRenderer` (reconciliation, measurement, the anchor fallback, animation, `release`/`adopt`), `attachInput` (options, markup contract, attributes it sets, keyboard), the built-in window chrome (`chrome`, `chromeSurface`), surfaces, schedulers, `createOverlay` (the stage annotation layer), and `attachPopouts`. |
| [Command palette](./palette.md) | `createPalette` (the WAI-ARIA combobox/listbox UI, shortcut, options), the pure catalog (`COMMAND_CATALOG`, `paletteEntries`, `fuzzyMatch`, field helpers), `<wa-palette>`. |
| [Cross-tab sync](./sync.md) | `attachSync`: BroadcastChannel state snapshots, the Lamport-clock last-writer-wins policy, undo/redo and pop-out behaviour, `toSnapshot`/`fromSnapshot`. |
| [Framework bindings](./bindings.md) | `createReactBindings` (`useWindowManager`, `useWindowState`, `WindowManagerStage`) and the `<wa-stage>` custom element (`defineWindowAlgebraElement`, `attachStage`). |
| [Extension data](./extensions.md) | The extension-data slot (`state.extensions`): `extension/set`, `extension/remove`, `window/set-data`, `wm.extensionData`/`setExtensionData`/`removeExtensionData` (also staged), registration (`validate`, `migrate`, versions), refusals on load, and the joint-proposal view policies get (`ctx.proposal`, `ctx.root`, `checkAll`). |
| [Versioning and migration](./versioning.md) | `STATE_VERSION`, `migrate`, `MIGRATIONS`, what each migration step does, how to add one, and the known `config.snap` gap. |
| [TypeScript types](./types.md) | The shipped `.d.mts` declarations: the `Command` and `Event` unions, `State`, `WindowManager<C>`, typed handler maps (`HandlerMap`, `defineHandlers`, `CommandsOf`) and how custom commands are inferred, and how the types are tested. |
| [Errors](./errors.md) | What is rejected as an event and what throws, with every rejection reason in one table. |
| [Migrating to 0.2.0](../migration/0.2.0.md) | The breaking change (`move`/`resize` take object patches), before/after examples, the first-party consumer audit. |
| [Migrating to 0.5.0](../migration/0.5.0.md) | Handlers, layouts, drop interpreters and modifiers are read by own key; an inherited entry is an unknown type. |
| [Migrating to 0.4.0](../migration/0.4.0.md) | `category` on every geometry and query failure, `limit-exceeded` is `conflict`. |
| [Migrating to 0.3.0](../migration/0.3.0.md) | `STATE_VERSION` 4 (the extension-data slot), what an older build does with a 0.3.0 snapshot, and the new policy context. |

## Entry points

`package.json` `exports` maps these subpaths. Every one is plain ESM and has no dependencies.

| Import specifier | File | Contents |
| --- | --- | --- |
| `@johnhenry/window-algebra` | `src/index.mjs` | Everything pure (algebra, transforms, layouts, geometry, interaction, state, commands, queries, history, compile, the command palette's catalog) plus `createWindowManager`. Runs in Node, workers and browsers. |
| `@johnhenry/window-algebra/browser` | `src/browser/index.mjs` | `createDomRenderer`, `attachInput`, `DEFAULT_MOVE_KEYS`, `htmlSurface`, `lazySurface`, `iframeSurface`, `canvasSurface`, `createSurfaceRegistry`, `createFrameScheduler`, `immediateScheduler`, `attachPopouts`, `attachSync`, `toSnapshot`, `fromSnapshot`, `attachDirection`, `pageDirection`, `createOverlay`, `OVERLAY_KINDS`, `createPalette`, `parseShortcut`, `matchesShortcut`, `PALETTE_CSS`, and the window chrome: `chromeSurface`, `buildChrome`, `setChromeTitle`, `CHROME_BUTTONS`, `DEFAULT_CHROME_BUTTONS`, `DEFAULT_CHROME_LABELS`. Importing it touches no DOM; calling the functions does. |
| `@johnhenry/window-algebra/algebra` | `src/algebra/nodes.mjs` | Just the primitives, guards, `validate`, `fromJSON` and the kind lists. |
| `@johnhenry/window-algebra/transforms` | `src/algebra/transforms.mjs` | Just the tree transforms. |
| `@johnhenry/window-algebra/layouts` | `src/layouts/index.mjs` | The derived-layout functions and every BSP and docking-tree helper (including `isTreeContainer`). |
| `@johnhenry/window-algebra/css` | `src/css/compile.mjs` | `compile`, `toHTML`, `styleText`, `tracks`, `px`, `anchorName`, `tabId`, `panelId`, `SPLITTER_SIZE`, `BASE_CSS`, `RULES_CSS`, `CHROME_CSS`, `THEME_CSS`, `THEME_TOKENS`. |
| `@johnhenry/window-algebra/react` | `src/bindings/react.mjs` | `createReactBindings`. React is passed in, not imported. |
| `@johnhenry/window-algebra/element` | `src/bindings/element.mjs` | `defineWindowAlgebraElement`, `defineCommandPaletteElement`, `attachStage`. |
| `@johnhenry/window-algebra/explain` | `src/explain.mjs` | `inspectWindow`, `explainWindow`, `explainCommand`, `explainResult`, `inspectExtensions`, `describeReason`, `REASON_CODES`, `EXPLAIN_TOPICS`, `MESSAGES`. Opt-in: `createWindowManager({ explain })` installs `wm.inspect`/`explain`/`explainCommand`. |
| `@johnhenry/window-algebra/package.json` | `package.json` | The manifest. |

The root entry re-exports `geometry` as a namespace (`import { geometry } from "@johnhenry/window-algebra"`; `geometry.constrainSize(...)`) and re-exports `SIDES` from the positioner as `POPUP_SIDES`. The bindings are **not** re-exported from the root entry, so importing the root never pulls in binding code.

Internal modules that are not in `exports` (for example `src/state/update.mjs` directly) are not part of the public API. Helpers that exist in those modules but are not re-exported (`resolveDrop` and `dropHandlers` in `state/drops.mjs`, `foldRuleSets` and `explicitlySet` in `state/rules.mjs`) may change without notice.

## Conventions used throughout

- **Pure means pure.** `update`, `derive`, `compile`, every query, transform and geometry helper return new values and never mutate their inputs, touch the DOM, read the clock or use randomness. Ids are always supplied by the caller.
- **Immutable trees.** Layout-algebra nodes are deep-frozen. State objects are not frozen, but nothing in the library mutates them. Treat them as immutable.
- **Commands never throw.** Anything `update` cannot do comes back as a `command/rejected` event with a `reason`. The things that *do* throw are programmer errors in constructors and interpreters; see [Errors](./errors.md).
- **A no-op returns the same state reference.** `update(state, cmd).state === state` means nothing changed. The manager relies on this to skip history entries.
- **Rects** are `{ x, y, width, height }` in CSS pixels. Browser-side rects are relative to the renderer's root element.
