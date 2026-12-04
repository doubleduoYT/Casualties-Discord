import { describe, expect, it } from "vitest";
import { DESKSAW, PetBody, type World } from "../../src/client/physics/body";

const world: World = { width: 400, floor: 700, obstacles: [] };

function run(b: PetBody, seconds: number, w: World = world) {
  for (let t = 0; t < seconds; t += 1 / 30) b.step(1 / 30, w);
}

describe("PetBody (DeskSaw-derived)", () => {
  it("falls under scaled gravity and rests on the floor", () => {
    const b = new PetBody(40, 60); // k = 0.5
    b.x = 200;
    b.y = 100;
    run(b, 0.5);
    // free fall: y = 1/2 g t^2 with g = 1400 * k
    expect(b.y).toBeGreaterThan(100 + 0.5 * 1400 * 0.5 * 0.25 * 0.9);
    run(b, 3);
    expect(b.y).toBe(700);
    expect(b.grounded).toBe(true);
  });

  it("accelerates to the smooth-walk limit in about 0.2 s and never exceeds it on the ground", () => {
    const b = new PetBody(40, 120); // k = 1
    b.x = 50;
    b.y = 700;
    b.grounded = true;
    b.dir = 1;
    run(b, 0.2);
    const limit = DESKSAW.MAX_SPEED * DESKSAW.WALK_MULT;
    expect(b.vx).toBeGreaterThan(limit * 0.85);
    run(b, 0.1);
    expect(b.vx).toBeLessThanOrEqual(limit + 1e-6);
    b.dir = 0;
    run(b, 0.5);
    expect(Math.abs(b.vx)).toBeLessThan(5);
  });

  it("limps slower and runs faster", () => {
    const b = new PetBody(40, 120);
    const walk = b.walkLimit;
    b.limp = 1;
    expect(b.walkLimit).toBeCloseTo(walk * 0.4);
    b.limp = 0;
    b.running = true;
    expect(b.walkLimit).toBeGreaterThan(walk);
  });

  it("jumps only when grounded or within coyote time, with a cooldown", () => {
    const b = new PetBody(40, 120);
    b.x = 200;
    b.y = 700;
    run(b, 0.1);
    expect(b.jump()).toBe(true);
    expect(b.vy).toBeCloseTo(DESKSAW.JUMP_POWER * DESKSAW.JUMP_MULT);
    run(b, 0.05);
    expect(b.jump()).toBe(false); // in the air, past coyote
    run(b, 3);
    expect(b.grounded).toBe(true);
    expect(b.jump()).toBe(false); // landed, but the 4 s cooldown is still running
    run(b, 1);
    expect(b.jump()).toBe(true); // cooldown elapsed
  });

  it("stays inside the screen walls and bounces when tumbling", () => {
    const b = new PetBody(40, 60);
    b.x = 380;
    b.y = 600;
    b.release(3000, -100);
    expect(b.tumbling).toBe(true);
    run(b, 0.5);
    expect(b.x + b.w / 2).toBeLessThanOrEqual(400);
    expect(b.vx).toBeLessThanOrEqual(0);
  });

  it("reports landing crouch and impact severity", () => {
    const b = new PetBody(40, 120);
    b.x = 200;
    b.y = 200;
    let landing = null as null | { crouch: number };
    let sev = 0;
    for (let i = 0; i < 120 && !landing; i++) {
      b.step(1 / 60, world);
      landing = b.lastLanding;
      sev = Math.max(sev, b.impactSeverity());
    }
    expect(landing!.crouch).toBeGreaterThan(0);
    expect(landing!.crouch).toBeLessThanOrEqual(DESKSAW.LAND_CROUCH_MAX);
    expect(sev).toBeGreaterThan(0.3);
  });

  it("lands on obstacles", () => {
    const b = new PetBody(40, 60);
    b.x = 200;
    b.y = 300;
    run(b, 2, { ...world, obstacles: [{ x: 150, y: 500, w: 100, h: 20 }] });
    expect(b.y).toBeCloseTo(500);
    expect(b.grounded).toBe(true);
  });

  it("holds still while held and clamps throws", () => {
    const b = new PetBody(40, 120);
    b.held = true;
    b.x = 200;
    b.y = 300;
    run(b, 1);
    expect(b.y).toBe(300);
    b.release(1e6, 0);
    expect(b.vx).toBe(DESKSAW.MAX_SPEED * DESKSAW.MAX_SPEED_MULT);
  });

  it("does not spiral on huge frame gaps", () => {
    const b = new PetBody(40, 60);
    b.x = 200;
    b.y = 100;
    b.step(60, world); // simulated at most 0.25 s
    expect(b.y).toBeLessThan(700);
  });
});
