/**
 * CLIENT-003 (#13): behaviour under the fake host's "sunbird" mode, which
 * models the pinned source: plugin mounts are applied later, dropped without a
 * root, never enter the Mirror (find/onNode blind), and their view events
 * carry accessibilityId null. Fake host only; NOT a device test.
 */
import { describe, expect, it } from "vitest";
import { createPreviewProvider } from "../../src/client/dev-mocks/previewProvider";
import { DIAG_ICON, DIAG_MAGENTA, formatDiag, runRendererDiagnostic } from "../../src/phoenix/diagnostic";
import { startPlugin } from "../../src/phoenix/plugin";
import { createFakePhoenix } from "./fakes/fakePhoenix";

async function drive(fake: ReturnType<typeof createFakePhoenix>, done: () => boolean, max = 200) {
  for (let i = 0; i < max && !done(); i++) await fake.wake();
}

describe("renderer diagnostic (fake host, sunbird mode)", () => {
  it("mounts three visible static shapes, reports blind find/onNode, and removes everything", async () => {
    const fake = createFakePhoenix({ mirror: "sunbird" });
    let report: Awaited<ReturnType<typeof runRendererDiagnostic>> | null = null;
    const p = runRendererDiagnostic(fake.px, {
      idPrefix: "cdx.t.",
      durationMs: 2000,
      atlasUri: "data:image/png;base64,AAAA",
      atlasFrame: { width: 32, height: 32, atlasWidth: 128, atlasHeight: 64 },
      isStopped: () => false,
    }).then((r) => (report = r));
    await fake.wake(); // worker applies the queued mounts

    const mounted = fake.mountedNodes();
    const a = mounted.find((n) => n.props.accessibilityId === "cdx.t.diag.a")!;
    const b = mounted.find((n) => n.props.accessibilityId === "cdx.t.diag.b")!;
    const c = mounted.find((n) => n.props.accessibilityId === "cdx.t.diag.c")!;
    for (const n of [a, b, c]) {
      expect(n).toBeDefined();
      expect(n.props.hidden).toBeUndefined(); // visible from the first frame
      expect(n.props.absolute).toBe(true);
    }
    expect(a.props.background).toBe(DIAG_MAGENTA);
    expect(DIAG_MAGENTA).toBeGreaterThan(2 ** 31 - 1); // wire.rs -> I64, like Sunbird's cards
    expect(mounted.some((n) => n.parent === b.id && n.props.uri === DIAG_ICON)).toBe(true);
    expect(mounted.some((n) => n.parent === c.id && String(n.props.uri).startsWith("data:image/png"))).toBe(true);

    // A host layout event on our node arrives with a null aid (no Mirror entry).
    fake.emitView("layout", a.id, { width: 64, height: 64 });

    await drive(fake, () => report !== null);
    await p;
    expect(report).not.toBeNull();
    const r = report!;
    expect(r.root).toBe(1);
    expect(r.mounted).toEqual({ a: true, b: true, c: true });
    expect(r.find).toBe(0);
    expect(r.onNode).toBe(0);
    expect(r.layoutNullAidMatching).toBe(1);
    expect(r.layoutOwnAid).toBe(0);
    expect(r.errors).toEqual([]);
    expect(formatDiag(r)).toBe("root=1 mount=A:ok,B:ok,C:ok find=0 onNode=0 layoutNullAid=1 layoutOwnAid=0 errors=0");
    expect(fake.nodes.size).toBe(0);
    expect(fake.hasEventHandlers("layout")).toBe(false);
  });

  it("does not mount when there is no root (Sunbird would drop it silently)", async () => {
    const fake = createFakePhoenix({ mirror: "sunbird", rootReady: false });
    const r = await runRendererDiagnostic(fake.px, { idPrefix: "cdx.t.", isStopped: () => false });
    expect(r.root).toBeNull();
    expect(r.mounted).toEqual({ a: false, b: false, c: "skipped" });
    await fake.wake();
    expect(fake.nodes.size).toBe(0);
  });

  it("in the optimistic fake, find does see the nodes (the counter itself works)", async () => {
    const fake = createFakePhoenix();
    let report: Awaited<ReturnType<typeof runRendererDiagnostic>> | null = null;
    void runRendererDiagnostic(fake.px, { idPrefix: "cdx.t.", durationMs: 1000, isStopped: () => false }).then((r) => (report = r));
    await drive(fake, () => report !== null);
    expect(report!.find).toBe(2); // containers A and B (C skipped without an atlas)
  });

  it("stops early and cleans up when the plugin unloads", async () => {
    const fake = createFakePhoenix({ mirror: "sunbird" });
    let stopped = false;
    let report: Awaited<ReturnType<typeof runRendererDiagnostic>> | null = null;
    void runRendererDiagnostic(fake.px, { idPrefix: "cdx.t.", isStopped: () => stopped }).then((r) => (report = r));
    await fake.wake();
    expect(fake.mountedNodes().length).toBeGreaterThan(0);
    stopped = true;
    await drive(fake, () => report !== null, 5);
    expect(report).not.toBeNull();
    expect(fake.nodes.size).toBe(0);
  });

  it("runs from the settings button in the plugin and logs one device-validation line", async () => {
    const fake = createFakePhoenix({ mirror: "sunbird" });
    const h = startPlugin(fake.px, createPreviewProvider());
    await h.debug.ready;
    fake.settingsButton("rendererDiagnostic");
    expect(fake.toasts.at(-1)).toMatch(/magenta/);
    fake.settingsButton("rendererDiagnostic");
    expect(fake.toasts.at(-1)).toMatch(/already running/);
    await drive(fake, () => h.debug.lastDiag !== null);
    expect(h.debug.lastDiag!.find).toBe(0);
    expect(fake.logs.filter((l) => l.startsWith("[device-validation] renderer-diag"))).toHaveLength(1);
    expect(fake.toasts.at(-1)).toMatch(/^Diagnostic finished: root=1 /);
    h.stop();
    expect(fake.nodes.size).toBe(0);
  });
});

describe("diagnostic cleanup on unload (codex review, PR #17)", () => {
  it("stop() removes diagnostic mounts and listeners synchronously, even if pending promises never run again", async () => {
    const fake = createFakePhoenix({ mirror: "sunbird" });
    const h = startPlugin(fake.px, createPreviewProvider());
    await h.debug.ready;
    fake.settingsButton("rendererDiagnostic");
    await fake.wake(); // mounts applied; the diagnostic now awaits phoenix.sleep
    expect(fake.mountedNodes().some((n) => String(n.props.accessibilityId).includes("diag."))).toBe(true);
    // Unload, then never resolve another sleep: models Sunbird dropping pending promises.
    h.stop();
    expect(fake.nodes.size).toBe(0);
    expect(fake.hasEventHandlers("layout")).toBe(false);
  });

  it("cancel() is idempotent", async () => {
    const { startRendererDiagnostic } = await import("../../src/phoenix/diagnostic");
    const fake = createFakePhoenix({ mirror: "sunbird" });
    const run = startRendererDiagnostic(fake.px, { idPrefix: "cdx.t.", isStopped: () => false });
    await fake.wake();
    run.cancel();
    run.cancel();
    expect(fake.nodes.size).toBe(0);
  });
});

describe("pet renderer under the sunbird model (known bug #13, documents the device symptom)", () => {
  it("animated mode: mounts the pet but every sprite container stays hidden because ids are never learned", async () => {
    const fake = createFakePhoenix({ mirror: "sunbird", settings: { renderMode: "animated" } });
    const h = startPlugin(fake.px, createPreviewProvider());
    await h.debug.ready;
    for (let i = 0; i < 40; i++) await fake.wake();
    // Sprite containers carry an accessibilityLabel; the size probes are opacity-0 strips without one.
    const containers = fake.mountedNodes().filter((n) => n.kind === "view" && typeof n.props.accessibilityLabel === "string");
    expect(containers.length).toBeGreaterThan(0);
    expect(containers.every((n) => n.props.hidden === true)).toBe(true);
    expect(fake.updates).toHaveLength(0); // nothing to update: no id was ever resolved
    h.stop();
  });
});
