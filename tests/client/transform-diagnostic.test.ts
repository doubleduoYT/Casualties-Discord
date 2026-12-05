/**
 * LIMB-001 native transform diagnostic on the fake host's "sunbird" mode
 * (mounts applied later, ids never learned, unknown props throw).
 * Fake host only; the visual answers need the owner's device run.
 */
import { describe, expect, it } from "vitest";
import { createPreviewProvider } from "../../src/client/dev-mocks/previewProvider";
import { startPlugin } from "../../src/phoenix/plugin";
import { chainChildOffset, countNodes, formatTransformDiag, startTransformDiagnostic, TDIAG, transformDiagTree } from "../../src/phoenix/transformDiagnostic";
import type { MountNode } from "../../src/phoenix/sunbird-api";
import { createFakePhoenix } from "./fakes/fakePhoenix";

async function drive(fake: ReturnType<typeof createFakePhoenix>, done: () => boolean, max = 200) {
  for (let i = 0; i < max && !done(); i++) await fake.wake();
}

function all(n: MountNode, out: MountNode[] = []): MountNode[] {
  out.push(n);
  for (const c of n.children ?? []) all(c, out);
  return out;
}

describe("transform diagnostic tree (pure)", () => {
  const tree = transformDiagTree("cdx.t.");
  const nodes = all(tree);

  it("is about 30 plain views: no images, no text, original geometry only", () => {
    expect(countNodes(tree)).toBe(30);
    expect(nodes.every((n) => n.kind === "view")).toBe(true);
    expect(nodes.some((n) => "uri" in (n.props ?? {}))).toBe(false);
    expect(nodes.some((n) => n.onPress)).toBe(false);
    expect(tree.props).toMatchObject({ pointerEvents: "none", absolute: true, gravity: "top|start" });
  });

  it("covers rotation (30, 90 with corner markers), scaleX -1, zIndex vs tree order and a 7-segment chain", () => {
    const rot = (deg: number) => nodes.find((n) => n.props?.accessibilityId === `cdx.t.tdiag.rot${deg}`)!;
    for (const deg of TDIAG.rotations) {
      expect(rot(deg).props!.rotation).toBe(deg);
      expect(rot(deg).children).toHaveLength(1); // corner marker
    }
    expect(nodes.filter((n) => n.props?.scaleX === -1)).toHaveLength(1);
    const z = nodes.filter((n) => typeof n.props?.zIndex === "number" && n !== tree).map((n) => n.props!.zIndex);
    expect(z).toEqual([3, 1, 2]);
    expect(nodes.filter((n) => n.props?.rotation === TDIAG.chainStep)).toHaveLength(TDIAG.chainSegments);
    // Colours above i32::MAX travel as I64 like Sunbird's own cards (wire.rs).
    expect(tree.props!.background).toBeGreaterThan(2 ** 31 - 1);
  });
});

/**
 * Geometry model of the CENTRE-PIVOT hypothesis (Android View defaults; NOT
 * verified on device): child = parent · T(tx, ty) · T(w/2, h/2) · R(θ cw) · S(sx, 1) · T(−w/2, −h/2).
 */
type M = [number, number, number, number, number, number]; // a b c d e f: x' = a x + c y + e
const mul = (p: M, q: M): M => [p[0] * q[0] + p[2] * q[1], p[1] * q[0] + p[3] * q[1], p[0] * q[2] + p[2] * q[3], p[1] * q[2] + p[3] * q[3], p[0] * q[4] + p[2] * q[5] + p[4], p[1] * q[4] + p[3] * q[5] + p[5]];
const apply = (m: M, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
function local(n: MountNode): M {
  const p = n.props as Record<string, number>;
  const w = p.width, h = p.height;
  const t = ((p.rotation ?? 0) * Math.PI) / 180;
  const sx = p.scaleX ?? 1;
  let m: M = [1, 0, 0, 1, p.translateX + w / 2, p.translateY + h / 2];
  m = mul(m, [Math.cos(t), Math.sin(t), -Math.sin(t), Math.cos(t), 0, 0]);
  m = mul(m, [sx, 0, 0, 1, 0, 0]);
  return mul(m, [1, 0, 0, 1, -w / 2, -h / 2]);
}
function walk(n: MountNode, parent: M, f: (n: MountNode, m: M) => void) {
  const m = mul(parent, local(n));
  f(n, m);
  for (const c of n.children ?? []) walk(c, m, f);
}

describe("transform diagnostic geometry under the centre-pivot hypothesis (pure model)", () => {
  const tree = transformDiagTree("cdx.t.");
  const I: M = [1, 0, 0, 1, 0, 0];

  it("fits a 280-point strip and keeps every row inside the panel", () => {
    expect(TDIAG.x + TDIAG.w).toBeLessThanOrEqual(280);
    const pw = tree.props!.width as number, ph = tree.props!.height as number;
    for (const kid of tree.children!) {
      walk(kid, I, (n, m) => {
        const p = n.props as Record<string, number>;
        for (const [x, y] of [[0, 0], [p.width, 0], [0, p.height], [p.width, p.height]]) {
          const [X, Y] = apply(m, x, y);
          expect(X).toBeGreaterThanOrEqual(-0.01);
          expect(X).toBeLessThanOrEqual(pw + 0.01);
          expect(Y).toBeGreaterThanOrEqual(-0.01);
          expect(Y).toBeLessThanOrEqual(ph + 0.01);
        }
      });
    }
  });

  it("compensates chain offsets so every joint meets (≤0.5 pt) if the pivot is the centre", () => {
    const chainRoot = tree.children!.at(-1)!;
    const segs: M[] = [];
    walk(chainRoot, I, (_n, m) => segs.push(m));
    expect(segs).toHaveLength(TDIAG.chainSegments);
    const w = TDIAG.chainW, h = TDIAG.chainH;
    for (let k = 1; k < segs.length; k++) {
      const [px, py] = apply(segs[k - 1], w / 2, h);
      const [cx, cy] = apply(segs[k], w / 2, 0);
      expect(Math.hypot(px - cx, py - cy)).toBeLessThanOrEqual(0.5);
    }
    // Without compensation (top at parent bottom) the same model shows a visible gap:
    // a gapped chain on device is therefore ambiguous on its own; the R row decides the pivot.
    const t = (TDIAG.chainStep * Math.PI) / 180;
    expect((h / 2) * Math.sin(t)).toBeGreaterThan(2);
    expect(chainChildOffset()).toEqual([-2, 15.5]);
  });
});

describe("transform diagnostic (fake host, sunbird mode)", () => {
  it("mounts once under the numeric root, never updates, and removes everything after the run", async () => {
    const fake = createFakePhoenix({ mirror: "sunbird" });
    let t = 1000;
    const run = startTransformDiagnostic(fake.px, { idPrefix: "cdx.t.", durationMs: 1000, now: () => t++, isStopped: () => false });
    let report: Awaited<typeof run.done> | null = null;
    void run.done.then((r) => (report = r));
    await fake.wake();
    const mounted = fake.mountedNodes();
    expect(mounted).toHaveLength(30);
    const panel = mounted.find((n) => n.props.accessibilityId === "cdx.t.tdiag.panel")!;
    expect(panel.parent).toBe(1);
    await drive(fake, () => report !== null);
    expect(report).toMatchObject({ root: 1, mounted: true, nodes: 30, removed: true, errors: [] });
    expect(report!.enqueueMs).toBeGreaterThanOrEqual(0);
    expect(fake.updates).toHaveLength(0);
    expect(fake.nodes.size).toBe(0);
    expect(formatTransformDiag(report!)).toMatch(/^root=1 mount=ok nodes=30 enqueueMs=\d+ removed=yes errors=0$/);
  });

  it("does not mount without a root", async () => {
    const fake = createFakePhoenix({ mirror: "sunbird", rootReady: false });
    const r = await startTransformDiagnostic(fake.px, { idPrefix: "cdx.t.", isStopped: () => false }).done;
    expect(r).toMatchObject({ root: null, mounted: false, nodes: 0 });
    await fake.wake();
    expect(fake.nodes.size).toBe(0);
  });

  it("cancel() removes the tree synchronously and is idempotent", async () => {
    const fake = createFakePhoenix({ mirror: "sunbird" });
    const run = startTransformDiagnostic(fake.px, { idPrefix: "cdx.t.", isStopped: () => false });
    await fake.wake();
    expect(fake.mountedNodes().length).toBe(30);
    run.cancel();
    expect(fake.nodes.size).toBe(0);
    run.cancel();
    expect(fake.nodes.size).toBe(0);
  });

  it("runs from its settings button, is exclusive with the renderer diagnostic, logs one line, and unload removes it at once", async () => {
    const fake = createFakePhoenix({ mirror: "sunbird" });
    const h = startPlugin(fake.px, createPreviewProvider());
    await h.debug.ready;
    fake.settingsButton("transformDiagnostic");
    expect(fake.toasts.at(-1)).toMatch(/Transform test/);
    fake.settingsButton("rendererDiagnostic");
    expect(fake.toasts.at(-1)).toMatch(/already running/);
    await fake.wake();
    expect(fake.mountedNodes().some((n) => String(n.props.accessibilityId).endsWith("tdiag.panel"))).toBe(true);
    // Unload while it runs; pending promises may never resume (Sunbird drops them).
    h.stop();
    expect(fake.nodes.size).toBe(0);
  });

  it("completes from the plugin and reports", async () => {
    const fake = createFakePhoenix({ mirror: "sunbird" });
    const h = startPlugin(fake.px, createPreviewProvider());
    await h.debug.ready;
    fake.settingsButton("transformDiagnostic");
    await drive(fake, () => h.debug.lastTransformDiag !== null, 400);
    expect(h.debug.lastTransformDiag).toMatchObject({ mounted: true, nodes: 30, removed: true });
    expect(fake.logs.filter((l) => l.startsWith("[device-validation] transform-diag"))).toHaveLength(1);
    expect(fake.toasts.at(-1)).toMatch(/^Transform test finished: root=1 /);
    h.stop();
  });
});
