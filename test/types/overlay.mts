import { createWindowManager, createCoordinateSpaces } from "../../src/index.mjs";
import { createOverlay, OVERLAY_KINDS, createDomRenderer, attachInput } from "../../src/browser/index.mjs";
import type { Overlay, OverlayAnnotation, OverlaySession, AnnotationHandle, OverlayHandleDrag } from "../../src/browser/index.mjs";

const root = document.createElement("div");
const wm = createWindowManager();
const overlay: Overlay = createOverlay({
  root,
  wm,
  spaces: createCoordinateSpaces(),
  render: (annotation, context) => (annotation.kind === "badge" ? context.document.createElement("span") : undefined),
});
const guide: AnnotationHandle = overlay.show({ kind: "guide", axis: "x", at: 10, label: true });
overlay.show({ kind: "distance", a: { x: 0, y: 0 }, b: ({ rect }) => ({ x: rect("a")?.x ?? 0, y: 1 }) });
overlay.show({ kind: "outline", rects: [{ window: "a" }, { x: 0, y: 0, width: 1, height: 1 }] });
overlay.show({ kind: "invalid", rect: { x: 0, y: 0, width: 1, height: 1 }, logical: true, windows: ["a"] });
overlay.show({ kind: "handle", label: "Resize", point: { x: 1, y: 2 }, onDrag: (d: OverlayHandleDrag) => void [d.phase, d.dx], onActivate: (e) => void e.type });
guide.update({ at: 20 } as Partial<OverlayAnnotation>);
const session: OverlaySession = overlay.session("drag");
session.commit();
session.cancel();
const ids: string[] = overlay.set([]);
const boxes: { id: string; rect: { x: number } | null }[] = overlay.annotations;
void [ids, boxes, OVERLAY_KINDS, overlay.closed, overlay.element];
using scoped: Overlay = createOverlay({ root });
void scoped;
const renderer = createDomRenderer({ root });
attachInput({ root, wm, dragPreview: overlay.dragPreview((ctx) => (ctx.drop ? { kind: "preview", rect: { x: 0, y: 0, width: 1, height: 1 } } : null)) });
void renderer;
const preview = overlay.gesturePreview((g) => ({ kind: "preview", rect: { x: Number(g.intent.origin?.x ?? 0), y: 0, width: 1, height: 1 } }), { kinds: ["move", "resize"] });
preview.dispose();
overlay.show({ kind: "handle", label: "Nudge", point: { x: 1, y: 1 }, step: 5, bigStep: 25, sizeSpace: "stage", onDrag: (d) => void (d.source === "keyboard" && d.event?.type) });

