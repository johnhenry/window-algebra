import { createWindowManager, createState, rulesFor, listRules, effectiveRules } from "../../src/index.mjs";
import type { UpdateResult, Observation, WindowChange, RuleHandle, RuleView, Rule, AddRuleResult, StagedManager, Disposer, State, WindowRecord } from "../../src/index.mjs";
import { attachInput, createDomRenderer, createFrameScheduler, attachSync } from "../../src/browser/index.mjs";
import { attachStage } from "../../src/bindings/element.mjs";

const wm = createWindowManager({ history: true });

// subscribe keeps its signature; observe is the disposable
const off: () => void = wm.subscribe((state, events, command) => void [state.focus, events.length, command]);
off();
const sub: Observation = wm.observe((state: State) => void state, { initial: true });
sub.flush();
sub.cancel();
const closed: boolean = sub.closed;
void closed;
{
  using scoped = wm.observe(() => {});
  scoped.dispose();
}
using disposable: Disposer = wm.observe(() => {});
void disposable;

// targeted observation
const watch: Observation = wm.observeWindow(wm.ref("a"), (change: WindowChange, info) => {
  const w: WindowRecord | undefined = change.window;
  const kind: "initial" | "added" | "removed" | "changed" = change.kind;
  void [w, kind, info.state, info.initial];
});
watch.dispose();
const select = wm.observeSelector((s) => s.focus.window, (value, previous) => {
  const v: string | null = value;
  const p: string | null | undefined = previous;
  void [v, p];
}, { equals: "shallow", schedule: createFrameScheduler(), onError: (e) => void e });
select.dispose();
const unsub: () => void = wm.subscribeSelector((s) => Object.keys(s.windows).length, (n) => void n.toFixed(0));
unsub();
// @ts-expect-error an unknown equality policy
wm.observeSelector((s) => s.focus.window, () => {}, { equals: "loose" });
// @ts-expect-error a window target is an id or a ref, not a number
wm.observeWindow(7, () => {});

// dispose and own
wm.own(sub);
wm.own(() => {});
wm.dispose();
wm[Symbol.dispose]();

// snapshot, restore, reset, clone
const snap: State = wm.snapshot();
const restored = wm.restoreState(snap);
if (!restored.ok) {
  const reason: string = restored.reason;
  void reason;
}
wm.reset({ history: "clear" });
const copy = wm.clone({ renderer: { commit() {} } });
const again: typeof wm = copy;
void again;
// @ts-expect-error history is "keep" or "clear"
wm.reset({ history: "forever" });

// rules
const rule: Rule = { id: "x", match: { app: "term" }, lifetime: "continuous", set: { draggable: false }, priority: 2, enabled: true };
const added: AddRuleResult = wm.addRule(rule, { index: 0 });
if (added.ok) {
  const handle: RuleHandle = added.handle;
  const id: string = added.id;
  const view: RuleView | undefined = handle.rule;
  handle.disable();
  handle.replace({ set: { layer: "top" } });
  void [id, view];
}
wm.removeRule("x");
wm.moveRule(wm.rule("x"), 0);
const views: readonly RuleView[] = wm.rules;
const info = wm.rulesFor("a");
if (info.ok) {
  const ids: string[] = info.effective.map((r) => r.id);
  const field = info.governed.draggable;
  void [ids, field, views];
}
const state = createState();
void [rulesFor(state, "a"), listRules(state), effectiveRules(state, { id: "a" })];
// @ts-expect-error a continuous field is draggable or constraints
const bad: Rule = { lifetime: "forever" };
void bad;

// staged
wm.transaction((s: StagedManager) => {
  s.addRule(rule);
  s.removeRule("x");
  const staged: readonly RuleView[] = s.rules;
  void staged;
  // @ts-expect-error observation is not available in a staged manager
  s.observe(() => {});
  // @ts-expect-error neither is disposal
  s.dispose();
  // @ts-expect-error handles dispatch on the real manager
  s.rule("x");
});

// bindings are disposable
declare const host: Element;
const detach = attachInput({ root: host, wm });
detach();
detach.dispose();
const renderer = createDomRenderer({ root: host });
renderer.dispose();
renderer.destroy();
const stage = attachStage(host, { wm });
stage.dispose();
stage.detach();
const sync = attachSync({ wm });
sync.dispose();
const frame = createFrameScheduler();
frame.cancel();
frame.flush();
{
  using handle = attachStage(host, { wm });
  void handle;
}

// review fixes: overrides, reused ids, scheduler tokens
const released: UpdateResult = wm.clearOverride("w", "draggable");
void released;
// @ts-expect-error only the continuous fields can be released
wm.clearOverride("w", "layer");
wm.observeWindow("w", (change) => {
  const reused: true | undefined = change.reused;
  void reused;
});
const frameToken = frame(() => {});
frameToken.cancel();
