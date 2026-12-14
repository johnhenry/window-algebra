/**
 * Strict positive and negative type tests for the typed handler maps (#24): discriminated by command type,
 * narrowed parameters with no implicit any, custom commands inferred through createWindowManager, dispatch,
 * simulate, update and replay, and registration that needs nothing but this package. Every `@ts-expect-error`
 * line must fail to compile.
 */
import {
  createState,
  createWindowManager,
  defineHandlers,
  update,
  reduce,
  replay,
  type BuiltInHandlers,
  type Command,
  type CommandsOf,
  type CustomHandlers,
  type HandlerMap,
  type State,
  type UpdateResult,
  type WindowManager,
} from "@johnhenry/window-algebra";

type Ping = { type: "my/ping"; n: number };
type Pong = { type: "my/pong"; label: string };

const state: State = createState();

// ---------------------------------------------------------------- the map is keyed by command type and discriminated

const pingHandler: HandlerMap<Ping> = {
  "my/ping": (s, command) => {
    const n: number = command.n; // narrowed to Ping, not any
    // @ts-expect-error `label` belongs to Pong, not Ping
    command.label;
    void n;
    return { state: s };
  },
};

// A built-in key is optional and narrowed to that command's own payload.
const override: HandlerMap = {
  "window/move": (s, command) => {
    const id: string = command.id;
    const x: number | "center" | undefined = command.x;
    // @ts-expect-error `width` is a window/resize field, not a window/move field
    command.width;
    void id;
    void x;
    return { state: s };
  },
};
void override;

// @ts-expect-error a built-in key cannot hold a handler for a different command
const wrongKey: HandlerMap = { "window/close": (s: State, command: Ping) => ({ state: s }) };
void wrongKey;

// @ts-expect-error a custom command in `C` must have a handler (the key is required)
const missing: HandlerMap<Ping | Pong> = pingHandler;
void missing;

// @ts-expect-error a key that is neither built-in nor in `C` is a typo
const stray: HandlerMap<Ping> = { "my/ping": (s) => ({ state: s }), "my/pnig": (s) => ({ state: s }) };
void stray;

// The two halves are exported for people who want them separately.
const builtIns: BuiltInHandlers = { "window/close": (s, command) => ({ state: s, events: [{ type: "window/closed", id: command.id }] }) };
const customs: CustomHandlers<Ping> = pingHandler;
void builtIns;
void customs;

// ---------------------------------------------------------------- createWindowManager<C>: named commands, no annotations needed

const named = createWindowManager<Ping | Pong>({
  extensions: {
    "my/ping": (s, command) => {
      const n: number = command.n;
      void n;
      return { state: s };
    },
    "my/pong": (s, command) => {
      const label: string = command.label;
      void label;
      return { state: s };
    },
  },
  history: { ignore: ["my/ping", "window/focus"] },
  onRejected: (_rejection, command) => void command.type,
});
named.dispatch({ type: "my/pong", label: "x" });
named.dispatch({ type: "window/close", id: "a" });
named.simulate({ type: "my/ping", n: 1 });
const logged: ReadonlyArray<Command | Ping | Pong> = named.log;
void logged;
// @ts-expect-error label must be a string
named.dispatch({ type: "my/pong", label: 1 });
// @ts-expect-error a custom command with a missing field
named.dispatch({ type: "my/ping" });
// @ts-expect-error not a built-in and not declared
named.dispatch({ type: "my/pang" });
// @ts-expect-error the same for a dry run
named.simulate({ type: "my/pang" });
// @ts-expect-error `Pong` was declared, so its handler is required
createWindowManager<Ping | Pong>({ extensions: { "my/ping": (s) => ({ state: s }) } });
// @ts-expect-error an override whose parameter is for another command
createWindowManager<Ping>({ extensions: { "my/ping": (s) => ({ state: s }), "window/move": (s, command: Ping) => ({ state: s }) } });

// ---------------------------------------------------------------- createWindowManager inferring C from annotated handlers

const inferred = createWindowManager({
  extensions: { "my/ping": (s: State, command: Ping) => ({ state: s, effects: [{ type: "render" as const }] }) },
  history: { ignore: ["my/ping"] },
  onEffect: (_effect, wm) => void wm.dispatch({ type: "my/ping", n: 2 }),
});
inferred.dispatch({ type: "my/ping", n: 1 });
inferred.simulate({ type: "my/ping", n: 1 });
// @ts-expect-error the inferred command has `n: number`
inferred.dispatch({ type: "my/ping", n: "1" });
// @ts-expect-error unknown type
inferred.dispatch({ type: "my/nope" });
// @ts-expect-error `ignore` only takes known types
createWindowManager({ extensions: { "my/ping": (s: State, command: Ping) => ({ state: s }) }, history: { ignore: ["my/pnig"] } });

// An unannotated handler in the inferred form gets `never`, not a silent `any`.
createWindowManager({
  extensions: {
    "my/ping": (s: State, command) => {
      // @ts-expect-error `command` is never: annotate it, or name the commands with createWindowManager<C>
      command.n;
      return { state: s };
    },
  },
});

// Composition by object spread: both commands are inferred; the later key wins.
const pingers = defineHandlers<Ping>({ "my/ping": (s, command) => ({ state: s, events: [], effects: command.n > 0 ? [{ type: "render" }] : [] }) });
const pongers = defineHandlers<Pong>({ "my/pong": (s) => ({ state: s }) });
const composed = createWindowManager({ extensions: { ...pingers, ...pongers } });
composed.dispatch({ type: "my/ping", n: 1 });
composed.dispatch({ type: "my/pong", label: "ok" });
// @ts-expect-error neither map handles my/pang
composed.dispatch({ type: "my/pang" });
// A spread override of a built-in keeps its narrowed parameter.
createWindowManager({ extensions: { ...pingers, "window/move": (s, command) => ({ state: s, events: [{ type: "window/moved", id: command.id, placement: { x: 0, y: 0, width: 1, height: 1 } }] }) } });
// @ts-expect-error an override of a built-in cannot take another command's payload
createWindowManager({ extensions: { ...pingers, "window/move": (s: State, command: Pong) => ({ state: s }) } });
// Types read from a map:
const fromMap: CommandsOf<typeof pingers & typeof pongers> = { type: "my/pong", label: "x" };
void fromMap;
// @ts-expect-error not one of the map's commands
const notFromMap: CommandsOf<typeof pingers> = { type: "my/pong", label: "x" };
void notFromMap;

// A loosely typed registry (built at run time) still works and yields a manager that takes built-ins.
const registry: Record<string, (s: State, command: any) => { state: State }> = {};
const loose: WindowManager<never> = createWindowManager({ extensions: registry });
loose.dispatch({ type: "window/close", id: "a" });
// @ts-expect-error a loose registry does not make arbitrary commands valid on the manager
loose.dispatch({ type: "my/ping", n: 1 });

// ---------------------------------------------------------------- update, reduce, replay

const out: UpdateResult = update(state, { type: "my/ping", n: 1 }, pingHandler);
reduce(state, { type: "my/ping", n: 1 }, { "my/ping": (s, command) => ({ state: { ...s, urgent: command.n > 0 ? s.urgent : [] } }) });
replay(state, [{ type: "window/create", id: "a" }, { type: "my/ping", n: 2 }], pingHandler);
void out;
// @ts-expect-error payload does not match
update(state, { type: "my/ping", n: "1" }, pingHandler);
// @ts-expect-error no handler for this custom command
update(state, { type: "my/pong", label: "x" }, pingHandler);
// @ts-expect-error without extensions a custom command is a typo
update(state, { type: "my/ping", n: 1 });
// @ts-expect-error a built-in command is still checked
update(state, { type: "window/close" });
// @ts-expect-error replay: the custom command in the list needs its handler
replay(state, [{ type: "my/pong", label: "x" }], pingHandler);
// A built-in command with a loose map or none is unchanged.
update(state, { type: "window/close", id: "a" });
update(state, { type: "window/close", id: "a" }, { "window/focus": (s) => ({ state: s }) });
// A loosely typed registry is accepted for a custom command, as before.
update(state, { type: "my/ping", n: 1 }, registry);

// ---------------------------------------------------------------- registration is independent of Constrain

// Nothing above imports anything but this package. A solver that wants to register commands gets the same types:
export const registerWith = <C extends { type: string }>(handlers: HandlerMap<C>): WindowManager<C> => createWindowManager<C>({ extensions: handlers });
registerWith<Ping>(pingHandler).dispatch({ type: "my/ping", n: 3 });

// ---------------------------------------------------------------- review fixes: built-ins stay checked beside an extensions argument

// A built-in command is checked against its own payload whatever the `extensions` argument is.
update(state, { type: "window/move", id: "a", x: 5 }, {});
update(state, { type: "window/move", id: "a", x: 5 }, pingHandler);
// @ts-expect-error a bogus built-in payload is not rescued by an (empty) extensions map
update(state, { type: "window/move", id: "a", x: "bogus" }, {});
// @ts-expect-error nor by a map that handles another command
update(state, { type: "window/move", id: "a", x: "bogus" }, pingHandler);
// @ts-expect-error a built-in command with a missing required field
update(state, { type: "window/focus" }, {});
// @ts-expect-error the same for reduce
reduce(state, { type: "window/move", id: "a", x: "bogus" }, {});
// @ts-expect-error reduce, missing field
reduce(state, { type: "window/focus" }, pingHandler);
// @ts-expect-error replay, bogus built-in payload in the list
replay(state, [{ type: "window/move", id: "a", x: "bogus" }], {});
// @ts-expect-error replay, missing field among valid custom commands
replay(state, [{ type: "window/focus" }, { type: "my/ping", n: 1 }], pingHandler);
// A mixed list of valid built-ins and customs still compiles.
replay(state, [{ type: "window/focus", id: "a" }, { type: "my/ping", n: 1 }], pingHandler);

// ---------------------------------------------------------------- review fixes: declared customs need handlers, keys tie to types

// @ts-expect-error `Ping` is declared but no options (so no handler) are given
createWindowManager<Ping>();
// @ts-expect-error empty options: still no handler for `Ping`
createWindowManager<Ping>({});
// @ts-expect-error other options, no extensions
createWindowManager<Ping>({ history: true });
// Declared customs with their handlers, and no customs with none, are fine.
createWindowManager<Ping>({ extensions: pingHandler });
createWindowManager({ history: true });
createWindowManager();
// @ts-expect-error the key "my/ping" holds a handler for Pong: the key must match the command's type
createWindowManager({ extensions: { "my/ping": (s: State, command: Pong) => ({ state: s }) } });
// @ts-expect-error the same through a spread
createWindowManager({ extensions: { ...pingers, "my/ping": (s: State, command: Pong) => ({ state: s }) } });
// @ts-expect-error a spread that leaves a declared command unhandled
createWindowManager<Ping | Pong>({ extensions: { ...pingers } });
// @ts-expect-error a misfiled handler inside defineHandlers is caught the same way
defineHandlers({ "my/ping": (s: State, command: Pong) => ({ state: s }) });
// The key matched to its command type still infers.
createWindowManager({ extensions: { ...pingers, ...pongers } }).dispatch({ type: "my/pong", label: "x" });

// ---------------------------------------------------------------- review fixes: defineHandlers infers from annotated handlers

const defined = defineHandlers({ "my/ping": (s: State, command: Ping) => ({ state: s, events: [], effects: command.n > 0 ? [{ type: "render" as const }] : [] }) });
createWindowManager({ extensions: defined }).dispatch({ type: "my/ping", n: 1 });
const definedBoth = defineHandlers({ ...defined, "my/pong": (s: State, command: Pong) => ({ state: s }) });
createWindowManager({ extensions: definedBoth }).dispatch({ type: "my/pong", label: "x" });
const fromDefined: CommandsOf<typeof defined> = { type: "my/ping", n: 1 };
void fromDefined;
