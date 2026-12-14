// `ctx.proposal` and `ctx.root` in every policy hook, and the once-per-command `checkAll` requirement hook (#41).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createWindowManager, createState, createGeometryPipeline, describePolicies, update, replay } from "../src/index.mjs";

const stateWith = (...windows) =>
  windows.reduce((s, w) => update(s, { type: "window/create", mode: "floating", ...w }).state, createState({ layout: { type: "floating" } }));
const A = { id: "a", placement: { x: 100, y: 100, width: 120, height: 80 } };
const B = { id: "b", placement: { x: 300, y: 100, width: 100, height: 100 } };
const C = { id: "c", placement: { x: 500, y: 300, width: 50, height: 50 } };
const place = (state, id = "a") => state.windows[id].placement;
const run = (policies, command, state = stateWith(A, B), options) => update(state, command, createGeometryPipeline(policies, options).extensions);
const rectsOf = (proposal) => JSON.parse(JSON.stringify(proposal));

/** Records every hook call: `{ hook, id, root, proposal }`. */
const spy = () => {
  const calls = [];
  const note = (hook) => (ctx) => calls.push({ hook, id: ctx.id, root: ctx.root, proposal: rectsOf(ctx.proposal), frozen: Object.isFrozen(ctx.proposal) });
  return { calls, note };
};

describe("ctx.root and ctx.proposal in every hook", () => {
  test("prefer, applies, constrain, check and companions all get root and proposal", () => {
    const { calls, note } = spy();
    const noteRect = (hook) => (rect, ctx) => (note(hook)(ctx), undefined);
    run(
      [
        { name: "p", kind: "preference", applies: (ctx) => (note("applies")(ctx), true), prefer: noteRect("prefer"), companions: (rect, ctx) => (note("companions")(ctx), ctx.id === "a" ? { b: { x: rect.x + 200 } } : null) },
        { name: "r", kind: "requirement", constrain: noteRect("constrain"), check: (rect, ctx) => (note("check")(ctx), true) },
      ],
      { type: "window/move", id: "a", x: 110, y: 120 },
    );
    const hooks = new Set(calls.map((c) => c.hook));
    for (const hook of ["applies", "prefer", "constrain", "check", "companions"]) assert.ok(hooks.has(hook), hook);
    for (const call of calls) {
      assert.equal(call.root, "a", `${call.hook} root`);
      assert.ok(call.proposal.a, `${call.hook} proposal names the root`);
      assert.equal(call.frozen, true, `${call.hook} proposal is frozen`);
    }
  });

  test("prefer sees the root's requested rect", () => {
    const { calls, note } = spy();
    run([{ name: "p", prefer: (r, ctx) => (note("prefer")(ctx), null) }], { type: "window/move", id: "a", x: 110, y: 120 });
    assert.deepEqual(calls[0].proposal, { a: { x: 110, y: 120, width: 120, height: 80 } });
  });

  test("a companion's constrain and check see the root's final rect and its own proposed rect", () => {
    const seen = [];
    const requirement = {
      name: "r",
      kind: "requirement",
      constrain: (rect, ctx) => (ctx.id === "a" ? { x: Math.min(rect.x, 150) } : (seen.push(["constrain", ctx.id, ctx.root, rectsOf(ctx.proposal)]), null)),
      check: (rect, ctx) => (ctx.id === "b" && seen.push(["check", ctx.id, ctx.root, rectsOf(ctx.proposal)]), true),
      companions: (rect, ctx) => (ctx.id === "a" ? { b: { x: rect.x + 100 } } : null),
    };
    const out = run([requirement], { type: "window/move", id: "a", x: 400, y: 100 });
    assert.equal(out.ok, true);
    assert.equal(place(out.state).x, 150);
    const [, , root, proposal] = seen.find(([hook]) => hook === "constrain");
    assert.equal(root, "a");
    assert.deepEqual(proposal.a, { x: 150, y: 100, width: 120, height: 80 }, "the root is final (clamped)");
    assert.deepEqual(proposal.b, { x: 250, y: 100, width: 100, height: 100 }, "the companion is at its proposed rect");
  });

  test("a later companion sees the ones decided before it (ctx.proposal is the edit as it stands)", () => {
    const seen = {};
    const follow = {
      name: "f",
      prefer: () => null,
      companions: (rect, ctx) => (ctx.id === "a" ? { b: { x: 1 }, c: { x: 2 } } : null),
    };
    const req = { name: "r", kind: "requirement", check: (rect, ctx) => ((seen[ctx.id] = Object.keys(rectsOf(ctx.proposal)).sort()), true) };
    run([follow, req], { type: "window/move", id: "a", x: 10 }, stateWith(A, B, C));
    assert.deepEqual(seen.a, ["a", "b", "c"].slice(0, seen.a.length), "the root's check runs on the stored result");
    assert.deepEqual(seen.b, ["a", "b"]);
    assert.deepEqual(seen.c, ["a", "b", "c"]);
  });

  test("a policy cannot change the proposal map it is shown", () => {
    for (const mutate of [(ctx) => { ctx.proposal.a = { x: 0 }; }, (ctx) => { ctx.proposal.a.x = 9999; }, (ctx) => { delete ctx.proposal.a; }]) {
      const out = run([{ name: "p", prefer: (r, ctx) => (mutate(ctx), null) }], { type: "window/move", id: "a", x: 110 });
      assert.equal(out.ok, false);
      assert.equal(out.reason, "policy-threw");
    }
  });

  test("root is the edited window also when the hook is about a companion; id is the companion", () => {
    const rows = [];
    run(
      [{ name: "p", prefer: () => null, companions: (r, ctx) => (ctx.id === "a" ? { b: { x: 1 } } : null) }, { name: "r", kind: "requirement", check: (r, ctx) => (rows.push([ctx.id, ctx.root, ctx.companion?.of]), true) }],
      { type: "window/move", id: "a", x: 10 },
    );
    assert.ok(rows.some(([id, root, of]) => id === "b" && root === "a" && of === "a"));
  });

  test("with a chain (companionDepth 2) the third window sees both earlier ones", () => {
    let seen;
    const chain = { name: "chain", prefer: () => null, companions: (r, ctx) => ({ a: { b: { x: 1 } }, b: { c: { x: 2 } } })[ctx.id] ?? null };
    const req = { name: "r", kind: "requirement", check: (r, ctx) => (ctx.id === "c" && (seen = Object.keys(rectsOf(ctx.proposal)).sort()), true) };
    const out = run([chain, req], { type: "window/move", id: "a", x: 10 }, stateWith(A, B, C), { companionDepth: 2 });
    assert.equal(out.ok, true);
    assert.deepEqual(seen, ["a", "b", "c"]);
  });

  test("the logged command and the caller's state are still untouchable", () => {
    const out = run([{ name: "p", prefer: (r, ctx) => (ctx.state.windows.a.placement.x = 1, null) }], { type: "window/move", id: "a", x: 110 });
    assert.equal(out.reason, "policy-threw");
  });
});

describe("checkAll", () => {
  const linked = (reason = "link-broken") => ({
    name: "links",
    kind: "requirement",
    // a and b must keep the same x
    checkAll: (ctx) => (ctx.proposal.a && ctx.proposal.b && ctx.proposal.a.x !== ctx.proposal.b.x ? { ok: false, reason, detail: { a: ctx.proposal.a.x, b: ctx.proposal.b.x } } : true),
  });
  const follower = { name: "follow", prefer: () => null, companions: (r, ctx) => (ctx.id === "a" ? { b: { x: r.x } } : null) };
  /** A host requirement that clamps b: the situation a link cannot survive. */
  const clampB = { name: "clamp-b", kind: "requirement", constrain: (r, ctx) => (ctx.id === "b" ? { x: Math.min(r.x, 320) } : null) };

  test("a requirement may have only checkAll; describePolicies lists the hook", () => {
    assert.doesNotThrow(() => createGeometryPipeline([linked()]));
    assert.deepEqual(describePolicies([linked()]), [{ name: "links", kind: "requirement", order: 0, hooks: ["checkAll"] }]);
    assert.throws(() => createGeometryPipeline([{ name: "x", kind: "requirement", checkAll: 5 }]), TypeError);
    assert.throws(() => createGeometryPipeline([{ name: "x", checkAll: () => true, prefer: () => null }]), TypeError, "a preference has no checkAll");
    assert.throws(() => createGeometryPipeline([{ name: "x", kind: "preference", prefer: () => null, checkAll: () => true }]), TypeError);
  });

  test("it runs once per command, after every window is final, with the full proposal", () => {
    const calls = [];
    const probe = { name: "probe", kind: "requirement", checkAll: (ctx) => (calls.push({ id: ctx.id, root: ctx.root, proposal: rectsOf(ctx.proposal), stored: ctx.stored }), true) };
    const out = run([follower, clampB, probe], { type: "window/move", id: "a", x: 200 });
    assert.equal(out.ok, true);
    assert.equal(calls.length, 1, "once per command, not per window");
    assert.equal(calls[0].root, "a");
    assert.equal(calls[0].id, "a");
    assert.equal(calls[0].stored, true);
    assert.deepEqual(calls[0].proposal, { a: { x: 200, y: 100, width: 120, height: 80 }, b: { x: 200, y: 100, width: 100, height: 100 } });
  });

  test("it passes when the joint placement holds", () => {
    const out = run([follower, linked()], { type: "window/move", id: "a", x: 200 });
    assert.equal(out.ok, true);
    assert.deepEqual([place(out.state).x, place(out.state, "b").x], [200, 200]);
  });

  test("a host requirement that clamps a companion breaks the link: the whole command is rejected, nothing moves", () => {
    const state = stateWith(A, B);
    const out = run([follower, clampB, linked()], { type: "window/move", id: "a", x: 500 }, state);
    assert.equal(out.ok, false);
    assert.equal(out.reason, "policy-violation");
    assert.equal(out.category, "conflict");
    assert.deepEqual(out.detail, { policy: "links", reason: "link-broken", a: 500, b: 320 });
    assert.equal(out.state, state);
  });

  test("it sees a companion moved by its own size limits (after size limits)", () => {
    const state = stateWith(A, { ...B, constraints: { maxWidth: 90 } });
    const probe = { name: "p", kind: "requirement", checkAll: (ctx) => ({ ok: ctx.proposal.b.width === 90, reason: "size", detail: { width: ctx.proposal.b.width } }) };
    const grow = { name: "grow", prefer: () => null, companions: (r, ctx) => (ctx.id === "a" ? { b: { width: 400 } } : null) };
    const out = run([grow, probe], { type: "window/move", id: "a", x: 10 }, state);
    assert.equal(out.ok, true);
    assert.equal(place(out.state, "b").width, 90);
  });

  test("the root's own size limits are applied too", () => {
    const state = stateWith({ ...A, constraints: { maxWidth: 100 } }, B);
    let width;
    const probe = { name: "p", kind: "requirement", checkAll: (ctx) => ((width = ctx.proposal.a.width), true) };
    const out = run([probe], { type: "window/resize", id: "a", width: 400 }, state);
    assert.equal(out.ok, true);
    assert.equal(width, 100);
  });

  test("a verdict can be false (no reason) and the rejection is still policy-violation", () => {
    const out = run([{ name: "no", kind: "requirement", checkAll: () => false }], { type: "window/move", id: "a", x: 10 });
    assert.deepEqual([out.ok, out.reason, out.category], [false, "policy-violation", "conflict"]);
    assert.deepEqual(out.detail, { policy: "no" });
  });

  test("a checkAll that throws or answers nonsense is a policy fault, never an exception", () => {
    const thrown = run([{ name: "t", kind: "requirement", checkAll: () => { throw new Error("x"); } }], { type: "window/move", id: "a", x: 10 });
    assert.deepEqual([thrown.reason, thrown.category, thrown.detail], ["policy-threw", "failed", { policy: "t", hook: "checkAll" }]);
    const odd = run([{ name: "o", kind: "requirement", checkAll: () => "yes" }], { type: "window/move", id: "a", x: 10 });
    assert.equal(odd.reason, "policy-violation");
  });

  test("applies() can switch it off, and bypass cannot", () => {
    const off = { ...linked(), applies: () => false };
    assert.equal(run([follower, clampB, off], { type: "window/move", id: "a", x: 500 }).ok, true);
    const out = run([follower, clampB, linked()], { type: "window/move", id: "a", x: 500, bypass: ["links"] });
    assert.equal(out.ok, false, "requirements cannot be bypassed");
    assert.deepEqual(out.policies.refusedBypass, ["links"]);
  });

  test("it runs for resize and detach too, and for a cancel/restore (kind \"other\"), whose rects are checked too", () => {
    const calls = [];
    const probe = { name: "p", kind: "requirement", checkAll: (ctx) => (calls.push(ctx.kind), true) };
    run([probe], { type: "window/resize", id: "a", width: 150 });
    const tiled = update(createState(), { type: "window/create", id: "t" }).state;
    run([probe], { type: "window/detach", id: "t" }, tiled);
    assert.deepEqual(calls, ["resize", "detach"]);
    run([probe], { type: "window/resize", id: "a", width: 150, gestureStart: { a: { width: 150 } }, intent: { kind: "resize", phase: "cancel", source: "programmatic" } });
    assert.deepEqual(calls, ["resize", "detach", "other"]);
  });

  test("in the manager: the rejection leaves state, history and log alone, and a replay agrees", () => {
    const wm = createWindowManager({ history: true, state: stateWith(A, B), policies: [follower, clampB, linked()] });
    assert.equal(wm.move("a", { x: 250 }).ok, true);
    const before = wm.state;
    const out = wm.move("a", { x: 500 });
    assert.equal(out.ok, false);
    assert.equal(out.reason, "policy-violation");
    assert.equal(wm.state, before);
    assert.equal(wm.log.length, 1);
    assert.deepEqual(replay(wm.origin, wm.log, wm.extensions), wm.state);
  });

  test("a transaction with a rejected joint check fails as a whole", () => {
    const wm = createWindowManager({ history: true, state: stateWith(A, B), policies: [follower, clampB, linked()] });
    const out = wm.transaction((tx) => {
      tx.setExtensionData("x", 1);
      tx.move("a", { x: 500 });
    });
    assert.equal(out.ok, false);
    assert.equal(out.reason, "policy-violation");
    assert.equal(wm.extensionData("x"), undefined);
  });

  test("a data edit and a joint placement are one undo step (the use the extension slot is for)", () => {
    const wm = createWindowManager({ history: true, state: stateWith(A, B), policies: [follower, linked()] });
    const out = wm.transaction((tx) => {
      tx.setExtensionData("@johnhenry/constrain/window-algebra", { links: [["a", "b"]] });
      tx.move("a", { x: 250 });
    });
    assert.equal(out.ok, true);
    assert.deepEqual([place(wm.state).x, place(wm.state, "b").x], [250, 250]);
    wm.undo();
    assert.equal(wm.extensionData("@johnhenry/constrain/window-algebra"), undefined);
    assert.deepEqual([place(wm.state).x, place(wm.state, "b").x], [100, 300]);
  });

  test("a checkAll policy reads ctx.state.extensions (read-only) to decide which links apply", () => {
    const NS = "links-ns";
    const reads = {
      name: "reads",
      kind: "requirement",
      checkAll: (ctx) => {
        const links = ctx.state.extensions[NS]?.value.pairs ?? [];
        return links.every(([x, y]) => !(x in ctx.proposal && y in ctx.proposal) || ctx.proposal[x].x === ctx.proposal[y].x);
      },
    };
    const wm = createWindowManager({ state: stateWith(A, B), policies: [follower, clampB, reads] });
    assert.equal(wm.move("a", { x: 500 }).ok, true, "no links stored: nothing to hold");
    wm.setExtensionData(NS, { pairs: [["a", "b"]] });
    assert.equal(wm.move("a", { x: 505 }).ok, false);
    const mutate = createWindowManager({ state: stateWith(A), policies: [{ name: "m", prefer: (r, ctx) => (ctx.state.extensions.x = 1, null) }] });
    assert.equal(mutate.move("a", { x: 5 }).reason, "policy-threw", "the slot is a read-only view in policies");
  });
});

describe("no behaviour change without the new hooks", () => {
  test("existing policies get the same results, with proposal and root as extra context only", () => {
    const grid = { name: "grid", prefer: (rect) => Object.fromEntries(Object.entries(rect).map(([k, v]) => [k, Math.round(v / 20) * 20])) };
    const out = run([grid], { type: "window/move", id: "a", x: 143, y: 57 });
    assert.deepEqual([place(out.state).x, place(out.state).y], [140, 60]);
    assert.equal(out.outcome, "adjusted");
  });
});
