/**
 * LIMB-001 native transform diagnostic on the fake host's "sunbird" mode
 * (mounts applied later, ids never learned, unknown props throw).
 * Fake host only; the visual answers need the owner's device run.
 */
import { describe, expect, it } from "vitest";
import { createPreviewProvider } from "../../src/client/dev-mocks/previewProvider";
import { startPlugin } from "../../src/phoenix/plugin";
import { countNodes, formatTransformDiag, startTransformDiagnostic, TDIAG, transformDiagTree } from "../../src/phoenix/transformDiagnostic";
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
    expect(report!.mountMs).toBeGreaterThanOrEqual(0);
    expect(fake.updates).toHaveLength(0);
    expect(fake.nodes.size).toBe(0);
    expect(formatTransformDiag(report!)).toMatch(/^root=1 mount=ok nodes=30 mountMs=\d+ removed=yes errors=0$/);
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
