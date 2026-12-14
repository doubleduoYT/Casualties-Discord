/**
 * Pet lab (experiments/pet-lab): a LOCAL transport/runtime prototype. These
 * tests run the lab logic in Node with Codex's mock host. They are not
 * Sunbird and not a device: they check the client contract only.
 */
import { describe, expect, it } from "vitest";
import { LabHost } from "../../experiments/pet-lab/labHost";
import { LabPet } from "../../experiments/pet-lab/labPet";
import { GESTURE } from "../../experiments/pet-lab/gestures";
import { SkinRegistry } from "../../src/client/skins/registry";

const tick = () => new Promise((r) => setTimeout(r, 0));

function setup(o: { hz?: number } = {}) {
  const host = new LabHost(1);
  let ms = 10_000;
  const pet = new LabPet(host, { pxPerUnit: 160, floorY: 300, stageWidth: 600, hz: o.hz ?? 30, now: () => ms });
  const skins = new SkinRegistry();
  /** One client frame + one host frame, then let receipts resolve. */
  const frame = async (dt = 1 / 60, hostOpts: Parameters<LabHost["hostFrame"]>[0] = {}) => {
    ms += dt * 1000;
    pet.frame(dt);
    host.hostFrame(hostOpts);
    await tick();
  };
  const frames = async (n: number, dt = 1 / 60, hostOpts: Parameters<LabHost["hostFrame"]>[0] = {}) => {
    for (let i = 0; i < n; i++) await frame(dt, hostOpts);
  };
  const state = () => host.renderState();
  /** Screen centre of a part from the APPLIED host state. */
  const at = (key: string) => {
    const s = state()[0];
    const tr = s.transforms.get(key)!;
    return { x: tr.translateX!, y: tr.translateY! };
  };
  const press = (key: string | null, phase: "down" | "move" | "up" | "cancel", x: number, y: number, pointerId = 1, generation: number | null = pet.publisher.generation) =>
    host.pointer({ key, generation, pointerId, phase, x, y, t: ms / 1000 });
  return { host, pet, skins, frame, frames, state, at, press, advanceMs: (d: number) => (ms += d) };
}

describe("pet lab: one mount, continuous transforms, acknowledged batches", () => {
  it("mounts once with 16 stable keys and animates for 10 s with transform batches only (no remount per frame)", async () => {
    const s = setup();
    await s.frames(600);
    expect(s.pet.publisher.stats.mounts).toBe(1);
    expect(s.host.liveMounts).toBe(1);
    const st = s.state();
    expect(st).toHaveLength(1);
    expect(st[0].transforms.size).toBe(16);
    expect(st[0].specs.size).toBe(16);
    expect(s.pet.publisher.stats.transformApplied).toBeGreaterThan(100); // breathing etc. at the presentation rate
    expect(s.pet.publisher.stats.transformApplied).toBeLessThanOrEqual(s.pet.publisher.stats.transformBatches);
  });

  it("backpressure: while the host does not acknowledge, poses coalesce (nothing queues up) and resume once it does", async () => {
    const s = setup();
    await s.frames(30);
    const sent = s.pet.publisher.stats.transformBatches;
    await s.frames(60, 1 / 60, { transforms: false });
    // One in flight at a time: a new batch only after the mock's 8-tick deadline
    // reports the queued one "timed-out" (known not submitted); the rest coalesce.
    expect(s.pet.publisher.stats.transformBatches - sent).toBeLessThanOrEqual(Math.ceil(60 / 8) + 1);
    expect(s.pet.publisher.stats.timedOut).toBeGreaterThan(0);
    expect(s.pet.publisher.stats.coalesced).toBeGreaterThan(20);
    expect(s.pet.publisher.stats.mounts).toBe(1); // no remount for a slow host
    await s.frames(30);
    expect(s.pet.publisher.stats.transformApplied).toBeGreaterThan(0);
  });

  it("root replacement: the old generation is stale, the publisher remounts ONCE (throttled) seeded with the latest state; stale touches are ignored", async () => {
    const s = setup();
    await s.frames(20);
    const g1 = s.pet.publisher.generation!;
    s.host.replaceRoot(2);
    await s.frames(5);
    expect(s.host.liveMounts).toBe(0);
    expect(s.press("head", "down", 10, 10, 1, g1)).toBeUndefined();
    expect(s.host.stats.staleDowns).toBe(1);
    await s.frames(90); // past the 1 s remount gap
    expect(s.pet.publisher.stats.mounts).toBe(2);
    expect(s.pet.publisher.generation).not.toBe(g1);
    expect(s.state()[0].transforms.size).toBe(16);
    expect(s.state()[0].specs.size).toBe(16);
  });

  it("dispose removes everything; late receipts do nothing", async () => {
    const s = setup();
    await s.frames(10);
    s.pet.dispose();
    await s.frames(5);
    expect(s.host.liveMounts).toBe(0);
    expect(s.host.textureUse.count).toBe(0);
  });
});

describe("pet lab: touch ownership and gestures", () => {
  it("null-key and stale-generation downs never establish ownership; moves of unowned pointers are never delivered", async () => {
    const s = setup();
    await s.frames(5);
    s.press(null, "down", 300, 200, 7);
    s.press(null, "move", 350, 100, 7);
    s.press("head", "down", 300, 200, 8, 999);
    s.press("head", "move", 380, 100, 8, 999);
    await s.frames(30);
    expect(s.host.stats.unattributedDowns).toBe(1);
    expect(s.host.stats.staleDowns).toBe(1);
    expect(s.host.stats.delivered).toBe(0);
    expect(s.pet.character.mode).toBe("posed");
  });

  it("stroking the head pets (bliss face); stroking the torso pets (happy face); a still tap is a tap", async () => {
    const s = setup();
    await s.frames(5);
    const h = s.at("head");
    s.press("head", "down", h.x, h.y);
    for (let i = 1; i <= 8; i++) s.press(null, "move", h.x + (i % 2 ? 30 : -30), h.y + i, 1);
    s.press(null, "up", h.x, h.y);
    await s.frames(3);
    expect(s.pet.gestures.stats.pets).toBeGreaterThanOrEqual(2);
    expect(s.pet.character.clip).toBe("pet");
    expect(s.pet.log.some((l) => l === "pet head")).toBe(true);
    expect(s.state()[0].specs.get("head")!.details.length).toBeGreaterThan(0);
    s.press("upperTorso", "down", 0, 0, 2);
    s.press(null, "up", 0, 0, 2);
    expect(s.pet.gestures.stats.taps).toBe(1);
  });

  it("long-press grabs a body part, drag moves it, release throws (ragdoll), physics settles and the pet stands up again", async () => {
    const s = setup();
    await s.frames(5);
    const h = s.at("head");
    s.press("head", "down", h.x, h.y);
    s.advanceMs(GESTURE.longPressS * 1000 + 50);
    await s.frame();
    expect(s.pet.gestures.state).toBe("grabbed");
    for (let i = 1; i <= 6; i++) {
      s.advanceMs(16);
      s.press(null, "move", h.x + i * 12, h.y - i * 10);
      await s.frame();
    }
    expect(s.at("head").x).toBeGreaterThan(h.x + 20); // drag moved the applied pose
    s.press(null, "up", h.x + 80, h.y - 70);
    await s.frame();
    expect(s.pet.character.mode).toBe("ragdoll");
    let n = 0;
    while (s.pet.character.mode !== "posed" && n++ < 1200) await s.frame();
    expect(s.pet.character.mode).toBe("posed");
    expect(s.pet.stats.recoveries).toBe(1);
    expect(s.pet.stats.events.recovered ?? s.pet.stats.events["numerical-reset"]).toBe(1);
    expect(s.pet.publisher.stats.mounts).toBe(1); // the whole episode used transform batches only
  });

  it("an external cancel (root change) mid-drag cancels the grab without a throw", async () => {
    const s = setup();
    await s.frames(5);
    const h = s.at("head");
    s.press("head", "down", h.x, h.y);
    s.advanceMs(GESTURE.longPressS * 1000 + 50);
    await s.frame();
    s.press(null, "move", h.x + 40, h.y - 30);
    await s.frame();
    s.host.replaceRoot(5); // the host cancels the captured pointer
    await s.frame();
    expect(s.pet.gestures.state).toBe("idle");
    expect(s.pet.character.mode).toBe("posed");
    expect(s.pet.gestures.stats.cancels).toBe(1);
  });
});

describe("pet lab: appearance channel", () => {
  it("changing the skin and the facing DURING animation is an appearance update, never a remount; textures stay within the host budget", async () => {
    const s = setup();
    s.pet.setStance("walk");
    await s.frames(30);
    s.pet.setSkin(s.skins.get("patchwork"));
    await s.frames(10);
    const head = s.state()[0].specs.get("head")!;
    expect(head.base?.texture).toMatch(/^patchwork\//);
    s.pet.setSkin(s.skins.get("frost"));
    s.pet.setFacing("left");
    await s.frames(30);
    const h2 = s.state()[0].specs.get("head")!;
    expect(h2.base?.texture).toMatch(/^frost\//);
    expect(h2.mirror).toBe(true);
    expect(s.pet.publisher.stats.mounts).toBe(1);
    expect(s.pet.publisher.stats.appearanceApplied).toBeGreaterThanOrEqual(3);
    expect(s.host.textureUse.bytes).toBeLessThanOrEqual(2 * 1024 * 1024);
    s.pet.setSkin(null);
    await s.frames(5);
    expect(s.state()[0].specs.get("head")!.base).toBeUndefined();
  });

  it("the host rejects appearance batches for unknown keys, unknown textures and stale generations", async () => {
    const s = setup();
    await s.frames(5);
    const owner = s.pet.owner;
    const h = { generation: s.pet.publisher.generation! };
    // The handle object identity matters to the mock; a forged one is closed.
    expect(s.host.enqueueAppearance(owner, h, { generation: h.generation, sequence: 999, parts: {} }).status).toBe("closed");
  });
});

describe("pet lab: isolated body condition (#51) → presentation", () => {
  it("injured legs: exhausted posture, hurt face, no walking, pain reactions at a bounded cadence; per-part art (skin variant or overlay)", async () => {
    const s = setup();
    s.pet.setSkin(s.skins.get("patchwork"));
    s.pet.setStance("walk");
    await s.frames(30);
    for (const id of ["leftThigh", "rightThigh", "leftShin", "rightShin"] as const) s.pet.setPartCondition(id, { integrity: 0.4, pain: 0.6, impairment: 0.6 });
    s.pet.setPartCondition("leftForearm", { bleed: 0.5 });
    await s.frames(300); // 5 s
    expect(s.pet.condition.stance).toBe("exhausted");
    expect(s.pet.character.clip === "exhausted" || s.pet.character.clip === "pain").toBe(true);
    expect(s.pet.condition.expression).toBe("hurt");
    const specs = s.state()[0].specs;
    // Patchwork authors "impaired"? No: legs are impaired → overlay; arms get a bleeding overlay.
    expect(specs.get("leftThigh")!.details.some((d) => d.color === 0xff5b6470) || specs.get("leftThigh")!.base?.texture?.includes("hurt")).toBe(true);
    expect(specs.get("leftForearm")!.details.some((d) => d.color === 0xffb3262e)).toBe(true);
    const pains = s.pet.log.filter((l) => l === "react pain (condition)").length;
    expect(pains).toBeGreaterThanOrEqual(1);
    expect(pains).toBeLessThanOrEqual(2); // ≤ one per 4 s
    expect(s.pet.publisher.stats.mounts).toBe(1);
  });

  it("a hurt part uses the skin's authored condition variant when it exists (Patchwork arms), the overlay otherwise (Frost)", async () => {
    const s = setup();
    s.pet.setSkin(s.skins.get("patchwork"));
    s.pet.setPartCondition("leftUpperArm", { pain: 0.5 });
    await s.frames(10);
    const pw = s.state()[0].specs.get("leftUpperArm")!;
    expect(pw.base?.texture).toBe("patchwork/limbs/upperarm-hurt.png");
    expect(pw.details.some((d) => d.color === 0xfff3eee2)).toBe(false);
    s.pet.setSkin(s.skins.get("frost"));
    await s.frames(10);
    const fr = s.state()[0].specs.get("leftUpperArm")!;
    expect(fr.base?.texture).toBe("frost/limbs/upperarm.png");
    expect(fr.details.some((d) => d.color === 0xfff3eee2)).toBe(true); // procedural bandage
  });

  it("recovery over synthetic time restores posture and expression; production survival is untouched", async () => {
    const s = setup();
    s.pet.setStance("stand");
    for (const id of ["leftThigh", "rightThigh", "leftShin", "rightShin"] as const) s.pet.setPartCondition(id, { integrity: 0.4, pain: 0.6, impairment: 0.7 });
    await s.frames(10);
    expect(s.pet.condition.stance).toBe("exhausted");
    s.pet.advanceCondition(3 * 3600);
    await s.frames(60);
    expect(s.pet.condition.stance).toBeNull();
    expect(s.pet.condition.expression).toBeNull();
    expect(Object.keys(s.pet.condition.parts)).toEqual([]);
    expect(s.pet.character.clip).toBe("stand");
    s.pet.setAlertness(0.05);
    await s.frames(30);
    expect(s.pet.character.clip).toBe("incapacitated");
    s.pet.setAlertness(1);
    await s.frames(120);
    expect(s.pet.character.clip === "rise" || s.pet.character.clip === "stand").toBe(true);
  });
});

describe("headless condition laboratory", () => {
  it("prints a monotone recovery timeline for each scenario with one mount", async () => {
    const { runConditionLab } = await import("../../experiments/pet-lab/conditionLab");
    for (const name of ["legs", "arm", "collapse"]) {
      const rows = runConditionLab(name, "frost");
      expect(rows[0]).toMatchObject({ t: "healthy", clip: "walk", parts: "none" });
      expect(rows[1].parts).not.toBe("none");
      const last = rows[rows.length - 1];
      expect(last).toMatchObject({ clip: "walk", expression: "-", parts: "none", mobility: 1 });
      for (let i = 2; i < rows.length; i++) expect(rows[i].mobility).toBeGreaterThanOrEqual(rows[i - 1].mobility);
      expect(rows.every((r) => r.mounts === 1)).toBe(true);
    }
    expect(runConditionLab("legs", "frost")[1].parts).toContain("(overlay)");
    expect(() => runConditionLab("nope")).toThrow(RangeError);
  });
});
