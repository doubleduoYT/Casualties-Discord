/**
 * LIMB-RENDER-002 articulated pose diagnostic on the fake host's "sunbird"
 * mode (mounts applied later, ids never learned, unknown props throw).
 * Fake host only: NOT a device test. Geometry checks use the centre-pivot
 * hypothesis that #27 row R still has to confirm.
 */
import { describe, expect, it } from "vitest";
import { createPreviewProvider } from "../../src/client/dev-mocks/previewProvider";
import { ADIAG, ADIAG_STEPS, articulatedDiagTree, countNodes, formatArticulatedDiag, startArticulatedDiagnostic } from "../../src/phoenix/articulatedDiagnostic";
import { startPlugin } from "../../src/phoenix/plugin";
import { VERIFIED_PROP_NAMES } from "../../src/phoenix/renderer";
import type { MountNode } from "../../src/phoenix/sunbird-api";
import { createFakePhoenix } from "./fakes/fakePhoenix";

async function drive(fake: ReturnType<typeof createFakePhoenix>, done: () => boolean, max = 400) {
  for (let i = 0; i < max && !done(); i++) await fake.wake();
}

type M = [number, number, number, number, number, number];
const mul = (p: M, q: M): M => [p[0] * q[0] + p[2] * q[1], p[1] * q[0] + p[3] * q[1], p[0] * q[2] + p[2] * q[3], p[1] * q[2] + p[3] * q[3], p[0] * q[4] + p[2] * q[5] + p[4], p[1] * q[4] + p[3] * q[5] + p[5]];
function local(n: MountNode): M {
  const p = n.props as Record<string, number>;
  const t = ((p.rotation ?? 0) * Math.PI) / 180;
  let m: M = [1, 0, 0, 1, p.translateX + p.width / 2, p.translateY + p.height / 2];
  m = mul(m, [Math.cos(t), Math.sin(t), -Math.sin(t), Math.cos(t), 0, 0]);
  return mul(m, [1, 0, 0, 1, -p.width / 2, -p.height / 2]);
}
function walk(n: MountNode, parent: M, f: (n: MountNode, m: M) => void) {
  const m = mul(parent, local(n));
  f(n, m);
  for (const c of n.children ?? []) walk(c, m, f);
}

describe("articulated pose diagnostic tree (pure)", () => {
  it("covers stand/rest/sleep in both facings, one picture per step", () => {
    expect(ADIAG_STEPS.map((s) => `${s.pose}/${s.facing}`)).toEqual(["stand/right", "rest/right", "sleep/right", "stand/left", "rest/left", "sleep/left"]);
  });

  it("is ~37 plain views per step with verified prop names only, no images or text", () => {
    for (let step = 0; step < ADIAG_STEPS.length; step++) {
      const tree = articulatedDiagTree(step, "cdx.t.");
      const nodes: MountNode[] = [];
      walk(tree, [1, 0, 0, 1, 0, 0], (n) => nodes.push(n));
      expect(countNodes(tree)).toBeLessThanOrEqual(40);
      for (const n of nodes) {
        expect(n.kind).toBe("view");
        for (const k of Object.keys(n.props ?? {})) expect(VERIFIED_PROP_NAMES.has(k), k).toBe(true);
        expect(n.props).not.toHaveProperty("uri");
        expect(n.props).not.toHaveProperty("scaleX");
        expect(n.onPress).toBeUndefined();
      }
      expect(tree.props).toMatchObject({ pointerEvents: "none" });
    }
  });

  it("under the centre-pivot hypothesis, every body view stays inside the panel and the pose sits on the floor line", () => {
    for (let step = 0; step < ADIAG_STEPS.length; step++) {
      const tree = articulatedDiagTree(step, "cdx.t.");
      let bottom = -Infinity;
      for (const kid of tree.children!) {
        walk(kid, [1, 0, 0, 1, 0, 0], (n, m) => {
          const p = n.props as Record<string, number>;
          for (const [x, y] of [[0, 0], [p.width, 0], [0, p.height], [p.width, p.height]]) {
            const X = m[0] * x + m[2] * y + m[4];
            const Y = m[1] * x + m[3] * y + m[5];
            expect(X, `step ${step}`).toBeGreaterThanOrEqual(-0.05);
            expect(X).toBeLessThanOrEqual(ADIAG.w + 0.05);
            expect(Y).toBeGreaterThanOrEqual(-0.05);
            expect(Y).toBeLessThanOrEqual(ADIAG.h + 0.05);
            if (kid === tree.children!.at(-1)) bottom = Math.max(bottom, Y);
          }
        });
      }
      expect(bottom).toBeCloseTo(ADIAG.floorY, 1);
    }
    expect(ADIAG.x + ADIAG.w).toBeLessThanOrEqual(280);
  });

  it("puts the facing marker on the facing side and highlights only the current step", () => {
    for (let step = 0; step < ADIAG_STEPS.length; step++) {
      const kids = articulatedDiagTree(step, "p.").children!;
      const marker = kids[1 + ADIAG_STEPS.length].props as Record<string, number>;
      expect(marker.translateX > ADIAG.w / 2).toBe(ADIAG_STEPS[step].facing === "right");
      const steps = kids.slice(1, 1 + ADIAG_STEPS.length).map((k) => k.props!.background);
      expect(steps.filter((c) => c === ADIAG.colors.current)).toHaveLength(1);
      expect(steps[step]).toBe(ADIAG.colors.current);
    }
  });
});

describe("articulated pose diagnostic (fake host, sunbird mode)", () => {
  it("shows each step with one remove + one mount, never updates, and removes everything at the end", async () => {
    const fake = createFakePhoenix({ mirror: "sunbird" });
    let t = 0;
    const run = startArticulatedDiagnostic(fake.px, { idPrefix: "cdx.t.", dwellMs: 500, now: () => t++, isStopped: () => false });
    let report: Awaited<typeof run.done> | null = null;
    void run.done.then((r) => (report = r));
    const seen: number[] = [];
    await drive(fake, () => {
      const panels = fake.mountedNodes().filter((n) => n.props.accessibilityId === "cdx.t.adiag.panel");
      expect(panels.length).toBeLessThanOrEqual(1); // never two pictures at once
      seen.push(fake.mountedNodes().length);
      return report !== null;
    });
    expect(report).toMatchObject({ root: 1, mounted: 6, removed: 6, ended: "completed", errors: [] });
    expect(report!.nodes).toBe(Math.max(...seen));
    expect(fake.updates).toHaveLength(0);
    expect(fake.nodes.size).toBe(0);
    expect(formatArticulatedDiag(report!)).toMatch(/^root=1 steps=6\/6 nodes=\d+ enqueueMsMax=\d+ removed=6 ended=completed errors=0$/);
  });

  it("does not mount without a root and stops if the root is replaced mid-run", async () => {
    const none = createFakePhoenix({ mirror: "sunbird", rootReady: false });
    const r0 = await startArticulatedDiagnostic(none.px, { idPrefix: "p.", isStopped: () => false }).done;
    expect(r0).toMatchObject({ root: null, mounted: 0, ended: "root-lost" });

    const fake = createFakePhoenix({ mirror: "sunbird" });
    let root: number | null = 1;
    const px = { ...fake.px, ui: { ...fake.px.ui, root: () => root } };
    const run = startArticulatedDiagnostic(px, { idPrefix: "p.", dwellMs: 1000, isStopped: () => false });
    await fake.wake();
    root = 7;
    let report: Awaited<typeof run.done> | null = null;
    void run.done.then((r) => (report = r));
    await drive(fake, () => report !== null);
    expect(report).toMatchObject({ mounted: 1, removed: 1, ended: "root-lost" });
    expect(fake.nodes.size).toBe(0);
  });

  it("stops with ended=error and mounts nothing more when a remover throws (no stacked pictures)", async () => {
    const fake = createFakePhoenix({ mirror: "sunbird" });
    let mounts = 0;
    const px = {
      ...fake.px,
      ui: {
        ...fake.px.ui,
        mount: (parent: number | "root", node: MountNode) => {
          const real = fake.px.ui.mount!(parent, node);
          mounts++;
          // The first picture's remover fails and leaves the tree alive (Codex repro).
          return mounts === 1 ? () => { throw new Error("remover failed"); } : real;
        },
      },
    };
    const run = startArticulatedDiagnostic(px, { idPrefix: "p.", dwellMs: 250, isStopped: () => false });
    let report: Awaited<typeof run.done> | null = null;
    void run.done.then((r) => (report = r));
    await drive(fake, () => report !== null);
    expect(report).toMatchObject({ mounted: 1, removed: 0, ended: "error" });
    expect(report!.errors).toEqual(["remove: Error: remover failed"]);
    expect(mounts).toBe(1);
    expect(fake.mountedNodes().filter((n) => n.props.accessibilityId === "p.adiag.panel")).toHaveLength(1); // only the stuck one
  });

  it("reports ended=error when the final remove fails", async () => {
    const fake = createFakePhoenix({ mirror: "sunbird" });
    let mounts = 0;
    const px = { ...fake.px, ui: { ...fake.px.ui, mount: (parent: number | "root", node: MountNode) => {
      const real = fake.px.ui.mount!(parent, node);
      return ++mounts === 6 ? () => { throw new Error("late"); } : real;
    } } };
    const run = startArticulatedDiagnostic(px, { idPrefix: "p.", dwellMs: 250, isStopped: () => false });
    let report: Awaited<typeof run.done> | null = null;
    void run.done.then((r) => (report = r));
    await drive(fake, () => report !== null);
    expect(report).toMatchObject({ mounted: 6, removed: 5, ended: "error" });
  });

  it("cancel() removes the current picture synchronously and is idempotent", async () => {
    const fake = createFakePhoenix({ mirror: "sunbird" });
    const run = startArticulatedDiagnostic(fake.px, { idPrefix: "p.", isStopped: () => false });
    await fake.wake();
    expect(fake.mountedNodes().length).toBeGreaterThan(25);
    run.cancel();
    expect(fake.nodes.size).toBe(0);
    run.cancel();
    let report: Awaited<typeof run.done> | null = null;
    void run.done.then((r) => (report = r));
    await drive(fake, () => report !== null);
    expect(report!.ended).toBe("cancelled");
    expect(report!.mounted).toBe(1);
    expect(fake.nodes.size).toBe(0);
  });

  it("runs from its settings button, is exclusive with the renderer diagnostic, and unload removes it at once", async () => {
    const fake = createFakePhoenix({ mirror: "sunbird" });
    const h = startPlugin(fake.px, createPreviewProvider());
    await h.debug.ready;
    fake.settingsButton("articulatedDiagnostic");
    expect(fake.toasts.at(-1)).toMatch(/Pose test/);
    fake.settingsButton("rendererDiagnostic");
    expect(fake.toasts.at(-1)).toMatch(/already running/);
    await fake.wake();
    expect(fake.mountedNodes().some((n) => String(n.props.accessibilityId).endsWith("adiag.panel"))).toBe(true);
    h.stop();
    expect(fake.nodes.size).toBe(0);
  });

  it("completes from the plugin, logs one line and toasts the summary; the pet stays mounted", async () => {
    const fake = createFakePhoenix({ mirror: "sunbird" });
    const h = startPlugin(fake.px, createPreviewProvider());
    await h.debug.ready;
    fake.settingsButton("articulatedDiagnostic");
    await drive(fake, () => h.debug.lastArticulatedDiag !== null, 2000);
    expect(h.debug.lastArticulatedDiag).toMatchObject({ mounted: 6, removed: 6, ended: "completed" });
    expect(fake.logs.filter((l) => l.startsWith("[device-validation] articulated-diag"))).toHaveLength(1);
    expect(fake.toasts.at(-1)).toMatch(/^Pose test finished: root=1 steps=6\/6 /);
    expect(fake.mountedNodes().some((n) => String(n.props.accessibilityId).includes("adiag"))).toBe(false);
    expect(fake.mountedNodes().length).toBeGreaterThan(0); // static pet untouched
    h.stop();
  });
});
