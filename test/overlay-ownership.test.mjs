// Review leftovers of the overlay (#20): an annotation belongs to whoever drew it, and an overlay does not outlive its manager.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createWindowManager, createState } from "../src/index.mjs";
import { createOverlay, immediateScheduler } from "../src/browser/index.mjs";
import { createFakeDocument } from "./helpers/fake-dom.mjs";

const setup = () => {
  const doc = createFakeDocument();
  doc.defaultView.ResizeObserver = class { observe() {} disconnect() {} };
  const root = doc.createElement("div");
  root.offsetWidth = 800;
  root.offsetHeight = 600;
  root.rect = { left: 0, top: 0, width: 800, height: 600 };
  doc.body.append(root);
  const wm = createWindowManager({ state: createState({ layout: { type: "floating" } }) });
  return { doc, root, wm, overlay: createOverlay({ root, wm, document: doc, schedule: immediateScheduler }) };
};
const guide = (id, at = 10) => ({ id, kind: "guide", axis: "x", at });

describe("annotation ownership", () => {
  test("overlay.set and overlay.show cannot take an annotation an active session owns, and the session keeps it", () => {
    const { overlay } = setup();
    const session = overlay.session("drag");
    session.show(guide("g1", 5));
    assert.throws(() => overlay.set([guide("g1", 99)]), /belongs to drag/);
    assert.throws(() => overlay.show(guide("g1", 99)), TypeError);
    assert.deepEqual(overlay.annotations.map((a) => [a.id, a.session]), [["g1", "drag"]]);
    session.cancel();
    assert.equal(overlay.annotations.length, 0, "the session's annotation was still its own to clear");
    assert.doesNotThrow(() => overlay.set([guide("g1")]), "free again once the session ended");
  });

  test("the other way round: a session cannot take an overlay's annotation or another session's", () => {
    const { overlay } = setup();
    overlay.show(guide("mine"));
    const one = overlay.session("one");
    const two = overlay.session("two");
    one.show(guide("s"));
    assert.throws(() => one.show(guide("mine")), /belongs to the overlay/);
    assert.throws(() => two.set([guide("s")]), /belongs to one/);
    assert.equal(overlay.annotations.length, 2);
    // the owner may update its own; overlay.update is the overlay's and cannot touch a session's
    assert.doesNotThrow(() => one.show(guide("s", 50)));
    assert.throws(() => overlay.update("s", { at: 60 }), /belongs to one/);
    one.update("s", { at: 60 });
    assert.equal(overlay.annotations.find((a) => a.id === "s").session, "one");
    // a session's set replaces only its own
    one.set([]);
    assert.deepEqual(overlay.annotations.map((a) => a.id), ["mine"]);
  });
});

describe("overlay and manager lifetimes", () => {
  test("disposing the manager disposes the overlay; using it afterwards throws clearly", () => {
    const { wm, overlay } = setup();
    wm.dispose();
    assert.equal(overlay.closed, true);
    assert.throws(() => overlay.show(guide("g")), /The overlay is disposed/);
    assert.throws(() => overlay.session("x").show(guide("g")), /disposed/);
  });

  test("an overlay created over an already disposed manager is disposed at once", () => {
    const doc = createFakeDocument();
    doc.defaultView.ResizeObserver = class { observe() {} disconnect() {} };
    const root = doc.createElement("div");
    root.rect = { left: 0, top: 0, width: 10, height: 10 };
    doc.body.append(root);
    const wm = createWindowManager({ state: createState() });
    wm.dispose();
    const overlay = createOverlay({ root, wm, document: doc, schedule: immediateScheduler });
    assert.equal(overlay.closed, true);
    assert.throws(() => overlay.show(guide("g")), /disposed/);
    assert.doesNotThrow(() => overlay.dispose());
  });
});
