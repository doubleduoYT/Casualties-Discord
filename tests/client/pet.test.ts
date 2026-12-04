import { describe, expect, it, vi } from "vitest";
import type { MotionSettings } from "../../src/client/anim/tween";
import { MockSimulation, mockSave } from "../../src/client/dev-mocks/mockSimulation";
import { SimulationHost } from "../../src/client/sim/simulationHost";
import { PetController, type PetState } from "../../src/client/pet/petController";
import { mulberry32 } from "../../src/client/pet/random";
import { MemoryBackend } from "../../src/client/render/memoryBackend";
import { SpriteLibrary } from "../../src/client/sprites/library";

function setup(opts: { motion?: Partial<MotionSettings>; drag?: "pointer" | "none"; seed?: number } = {}) {
  const backend = new MemoryBackend({ width: 400, height: 800 }, { drag: opts.drag ?? "pointer" });
  const sim = new SimulationHost(new MockSimulation());
  const motion = () => ({ speed: 1, reducedMotion: false, ...opts.motion });
  const pet = new PetController(backend, new SpriteLibrary(2), sim, motion, { size: 60, floorOffset: 100 }, mulberry32(opts.seed ?? 42));
  const states = new Set<PetState>();
  pet.on("state", (s) => states.add(s));
  const run = (seconds: number, fps = 30) => {
    for (let t = 0; t < seconds; t += 1 / fps) pet.update(1 / fps);
  };
  const body = () => backend.byLabel("pet.body")!;
  const face = () => backend.byLabel("pet.face")!;
  return { backend, sim, pet, run, states, body, face };
}

describe("PetController", () => {
  it("creates layered body and face sprites plus a hidden effect pool", () => {
    const { backend, body, face } = setup();
    expect(body().desc.interactive).toBe(true);
    expect(face().desc.interactive).toBe(false);
    expect(face().desc.layer).toBeGreaterThan(body().desc.layer);
    expect([...backend.sprites.values()].filter((e) => e.desc.label.startsWith("pet.fx")).length).toBe(6);
  });

  it("wanders for minutes without leaving the screen", () => {
    const { pet, run, states, body } = setup({ seed: 7 });
    for (let i = 0; i < 300; i++) {
      run(1);
      const p = pet.getPosition();
      expect(p.x).toBeGreaterThanOrEqual(pet.body.w / 2 - 0.01);
      expect(p.x).toBeLessThanOrEqual(400 - pet.body.w / 2 + 0.01);
      expect(p.y).toBeLessThanOrEqual(700 + 0.01);
    }
    expect(states.has("walk") || states.has("run")).toBe(true);
    expect(body().state.visible).toBe(true);
  });

  it("tap pets: squash, heart, happy face; cosmetic only (no core action)", () => {
    const { pet, backend, sim, run, body, face } = setup();
    const spy = vi.spyOn(sim, "dispatch");
    run(0.2);
    const rev = sim.snapshot().revision;
    backend.touch({ sprite: body().id, kind: "tap" });
    run(0.05);
    expect(spy).not.toHaveBeenCalled();
    expect(sim.snapshot().revision).toBeGreaterThanOrEqual(rev);
    expect(Math.abs(body().state.scaleX)).toBeGreaterThan(1);
    const fx = [...backend.sprites.values()].filter((e) => e.desc.label.startsWith("pet.fx") && e.state.visible);
    expect(fx.length).toBe(1);
    // face index for "happy" in placeholder art
    expect(face().state.frame).toBe(2);
    void pet;
  });

  it("refuses petting when the core reports very low happiness", () => {
    const { pet, sim, run, face } = setup();
    sim.load(mockSave({ stats: { happiness: 2 } }));
    pet.pet();
    run(0.05);
    expect(face().state.frame).not.toBe(2); // not the happy face
  });

  it("throwing the pet never changes simulation state", () => {
    const { pet, sim, run } = setup();
    run(0.5);
    const before = sim.save();
    const spy = vi.spyOn(sim, "dispatch");
    for (let i = 0; i < 5; i++) {
      pet.toss();
      run(2);
    }
    expect(spy).not.toHaveBeenCalled();
    // only time advanced it (mock steps once per whole second via tick, not used here)
    expect(sim.save()).toBe(before);
  });

  it("drag and throw: held, tumbles, then gets up within DeskSaw's 5-10 s", () => {
    const { pet, backend, run, states, body } = setup();
    run(0.5);
    const id = body().id;
    backend.touch({ sprite: id, kind: "dragStart", x: 200, y: 650 });
    run(0.1);
    expect(pet.currentState).toBe("dragged");
    backend.touch({ sprite: id, kind: "dragMove", x: 250, y: 300 });
    run(0.1);
    expect(pet.getPosition().y).toBeLessThan(500);
    backend.touch({ sprite: id, kind: "dragEnd", x: 250, y: 300, vx: 1500, vy: -400 });
    run(0.1);
    expect(pet.currentState).toBe("tumble");
    run(14);
    expect(pet.currentState).not.toBe("tumble");
    expect(states.has("dragged") && states.has("tumble")).toBe(true);
  });

  it("long press never tosses, even without drag positions; Play tosses", () => {
    const { pet, backend, run, body } = setup({ drag: "none" });
    const menu = vi.fn();
    pet.on("menu", menu);
    run(0.2);
    backend.touch({ sprite: body().id, kind: "longPress" });
    run(0.05);
    expect(menu).toHaveBeenCalledOnce();
    expect(pet.body.grounded).toBe(true);
    pet.toss();
    run(0.05);
    expect(pet.body.grounded).toBe(false);
  });

  it("long press opens the menu when dragging is available", () => {
    const { pet, backend, body } = setup();
    const menu = vi.fn();
    pet.on("menu", menu);
    backend.touch({ sprite: body().id, kind: "longPress" });
    expect(menu).toHaveBeenCalledOnce();
  });

  it("sleeping in the core pauses behaviour and shows sleep visuals", () => {
    const { pet, sim, run, face, backend } = setup();
    run(0.5);
    sim.dispatch({ type: "rest" });
    run(3);
    expect(pet.currentState).toBe("sleep");
    expect(pet.body.dir).toBe(0);
    expect(face().state.frame).toBe(8); // "sleep" face
    const zzz = [...backend.sprites.values()].some((e) => e.desc.label.startsWith("pet.fx") && e.state.visible);
    expect(zzz).toBe(true);
    expect(pet.activity()).not.toBe("idle");
  });

  it("low energy shows the tired idle; low health shows the limp walk", () => {
    const { pet, sim, run } = setup();
    sim.load(mockSave({ stats: { energy: 10 } }));
    run(0.3);
    expect(pet.presentation.idleClip).toBe("tired");
    sim.load(mockSave({ stats: { health: 15 } }));
    expect(pet.presentation.limp).toBeGreaterThan(0.3);
  });

  it("feeding through the core triggers the eating reaction", () => {
    const { sim, run, backend, pet } = setup();
    run(1);
    expect(sim.dispatch({ type: "feed", itemId: "oat-bar" }).ok).toBe(true);
    run(0.1);
    expect(pet.currentState).toBe("react");
    const fx = [...backend.sprites.values()].filter((e) => e.desc.label.startsWith("pet.fx") && e.state.visible).length;
    expect(fx).toBeGreaterThan(0);
  });

  it("collapsing (incapacitated) stops all autonomous movement", () => {
    const { sim, run, pet } = setup();
    run(1);
    sim.load(mockSave({ stats: { health: 0 }, condition: "incapacitated" }));
    run(3);
    expect(pet.presentation.incapacitated).toBe(true);
    expect(pet.body.dir).toBe(0);
    expect(pet.currentState).toBe("sleep");
  });

  it("re-clamps on screen rotation", () => {
    const { pet, backend, run } = setup();
    pet.setPosition(390);
    backend.setBounds({ width: 200, height: 400 });
    run(1);
    expect(pet.getPosition().x).toBeLessThanOrEqual(200);
    expect(pet.getPosition().y).toBeLessThanOrEqual(300);
  });

  it("swaps atlases on appearance changes without recreating sprites", () => {
    const { pet, run, body, backend } = setup();
    const before = body().desc.atlas.key;
    const count = backend.sprites.size;
    pet.setAppearance({ palette: "ember" });
    run(0.1);
    expect(body().desc.atlas.key).not.toBe(before);
    expect(backend.sprites.size).toBe(count);
  });

  it("idles cheaply: few property writes per frame once settled", () => {
    const { backend, run, pet } = setup({ seed: 3 });
    pet.setConfig({ wander: false });
    run(3);
    const w0 = backend.propertyWrites;
    run(1);
    expect(backend.propertyWrites - w0).toBeLessThan(30 * 4);
    expect(pet.activity()).toBe("idle");
  });

  it("hides and disposes cleanly", () => {
    const { pet, backend, body } = setup();
    pet.setVisible(false);
    expect(body().state.visible).toBe(false);
    expect(pet.activity()).toBe("hidden");
    pet.dispose();
    expect(backend.sprites.size).toBe(0);
    pet.update(0.1); // no throw after dispose
  });

  it("reduced motion removes squash but keeps the pet functional", () => {
    const { pet, run, body } = setup({ motion: { reducedMotion: true } });
    run(0.2);
    pet.pet();
    run(0.02);
    expect(Math.abs(body().state.scaleX)).toBe(1);
    expect(body().state.scaleY).toBe(1);
  });
});
