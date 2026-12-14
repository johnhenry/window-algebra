# TypeScript types

[API reference](./README.md) › TypeScript types

Every entry point ships declarations, and every `package.json` export has a `types` condition, so `import { update } from "@johnhenry/window-algebra"` is typed with no `@types` package and no build step.

| Import specifier | Declarations |
| --- | --- |
| `@johnhenry/window-algebra` | `src/index.d.mts` |
| `@johnhenry/window-algebra/browser` | `src/browser/index.d.mts` |
| `@johnhenry/window-algebra/algebra` | `src/algebra/nodes.d.mts` |
| `@johnhenry/window-algebra/transforms` | `src/algebra/transforms.d.mts` |
| `@johnhenry/window-algebra/layouts` | `src/layouts/index.d.mts` |
| `@johnhenry/window-algebra/css` | `src/css/compile.d.mts` |
| `@johnhenry/window-algebra/react` | `src/bindings/react.d.mts` |
| `@johnhenry/window-algebra/element` | `src/bindings/element.d.mts` |
| `@johnhenry/window-algebra/explain` | `src/explain.d.mts` |

They live next to the source (`.d.mts` beside `.mjs`), so `files: ["src"]` already ships them; the shared vocabulary is in `src/types/` (`state`, `commands`, `events`, `tree`, `render`). `moduleResolution` `node16`/`nodenext`/`bundler` read the `exports` map; an older `node10` resolver reads `typesVersions`. The browser entry's types use the DOM lib (`Element`, `Document`); the root entry's do not.

## Commands: a discriminated union

`Command` is a union of 69 interfaces keyed by `type`, each with its exact payload. Narrow it with `switch (command.type)`, and `update`, `wm.dispatch` and every convenience method are checked against it.

```ts
import { update, type Command, type CommandOf, type Event } from "@johnhenry/window-algebra";

const describe = (command: Command): string => {
  switch (command.type) {
    case "window/drop":
      return `${command.id} on ${command.target} (${command.zone})`; // zone: "center" | "left" | ...
    case "config/set":
      return String(command.direction ?? command.gap);               // the patch's fields are the command's
    default:
      return command.type;
  }
};

update(state, { type: "window/close" });                 // error: `id` is required
update(state, { type: "window/drop", id: "a", target: "b", zone: "middle" }); // error: not a DropZone

const close: CommandOf<"window/close"> = { type: "window/close", id: "a" };
```

`CommandType` is the union of the type strings (`COMMANDS` has the same value at runtime); `CommandOf<T>` picks one member. Every command also accepts the manager's `gesture?: string` and `immediate?: boolean`. Per-command payloads, events and rejections are in [Commands](./commands.md).

**Commands of your own** are covered under [Handler maps](#handler-maps) below. Without a handler for it, a custom command is a type error, so a typo in a built-in is still caught.

## Handler maps

A handler map is an object keyed by command type. It is **discriminated**: each key fixes the command its handler receives, so there is no `any` to narrow by hand, and it needs nothing but this package (registration is independent of Constrain or any other solver; they register through the same maps).

```ts
import { createWindowManager, defineHandlers, update, type State } from "@johnhenry/window-algebra";

type Ping = { type: "my/ping"; n: number };
type Pong = { type: "my/pong"; label: string };

// 1. Name the custom commands: each handler's `command` is narrowed with no annotation.
const wm = createWindowManager<Ping | Pong>({
  extensions: {
    "my/ping": (state, command) => ({ state }),              // command: Ping
    "my/pong": (state, command) => ({ state }),              // command: Pong
    "window/move": (state, command) => ({ state }),          // an optional built-in override: command: WindowMove
  },
  history: { ignore: ["my/ping"] },                          // checked against the known types
});
wm.dispatch({ type: "my/pong", label: "x" });                // dispatch, simulate, log, subscribe, onRejected all know both
wm.dispatch({ type: "my/pong", label: 1 });                  // error
wm.dispatch({ type: "my/pang" });                            // error
```

```ts
// 2. Or let the handlers say it: annotate the `command` parameter and `C` is inferred.
const inferred = createWindowManager({
  extensions: { "my/ping": (state: State, command: Ping) => ({ state }) },
});
inferred.dispatch({ type: "my/ping", n: 1 });                // ok

// 3. Compose with object spread. Group maps with defineHandlers<C>, then spread them together.
const pingers = defineHandlers<Ping>({ "my/ping": (state, command) => ({ state }) });
const pongers = defineHandlers<Pong>({ "my/pong": (state, command) => ({ state }) });
const both = createWindowManager({ extensions: { ...pingers, ...pongers } });   // both commands inferred
```

| Type | What it is |
| --- | --- |
| `HandlerMap<C>` | The map for custom commands `C`: one **required** handler per custom `type` (its `command` is that member of `C`), plus **optional** overrides of any built-in (its `command` is that built-in's payload). `HandlerMap` alone is the built-ins. |
| `BuiltInHandlers`, `CustomHandlers<C>` | The two halves of a `HandlerMap`. |
| `CommandHandler<C = any>` | `(state, command: C) => HandlerResult`. `HandlerResult` is `{ state, events?, effects? }`. |
| `CommandsOf<H>` | The custom commands a map handles, read from the `command` parameter of each non-built-in handler. |
| `defineHandlers<C>(map)`, `defineHandlers(map)` | The identity at run time (it only checks every value is a function). It type-checks a group of handlers against `C` so it can be spread elsewhere; with no `<C>` it infers the commands from the annotated handlers, as `createWindowManager` does, and returns the map with its own type. |
| `Extensions` | The loose `Record<string, CommandHandler>` for a registry built at run time. Accepted wherever a map is, and it yields `WindowManager<never>`, so a loose registry does not widen what `dispatch` accepts. |

**Overrides.** A later key in a spread replaces an earlier one (`{ ...base, "window/move": mine }`), and the replacement is checked against the built-in command: a `window/move` handler that declares `command: Ping` is an error. At run time the override replaces the built-in handler and `COMMANDS` still lists only the built-ins.

**Pure functions.** `update`, `reduce` and `replay` take the same maps. A custom command needs a map that handles it; a built-in command takes an optional loose map:

```ts
update(state, { type: "my/ping", n: 1 }, pingers);           // ok
update(state, { type: "my/pong", label: "x" }, pingers);     // error: no handler for my/pong
update(state, { type: "my/ping", n: "1" }, pingers);         // error: payload
update(state, { type: "my/ping", n: 1 });                    // error: without extensions it is a typo
update(state, { type: "window/move", id: "a", x: "bogus" }, {}); // error: a built-in payload is always checked
```

**Rules of the road.** A handler's second parameter must be annotated, or named by `createWindowManager<C>`, for `C` to be known: with neither, its `command` is typed `never`, so reading a field of it is a compile error rather than a silent `any`, and the handler contributes no command to `C`. An unannotated *first* parameter is fine. The key must name the command its handler takes: a `Pong` handler filed under `"my/ping"` is an error. `createWindowManager<Ping>()` and `createWindowManager<Ping>({})` are errors too: naming custom commands means supplying their handlers. `EditPatch` is `Partial<Rect<number>>` with `"center"` allowed for `x` and `y`, so any `Partial<Rect>` is a valid patch. In the inferred form, put `extensions` before context-sensitive options like `onEffect`.

## Events and effects

`Event` is the union of the 49 event interfaces (`UpdateEvent` for those `update` returns, `ManagerEvent` for `history/changed`, `state/loaded`, `state/load-rejected`), with the exact fields documented in [Events](./events.md); `EventOf<"window/focused">` picks one. `Effect` is `{ type: "render" } | { type: "focus"; id: string | null }`. `command/rejected.reason` is a `RejectionReason` (every reason in [Errors](./errors.md)), widened to `string` because an extension may add its own. `update` returns `UpdateResult = Succeeded | Rejected` (discriminated on `ok` and `outcome`; see [Results](./manager.md#results-ok-outcome-edits-change)); `batch` and the manager's transactions return `BatchResult`, and a transaction callback receives a `StagedManager<C>`.

## State

`State`, `WindowRecord`, `WorkspaceRecord`, `OutputRecord`, `Config` and friends mirror [State](./state.md). A `LayoutSpec` is a union of the built-in specs (`MasterStackSpec`, `ColumnsSpec`, `BspSpec`, `TreeSpec`, ...) discriminated by `type`, a `CustomLayoutSpec` (any other `type`, for layouts you register) or a `LayoutInterpreter` function. `ConfigInput` is what `createState({ config })` and `config/set` take.

The layout algebra's nodes (`LayoutNode` = `ViewNode | RowNode | ... | AnchorNode`) are `readonly`, as they are deep-frozen at runtime; constructors take options-first and `NodeChild` (nodes, nested arrays, or dropped `null`/`undefined`/`false`).

## The manager

`WindowManager<C>` has every method, getter and convenience helper of [the manager](./manager.md). The type parameter `C` is the union of your own command types (default `never`): `dispatch`, `simulate`, `subscribe` and `log` take `Command | C`; `createWindowManager` [infers it](#handler-maps) from your handler map.

Window-taking methods accept `WindowTarget` (`string | WindowRef`). `WindowRef` is a branded interface (`id`, `exists`, `window`, `toJSON`) obtained from `wm.ref(id)`; it cannot be built from an object literal, and a command's own `id` stays `string`. `move`, `resize` and `edit` take `MovePatch` (`Partial<Point<number | "center">>`), `ResizePatch` (`Partial<Size>`) and `EditPatch` (their intersection); positional numbers are a type error since 0.2.0. `ResolvedRect` (what `wm.rect`, `windowGeometry` and `resolvePlacement` return) is a discriminated union on `available`, so `rect` can only be read after narrowing.

The geometry vocabulary is generic with numeric defaults: `Point<T = number>`, `Size<T = number>`, `Rect<T = number>`, `Insets<T = number>`. A numeric `Rect` is a resolved rectangle; `Placement` (`Point<Coordinate> & Size`) is the broader request.

## Checked in CI

- `npm run test:types` runs `tsc --noEmit` over `test/types/usage.mts`, a typed usage file that imports every entry point the way a consumer would. It also holds `// @ts-expect-error` lines (a wrong zone, a missing `id`, a misspelled field, an unknown command, ...) that **must fail to compile**, so a type that goes loose breaks the build. `test/types/handlers.mts` (handler maps: narrowing, inference, spread composition, overrides, missing and wrong-payload handlers) and `test/types/geometry-edits-refs.mts` (the geometry types, object patches, references) are strict positive and negative suites in the same run.
- `test/types.test.mjs` keeps the declarations honest: the `Command` union lists exactly `COMMANDS`; the `Event` union lists exactly the events in `docs/api/events.md`; every documented rejection reason is in `RejectionReason`; for each entry point the runtime exports and the declared exports match in both directions (a generated file that touches every runtime export is compiled by `tsc`); and every `package.json` export has a `types` condition pointing at a file that ships.

## Why hand-written

`tsc --declaration --allowJs --emitDeclarationOnly` was tried first. From this JavaScript it produces `any` for nearly everything that matters (`update(state: any, command: any, extensions: any)`), because a command's payload and an event's fields are implicit in the handlers' bodies, so it cannot produce a discriminated union, and it marks optional parameters as required. The JSDoc in the source documents options, not shapes. The declarations are therefore written by hand beside the sources, and the tests above are what keep them from drifting.
