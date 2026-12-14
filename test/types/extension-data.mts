import { createWindowManager, createState, createExtensionData, replay, update, diffStates, WindowAlgebraError, MAX_EXTENSION_BYTES, MAX_EXTENSION_NAMESPACES, MAX_EXTENSION_SLOT_BYTES } from "../../src/index.mjs";
import type { ExtensionDataRegistrations, ExtensionRegistration, ExtensionEnvelope, JSONValue, RequirementPolicy, PolicyContext, JointContext, SettledWindow, State, Command, EventOf } from "../../src/index.mjs";
import * as explain from "../../src/explain.mjs";

const NS = "@johnhenry/constrain/window-algebra";
type Links = { links: Array<{ a: string; b: string }> };

const registration: ExtensionRegistration = {
  version: 2,
  validate: (value) => (Array.isArray((value as Links | null)?.links) ? true : { reason: "needs-links", detail: { got: typeof value } }),
  migrate: (from, value) => (from < 2 ? { links: [] } : value),
};
const registrations: ExtensionDataRegistrations = { [NS]: registration };

const wm = createWindowManager({ extensionData: registrations, explain });
const set = wm.setExtensionData(NS, { links: [{ a: "x", b: "y" }] });
const ok: boolean = set.ok;
void ok;
const value: Readonly<JSONValue> | undefined = wm.extensionData(NS);
const all: Readonly<Record<string, Readonly<JSONValue>>> = wm.extensionData();
void [value, all];
wm.removeExtensionData(NS, { history: false });
wm.setData("a", { anything: 1 });
const namespaces: ReadonlyArray<{ readonly namespace: string; readonly version: number }> = wm.extensionNamespaces;
void namespaces;
const info = wm.inspectExtensions();
const first: string | undefined = info.namespaces[0]?.namespace;
void first;

// the staged manager has the data methods too, and not the ones that need the real manager
wm.transaction((tx) => {
  tx.setExtensionData(NS, { links: [] });
  const staged: Readonly<JSONValue> | undefined = tx.extensionData(NS);
  void staged;
  tx.setData("a", null);
  // @ts-expect-error not available on a staged manager
  tx.extensionNamespaces;
});

// state and commands
const state: State = createState({ extensions: { [NS]: { links: [] } }, extensionData: registrations });
const slot: Record<string, ExtensionEnvelope> = state.extensions;
const version: number | undefined = slot[NS]?.version;
const stored: JSONValue | undefined = slot[NS]?.value;
void [version, stored];
// @ts-expect-error there is no parallel versions map
state.extensionVersions;
update(state, { type: "extension/set", namespace: NS, value: [1, "a", null, { k: true }] });
update(state, { type: "extension/remove", namespace: NS });
update(state, { type: "window/set-data", id: "a", data: { x: 1 } });
// @ts-expect-error a value must be JSON
update(state, { type: "extension/set", namespace: NS, value: () => 1 });
// @ts-expect-error a namespace is a string
update(state, { type: "extension/remove", namespace: 5 });

const changed: EventOf<"extension/changed"> = { type: "extension/changed", namespace: NS };
void changed;
const dataChanged: EventOf<"window/data-changed"> = { type: "window/data-changed", id: "a" };
void dataChanged;

// registry and replay
const registry = createExtensionData(registrations);
const checked = registry.check(NS, { links: [] });
void checked;
const replayed: State = replay(state, [] as Command[], undefined, { extensionData: registry });
void replayed;
const diff = diffStates(state, replayed);
const added: string[] = diff.extensions.added;
void [added, MAX_EXTENSION_BYTES, MAX_EXTENSION_NAMESPACES, MAX_EXTENSION_SLOT_BYTES];
if (checked.ok) {
  const copy: JSONValue = checked.value;
  const at: number = checked.version;
  void [copy, at];
} else {
  const reason: "invalid-state" | "invalid-extension-data" | "future-extension-version" | "limit-exceeded" = checked.reason;
  void reason;
}
try {
  createState({ extensions: { [NS]: undefined as never } });
} catch (error) {
  if (error instanceof WindowAlgebraError) {
    const why: string = error.reason;
    const kind: "invalid" | "missing" | "conflict" | "failed" = error.category;
    void [why, kind];
  }
}
// @ts-expect-error version is required
const noVersion: ExtensionRegistration = { validate: () => true };
void noVersion;
// @ts-expect-error validate is required
const noValidate: ExtensionRegistration = { version: 1 };
void noValidate;

// policies: ctx.proposal, ctx.root, checkAll
const joint: RequirementPolicy = {
  name: "links",
  kind: "requirement",
  checkAll: (ctx: JointContext) => {
    const a = ctx.proposal["a"]?.x;
    const slotLinks = ctx.state.extensions[NS]?.value;
    const how: SettledWindow | undefined = ctx.settled["a"];
    const by: readonly string[] | undefined = how?.changedBy;
    const other: boolean = ctx.kind === "other";
    const changed: readonly string[] = ctx.changed;
    void [slotLinks, by, other, ctx.command, changed];
    return a === undefined ? true : { ok: ctx.root === "a", reason: "root", detail: { a } };
  },
  check: (rect, ctx) => ctx.proposal[ctx.id]?.x === rect.x,
};
createWindowManager({ policies: [joint] });
const readonlyCtx = {} as PolicyContext;
// @ts-expect-error the proposal is read-only
readonlyCtx.proposal["a"] = {};

const readonlySettled = {} as JointContext;
// @ts-expect-error the provenance is read-only
readonlySettled.settled["a"] = { requested: {}, final: {}, changedBy: [] };
// @ts-expect-error checkAll is told a JointContext, which has no `companion`
readonlySettled.companion;
