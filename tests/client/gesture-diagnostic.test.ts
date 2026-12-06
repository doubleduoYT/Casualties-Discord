/**
 * Gesture delivery diagnostic on the fake host's "sunbird" mode. The fake
 * delivers mounted-node events with accessibilityId null (not mirrored), the
 * way the pinned source suggests; real delivery is unknown: NOT a device test.
 */
import { describe, expect, it } from "vitest";
import { createPreviewProvider } from "../../src/client/dev-mocks/previewProvider";
import { formatGestureDiag, GDIAG, gestureDiagTree, startGestureDiagnostic } from "../../src/phoenix/gestureDiagnostic";
import { startPlugin } from "../../src/phoenix/plugin";
import { VERIFIED_PROP_NAMES } from "../../src/phoenix/renderer";
import { createFakePhoenix } from "./fakes/fakePhoenix";

async function drive(fake: ReturnType<typeof createFakePhoenix>, done: () => boolean, max = 400) {
  for (let i = 0; i < max && !done(); i++) await fake.wake();
}

describe("gesture diagnostic (pure)", () => {
  it("is one touchable pad with verified props, listening to press/longPress/pan/drag", () => {
    const t = gestureDiagTree("cdx.t.", () => undefined);
    for (const k of Object.keys(t.props!)) expect(VERIFIED_PROP_NAMES.has(k), k).toBe(true);
    expect(t.props!.on).toEqual(["press", "longPress", "pan", "drag"]);
    expect(t.props).not.toHaveProperty("pointerEvents"); // must receive touches
    expect(t.children ?? []).toHaveLength(0);
    expect(GDIAG.x + GDIAG.w).toBeLessThanOrEqual(280);
  });
});

describe("gesture diagnostic (fake host, sunbird mode)", () => {
  it("separates idle baseline from active counts, counts onPress, keeps only payload key names, never intercepts", async () => {
    const fake = createFakePhoenix({ mirror: "sunbird" });
    let active = false;
    const run = startGestureDiagnostic(fake.px, { idPrefix: "cdx.t.", idleMs: 500, activeMs: 500, isStopped: () => false, onActive: () => (active = true) });
    let report: Awaited<typeof run.done> | null = null;
    void run.done.then((r) => (report = r));
    await fake.wake();
    const pad = fake.mountedNodes().find((n) => n.props.accessibilityId === "cdx.t.gdiag.pad")!;
    expect(pad.parent).toBe(1);
    fake.emitView("pan", 999, { secret: "x" }, null); // Discord's own view, idle phase
    await drive(fake, () => active);
    fake.pressMounted(pad.id);
    fake.emitView("pan", pad.id, { x: 10, y: 20, dx: 1, dy: 2 });
    fake.emitView("pan", pad.id, { other: 1 });
    fake.emitView("drag", pad.id, { state: "end", vx: 3 });
    fake.emitView("press", 5, {}, "cdx.t.gdiag.pad"); // if the host did attribute it
    await drive(fake, () => report !== null);
    expect(report).toMatchObject({
      root: 1, mounted: true, onPress: 1, subscribed: 4, removed: true, errors: [],
      own: { press: 1, longPress: 0, pan: 0, drag: 0 },
      nullIdle: { press: 0, longPress: 0, pan: 1, drag: 0 },
      nullActive: { press: 0, longPress: 0, pan: 2, drag: 1 },
      panKeys: ["dx", "dy", "x", "y"],
      dragKeys: ["state", "vx"],
    });
    expect(JSON.stringify(report)).not.toContain("secret");
    expect(fake.nodes.size).toBe(0);
    expect(fake.hasEventHandlers("pan")).toBe(false);
    expect(formatGestureDiag(report!)).toBe("root=1 mount=ok onPress=1 own=1/0/0/0 nullIdle=0/0/1/0 nullActive=0/0/2/1 panKeys=dx,dy,x,y dragKeys=state,vx subs=4 removed=yes errors=0");
  });

  it("captures payload key names from attributed (own) gestures, preferring them over unattributed ones", async () => {
    const fake = createFakePhoenix({ mirror: "sunbird" });
    let active = false;
    const run = startGestureDiagnostic(fake.px, { idPrefix: "cdx.t.", idleMs: 250, activeMs: 500, isStopped: () => false, onActive: () => (active = true) });
    let report: Awaited<typeof run.done> | null = null;
    void run.done.then((r) => (report = r));
    await drive(fake, () => active);
    fake.emitView("pan", 3, { a: 1 }, null); // unattributed first
    fake.emitView("pan", 4, { x: 1, y: 2, state: "move" }, "cdx.t.gdiag.pad"); // best case: attributed
    fake.emitView("pan", 4, { later: 1 }, "cdx.t.gdiag.pad");
    fake.emitView("drag", 4, { vx: 1 }, "cdx.t.gdiag.pad");
    fake.emitView("drag", 9, { b: 2 }, null);
    fake.emitView("pan", 8, { foreign: 1 }, "discord.other"); // another view's id: ignored entirely
    await drive(fake, () => report !== null);
    expect(report).toMatchObject({ own: { pan: 2, drag: 1 }, nullActive: { pan: 1, drag: 1 }, panKeys: ["state", "x", "y"], dragKeys: ["vx"] });
  });

  it("does not mount without a root", async () => {
    const fake = createFakePhoenix({ mirror: "sunbird", rootReady: false });
    const r = await startGestureDiagnostic(fake.px, { idPrefix: "p.", isStopped: () => false }).done;
    expect(r).toMatchObject({ root: null, mounted: false, subscribed: 0 });
    expect(fake.nodes.size).toBe(0);
  });

  it("cancel() removes the pad and every subscription synchronously; late events and presses are ignored", async () => {
    const fake = createFakePhoenix({ mirror: "sunbird" });
    const run = startGestureDiagnostic(fake.px, { idPrefix: "p.", isStopped: () => false });
    await fake.wake();
    const pad = fake.mountedNodes()[0];
    run.cancel();
    expect(fake.nodes.size).toBe(0);
    expect(fake.hasEventHandlers("drag")).toBe(false);
    fake.pressHandlers.at(-1)!(); // a late native press after removal
    run.cancel();
    let report: Awaited<typeof run.done> | null = null;
    void run.done.then((r) => (report = r));
    await drive(fake, () => report !== null);
    expect(report!.onPress).toBe(0);
    expect(pad).toBeDefined();
  });

  it("runs from its settings button with two toasts, is exclusive with other diagnostics, and unload cleans up", async () => {
    const fake = createFakePhoenix({ mirror: "sunbird" });
    const h = startPlugin(fake.px, createPreviewProvider());
    await h.debug.ready;
    fake.settingsButton("gestureDiagnostic");
    expect(fake.toasts.at(-1)).toMatch(/Do NOT touch/);
    fake.settingsButton("rendererDiagnostic");
    expect(fake.toasts.at(-1)).toMatch(/already running/);
    await fake.wake();
    expect(fake.mountedNodes().some((n) => String(n.props.accessibilityId).endsWith("gdiag.pad"))).toBe(true);
    h.stop();
    expect(fake.nodes.size).toBe(0);
  });

  it("completes from the plugin and logs one line", async () => {
    const fake = createFakePhoenix({ mirror: "sunbird" });
    const h = startPlugin(fake.px, createPreviewProvider());
    await h.debug.ready;
    fake.settingsButton("gestureDiagnostic");
    await drive(fake, () => h.debug.lastGestureDiag !== null, 2000);
    expect(fake.toasts.some((t) => /Now tap/.test(t))).toBe(true);
    expect(h.debug.lastGestureDiag).toMatchObject({ mounted: true, removed: true });
    expect(fake.logs.filter((l) => l.startsWith("[device-validation] gesture-diag"))).toHaveLength(1);
    expect(fake.toasts.at(-1)).toMatch(/^Touch test finished: root=1 mount=ok /);
    expect(fake.mountedNodes().some((n) => String(n.props.accessibilityId).includes("gdiag"))).toBe(false);
    h.stop();
  });
});
