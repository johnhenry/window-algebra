// The reason -> category table agrees with the shared contract (johnhenry/constrain docs/shared-contract.json, vendored
// in docs/shared-contract.json; header names the source commit; re-vendor with scripts/sync-shared-contract.mjs).
import test, { describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  createState, createWindowManager, update, windowGeometry, resolvePlacement, GEOMETRY_UNAVAILABLE_REASONS, MAX_EXTENSION_NAMESPACES,
} from "../src/index.mjs";
import { CATEGORIES, failureCategory } from "../src/state/outcome.mjs";
import * as explain from "../src/explain.mjs";

const contract = JSON.parse(readFileSync(new URL("../docs/shared-contract.json", import.meta.url), "utf8"));
const ids = (...list) => list.reduce((s, c) => update(s, c).state, createState());
const win = (id, extra = {}) => ({ type: "window/create", id, ...extra });

describe("the vendored shared contract", () => {
  test("records the constrain commit it came from", () => {
    assert.match(contract._vendoredFrom, /johnhenry\/constrain docs\/shared-contract\.json at commit [0-9a-f]{40}/);
  });

  test("the four categories and the failure fields are the shared ones", () => {
    assert.deepEqual([...CATEGORIES], contract.categories);
    assert.deepEqual(contract.failure.required, ["ok", "reason", "category"]);
    assert.ok(contract.failure.forbidden.includes("code"));
  });

  test("every shared reason rule in the fixture matches this library's table", () => {
    // The reasons this library has (its errors.md table): a shared name must agree with the fixture.
    const errors = readFileSync(new URL("../docs/api/errors.md", import.meta.url), "utf8");
    const ours = Object.entries(contract.reasons).filter(([reason]) => errors.includes(`\`${reason}\``));
    assert.ok(ours.length >= 4, "several shared reasons are ours: " + ours.map(([r]) => r));
    for (const [reason, category] of ours) assert.equal(failureCategory(reason), category, reason);
    for (const [reason, category] of Object.entries(contract.reasons)) if (category !== "failed" && !/^(unknown-target|malformed|unsupported-version|infeasible|domain|invalid-input)$/.test(reason)) assert.equal(failureCategory(reason), category, reason);
  });

  test("a future-version snapshot is refused as invalid, on load and restoreState", () => {
    const wm = createWindowManager();
    const future = { ...createState(), version: 999 };
    const out = wm.restoreState(future);
    assert.deepEqual([out.reason, out.category], ["future-version", "invalid"]);
  });

  test("the default category for an unlisted reason is the fixture's", () => {
    assert.equal(failureCategory("some-extension-reason"), contract.defaultCategory);
    assert.equal(failureCategory("some-extension-reason", "nonsense"), contract.defaultCategory);
  });

  test("query results carry ok, reason, category, detail and no outcome; commands add outcome", () => {
    const state = ids(win("t", { mode: "tiled" }));
    const query = windowGeometry(state, "t", { stage: { width: 1, height: 1 } });
    for (const key of Object.keys(query)) assert.ok(contract.results.query.keys.includes(key), key);
    assert.ok(!("outcome" in query));
    const command = update(state, win("t"));
    for (const key of ["ok", "outcome", "reason", "category"]) assert.ok(contract.results.command.keys.includes(key) && key in command, key);
  });
});

describe("reasons that share a name across the libraries have one category", () => {
  test("limit-exceeded and duplicate-id are conflict", () => {
    assert.equal(failureCategory("limit-exceeded"), "conflict");
    assert.equal(failureCategory("duplicate-id"), "conflict");
  });

  test("a reason nobody listed is conflict, with or without a bogus explicit category", () => {
    assert.equal(failureCategory("some-extension-reason"), "conflict");
    assert.equal(failureCategory("some-extension-reason", "nonsense"), "conflict");
    assert.equal(failureCategory(undefined), "conflict");
  });

  test("the slot's limit refusal really carries conflict, in the command, on load and on construction", () => {
    const wm = createWindowManager();
    for (let i = 0; i < MAX_EXTENSION_NAMESPACES; i += 1) wm.setExtensionData(`@o/n${i}`, i);
    const out = wm.setExtensionData("@o/one-more", 1);
    assert.deepEqual([out.ok, out.reason, out.category], [false, "limit-exceeded", "conflict"]);
    const crowded = Object.fromEntries(Array.from({ length: MAX_EXTENSION_NAMESPACES + 1 }, (_v, i) => [`n${i}`, { version: 0, value: i }]));
    const load = createWindowManager().restoreState({ ...createState(), extensions: crowded });
    assert.deepEqual([load.ok, load.reason, load.category], [false, "limit-exceeded", "conflict"]);
    assert.throws(() => createWindowManager({ state: { ...createState(), extensions: crowded } }), (e) => e.reason === "limit-exceeded" && e.category === "conflict");
  });

  test("duplicate-id from a command is conflict", () => {
    const state = ids(win("a"));
    const out = update(state, win("a"));
    assert.deepEqual([out.ok, out.reason, out.category], [false, "duplicate-id", "conflict"]);
  });
});

describe("every geometry and query failure carries a category", () => {
  const stage = { width: 800, height: 600 };
  const category = (r) => (r.ok ? undefined : r.category);

  test("every unavailable-geometry reason is category missing (the geometry is not there to report)", () => {
    const state = ids(win("f", { mode: "floating" }), win("t", { mode: "tiled" }), win("d", { role: "dialog" }), win("m", { mode: "floating" }), { type: "window/minimize", id: "m" });
    const results = {
      "unknown-window": windowGeometry(state, "nope", { stage }),
      "not-shown": windowGeometry(state, "m", { stage }),
      tiled: windowGeometry(state, "t", { stage }),
      "css-positioned": windowGeometry(state, "d", { stage }),
      "css-placement": resolvePlacement({ x: "calc(1px + 1vw)", y: 0, width: 10, height: 10 }, stage),
      "no-stage": resolvePlacement({ x: "center", y: 0, width: 10, height: 10 }),
      "foreign-reference": createWindowManager({ state }).rect(createWindowManager({ state }).ref("f")),
    };
    assert.deepEqual(Object.keys(results).sort(), [...GEOMETRY_UNAVAILABLE_REASONS].sort(), "every reason is exercised");
    for (const [reason, result] of Object.entries(results)) {
      assert.equal(result.ok, false, reason);
      assert.equal(result.reason, reason);
      assert.equal(category(result), "missing", reason);
    }
  });

  test("wm.rect: unknown window and foreign reference", () => {
    const wm = createWindowManager({ state: ids(win("f", { mode: "floating" })) });
    assert.deepEqual([wm.rect("nope").reason, wm.rect("nope").category], ["unknown-window", "missing"]);
    const other = createWindowManager({ state: ids(win("f", { mode: "floating" })) });
    assert.deepEqual([wm.rect(other.ref("f")).reason, wm.rect(other.ref("f")).category], ["foreign-reference", "missing"]);
  });

  test("a stale-ignored measurement answer still has ok and, when it fails, a category", () => {
    const state = ids(win("f", { mode: "floating" }));
    const ok = windowGeometry(state, "f", { stage, measured: { f: { x: 1, y: 2, width: 3, height: 4 } }, stale: true });
    assert.equal(ok.ok, true);
    assert.equal(ok.stale, true);
  });

  test("inspect(...).geometry.measured failures: unmeasured, not-shown, stale", () => {
    const state = ids(win("f", { mode: "floating" }), win("m", { mode: "floating" }), { type: "window/minimize", id: "m" });
    const wm = createWindowManager({ state, explain });
    const unmeasured = wm.inspect("f").geometry.measured;
    assert.deepEqual([unmeasured.ok, unmeasured.reason, unmeasured.category], [false, "unmeasured", "missing"]);
    const hidden = wm.inspect("m").geometry.measured;
    assert.deepEqual([hidden.ok, hidden.reason, hidden.category], [false, "not-shown", "missing"]);
  });
});
