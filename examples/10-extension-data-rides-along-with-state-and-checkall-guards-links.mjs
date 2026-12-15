// A package that layers something on top (here: links between windows) keeps its data in the extension-data slot, which is
// saved, undone and replayed with the state. A geometry policy reads it, and `checkAll` refuses an edit that would break it.
import assert from "node:assert/strict";
import { createWindowManager, createState, replay } from "@johnhenry/window-algebra";

const NS = "example/links";
const links = (state) => state.extensions[NS]?.value.links ?? [];

const policies = [
  // A linked window follows the edited one, 10 px to its right.
  {
    name: "links-follow",
    prefer: () => null,
    companions: (rect, ctx) => {
      const follower = links(ctx.state).find(([from]) => from === ctx.id)?.[1];
      return follower ? { [follower]: { x: rect.x + rect.width + 10, y: rect.y } } : null;
    },
  },
  // A requirement over the whole edit: if something clamped the follower, the link no longer holds, so refuse the edit.
  {
    name: "links-hold",
    kind: "requirement",
    checkAll: (ctx) => {
      const rectOf = (id) => ctx.proposal[id] ?? ctx.state.windows[id]?.placement;
      for (const [from, to] of links(ctx.state)) {
        if (!ctx.proposal[from] && !ctx.proposal[to]) continue;
        const a = rectOf(from);
        const b = rectOf(to);
        if (b.x !== a.x + a.width + 10) return { ok: false, reason: "link-broken", detail: { blockedBy: ctx.settled[to]?.changedBy } };
      }
      return true;
    },
  },
];

const wm = createWindowManager({
  history: true,
  policies,
  state: createState({ layout: { type: "floating" } }),
  extensionData: { [NS]: { version: 1, validate: (v) => (Array.isArray(v?.links) ? true : { reason: "needs-links" }) } },
});
wm.create({ id: "a", mode: "floating", placement: { x: 0, y: 0, width: 100, height: 100 } });
wm.create({ id: "b", mode: "floating", placement: { x: 110, y: 0, width: 100, height: 100 }, constraints: { maxWidth: 100 } });

// A bad value is refused by the registration's `validate`, and nothing changes.
const bad = wm.setExtensionData(NS, { links: "nope" });
assert.deepEqual([bad.ok, bad.reason, bad.detail.reason], [false, "invalid-extension-data", "needs-links"]);

// Data and placements in one transaction: one undo step takes both back.
wm.transaction((tx) => {
  tx.setExtensionData(NS, { links: [["a", "b"]] });
  tx.move("a", { x: 50 });
}, { name: "Link a and b" });
assert.deepEqual(wm.extensionData(NS), { links: [["a", "b"]] });
assert.equal(wm.getState().windows.b.placement.x, 160); // b followed a
wm.undo();
assert.equal(wm.extensionData(NS), undefined);
assert.equal(wm.getState().windows.b.placement.x, 110);
wm.redo();

// The link survives serialize/load, and an unregistered namespace is carried untouched.
wm.setExtensionData("someone/else", { note: 1 });
const copy = createWindowManager({ extensionData: { [NS]: { version: 1, validate: () => true } } });
assert.ok(copy.load(wm.serialize()));
assert.deepEqual(copy.extensionData(), { [NS]: { links: [["a", "b"]] }, "someone/else": { note: 1 } });

// checkAll: moving the follower on its own would break the link, so the whole edit is refused and nothing changes.
const broken = wm.move("b", { x: 999 });
assert.deepEqual([broken.ok, broken.reason], [false, "policy-violation"]);
assert.equal(broken.detail.reason, "link-broken");
assert.equal(wm.getState().windows.b.placement.x, 160);

assert.deepEqual(replay(wm.origin, wm.log, wm.extensions), wm.getState());
console.log("10 ok: extension data is validated, undone and replayed with the state; checkAll refuses an edit that breaks a link");
