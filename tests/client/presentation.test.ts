import { describe, expect, it } from "vitest";
import type { PetCondition, PetSnapshot, PetStats } from "../../src/shared/contract";
import { MockSimulation } from "../../src/client/dev-mocks/mockSimulation";
import { present, reactionFor } from "../../src/client/presentation/mapper";

function snap(stats: Partial<PetStats> = {}, condition: PetCondition = "awake"): PetSnapshot {
  const s = new MockSimulation().snapshot();
  return { ...s, stats: { ...s.stats, ...stats }, condition };
}

describe("presentation mapper (shared contract v1)", () => {
  it("defaults to a normal, mobile pet", () => {
    const p = present(snap());
    expect(p.expression).toBe("happy"); // happiness 75 >= 70
    expect(p.canWalk && p.canRun && p.canJump).toBe(true);
    expect(p.idleClip).toBe("idle");
    expect(present(snap({ happiness: 50 })).expression).toBe("normal");
  });
  it("low energy triggers tired visuals and blocks running", () => {
    const p = present(snap({ energy: 10 }));
    expect(p.expression).toBe("tired");
    expect(p.idleClip).toBe("tired");
    expect(p.canRun).toBe(false);
  });
  it("higher satiety/hydration means MORE satisfied: low values look hungry/thirsty", () => {
    expect(present(snap({ satiety: 10 })).expression).toBe("hungry");
    expect(present(snap({ satiety: 100, hydration: 100 })).expression).not.toBe("hungry");
    expect(present(snap({ hydration: 10 })).ambientFx).toBe("sweat");
    expect(present(snap({ satiety: 10, health: 20 })).expression).toBe("hurt");
  });
  it("sleeping pauses all movement", () => {
    const p = present(snap({}, "sleeping"));
    expect(p.sleeping).toBe(true);
    expect(p.canWalk || p.canRun || p.canJump).toBe(false);
    expect(p.activity).toBe(0);
  });
  it("low health is shown as a limp (cosmetic)", () => {
    const p = present(snap({ health: 20 }));
    expect(p.limp).toBeGreaterThan(0.5);
    expect(p.canRun).toBe(false);
    expect(p.activity).toBeLessThan(present(snap()).activity);
  });
  it("incapacitated and dead pets do nothing", () => {
    for (const c of ["incapacitated", "dead"] as const) {
      const p = present(snap({ health: 0 }, c));
      expect(p.incapacitated).toBe(true);
      expect(p.canWalk).toBe(false);
    }
    expect(present(snap({ health: 0 }, "dead")).dead).toBe(true);
  });
  it("maps outcomes to reactions", () => {
    expect(reactionFor({ type: "ate", itemId: "oat-bar" })?.clip).toBe("eat");
    expect(reactionFor({ type: "recovered" })?.fx).toBe("plus");
    expect(reactionFor({ type: "refused", action: "feed", reason: "stat-full" })?.face).toBe("sad");
    expect(reactionFor({ type: "died" })).toBeNull();
  });
});
