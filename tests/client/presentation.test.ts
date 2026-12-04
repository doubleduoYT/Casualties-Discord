import { describe, expect, it } from "vitest";
import { createMockSimulation } from "../../src/client/dev-mocks/mockSimulation";
import type { CharacterSnapshot } from "../../src/client/contracts/simulation";
import { present, reactionFor } from "../../src/client/presentation/mapper";

function snap(mut: (s: CharacterSnapshot) => void) {
  const s = JSON.parse(JSON.stringify(createMockSimulation().getSnapshot())) as CharacterSnapshot;
  mut(s);
  return s;
}

describe("presentation mapper", () => {
  it("defaults to a normal, mobile pet", () => {
    const p = present(snap(() => undefined));
    expect(p.expression).toBe("normal");
    expect(p.canWalk && p.canRun && p.canJump).toBe(true);
    expect(p.idleClip).toBe("idle");
  });
  it("low energy triggers tired visuals and blocks running", () => {
    const p = present(snap((s) => (s.vitals.energy = 10)));
    expect(p.expression).toBe("tired");
    expect(p.idleClip).toBe("tired");
    expect(p.canRun).toBe(false);
  });
  it("hunger shows a hungry face; pain outranks it", () => {
    expect(present(snap((s) => (s.vitals.satiety = 10))).expression).toBe("hungry");
    expect(present(snap((s) => ((s.vitals.satiety = 10), (s.vitals.pain = 80)))).expression).toBe("hurt");
  });
  it("sleep pauses all movement", () => {
    const p = present(snap((s) => (s.status.sleeping = true)));
    expect(p.sleeping).toBe(true);
    expect(p.canWalk || p.canRun || p.canJump).toBe(false);
    expect(p.activity).toBe(0);
  });
  it("injuries from the core drive limp and mobility", () => {
    const p = present(snap((s) => ((s.status.limp = 0.7), (s.status.canRun = false))));
    expect(p.limp).toBe(0.7);
    expect(p.canRun).toBe(false);
    expect(p.activity).toBeLessThan(present(snap(() => undefined)).activity);
  });
  it("incapacitated pets do nothing", () => {
    const p = present(snap((s) => (s.status.unconscious = true)));
    expect(p.incapacitated).toBe(true);
    expect(p.canWalk).toBe(false);
  });
  it("maps simulation outcomes to reactions", () => {
    expect(reactionFor({ type: "treated", partId: "x", itemId: "y" })?.fx).toBe("plus");
    expect(reactionFor({ type: "ate", itemId: "y" })?.clip).toBe("eat");
    expect(reactionFor({ type: "levelChanged", vital: "mood", direction: "up" })).toBeNull();
  });
});
