/**
 * Virtual pet controller: autonomous behaviour, physics, touch, and drawing.
 *
 * Behaviour is ported from DeskSaw (MIT, (c) 2026 dee-dee-catorce),
 * Scripts/impo/behavior.gd and movement_handler.gd:
 *  - wandering(): every 4-8 s, 1-in-22 chance to rest for 120-200 s,
 *    otherwise walk toward the centre when further than 25% of the screen
 *    width from it, else pick -1/0/+1; walk for 0.5-2 s.
 *  - checkJump(): jump when walking into a wall.
 *  - _handleRagdoll(): after a hard throw, stay down 5-10 s (getUpTimer +
 *    rand 0..5) until settled, then get up smoothly (getupDuration 0.65 s).
 *  - shock(): panic 2 s -> scared 5 s -> sad 13 s.
 *  - petLimb(): squash to (1.07, 0.93) in 0.08 s, back in 0.25 s elastic;
 *    happy face for 5 s; refused when happiness is very low.
 *
 * The simulation core stays authoritative. This class only READS snapshots
 * (shared contract v1) through `SimulationHost` and reacts to outcomes.
 * Petting, dragging and throwing are cosmetic: the v1 contract has no such
 * actions, so they never change simulation state.
 */
import type { PetSnapshot } from "../../shared/contract";
import type { OutcomeEvent, SimulationHost } from "../sim/simulationHost";
import type { Appearance } from "../sprites/palettes";
import { EffectPool } from "../anim/effects";
import { SpriteAnimator } from "../anim/spriteAnimator";
import { Tweener, type MotionSettings } from "../anim/tween";
import { PetBody, type World } from "../physics/body";
import { present, reactionFor, type Presentation } from "../presentation/mapper";
import type { Bounds, RenderBackend, SpriteId, TouchInput } from "../render/backend";
import type { SpriteLibrary, SpriteSet } from "../sprites/library";
import { FACE_H, FACE_W, BODY_SIZE } from "../sprites/placeholderArt";
import { mulberry32, randInt, randRange, type Rng } from "./random";

export interface PetConfig {
  /** Displayed frame height in points. */
  size: number;
  /** Distance of the floor above the bottom edge (keeps the composer clear). */
  floorOffset: number;
  /** 0.2..1 — overall opacity so the pet never hides content. */
  opacity: number;
  wander: boolean;
  /** Client-only cosmetic palette. */
  appearance: Appearance;
}

export const DEFAULT_PET_CONFIG: PetConfig = { size: 72, floorOffset: 120, opacity: 1, wander: true, appearance: { palette: "slate" } };

export type ActivityLevel = "busy" | "idle" | "sleeping" | "hidden";

export type PetState = "idle" | "walk" | "run" | "jump" | "fall" | "rest" | "sleep" | "tumble" | "dragged" | "react";

interface Listeners {
  menu: Set<() => void>;
  state: Set<(s: PetState) => void>;
}

const EXPRESSION_FACE: Record<string, string> = {
  normal: "normal",
  happy: "happy",
  tired: "tired",
  sad: "sad",
  hungry: "hungry",
  hurt: "hurt",
  scared: "scared",
};

export class PetController {
  readonly body: PetBody;
  private cfg: PetConfig;
  private sprites: SpriteSet;
  private bodySprite: SpriteId;
  private faceSprite: SpriteId;
  private fx: EffectPool;
  private tween: Tweener;
  private anim: SpriteAnimator;
  private rng: Rng;
  private pres: Presentation;
  private world: World;
  private unsubs: (() => void)[] = [];
  private listeners: Listeners = { menu: new Set(), state: new Set() };
  private visible = true;
  private disposed = false;

  // brain
  private wanderTimer = 2;
  private moveTimer = 0;
  private restTimer = 0;
  private getUpTimer = -1;
  private settleTime = 0;
  private reactionTimer = 0;
  private reactionClip: string | null = null;
  private faceOverride: string | null = null;
  private faceTimer = 0;
  private shockStage = 0;
  private shockTimer = 0;
  private blinkTimer = 3;
  private blinkLeft = 0;
  private zzzTimer = 0;
  private ambientTimer = 0;
  private lastPetAt = -10;
  private impactCooldown = 0;
  private clock = 0;
  private facing = 1;
  private state: PetState = "idle";
  private dragOffset = { x: 0, y: 0 };
  private dragTrack: { t: number; x: number; y: number }[] = [];

  constructor(
    private readonly backend: RenderBackend,
    private readonly library: SpriteLibrary,
    private readonly sim: SimulationHost,
    private readonly motion: () => MotionSettings,
    config: Partial<PetConfig> = {},
    rng: Rng = mulberry32(Date.now() >>> 0),
  ) {
    this.cfg = { ...DEFAULT_PET_CONFIG, ...config };
    this.rng = rng;
    this.pres = present(sim.snapshot());
    this.sprites = library.get(this.cfg.appearance);
    this.tween = new Tweener(motion);
    this.anim = new SpriteAnimator(() => this.sprites.clips, motion);
    this.anim.play("idle");

    const s = this.cfg.size;
    this.body = new PetBody(s * 0.65, s * 0.8);
    this.world = this.computeWorld(backend.getBounds());
    this.body.x = this.world.width / 2;
    this.body.y = this.world.floor;
    this.body.grounded = true;

    const faceScale = s / this.sprites.body.frameHeight;
    this.bodySprite = backend.createSprite({ atlas: this.sprites.body, layer: 20, interactive: true, label: "pet.body", width: s, height: s });
    this.faceSprite = backend.createSprite({
      atlas: this.sprites.face,
      layer: 21,
      interactive: false,
      label: "pet.face",
      width: this.sprites.face.frameWidth * faceScale,
      height: this.sprites.face.frameHeight * faceScale,
    });
    this.fx = new EffectPool(backend, this.sprites, motion, 6, 30);

    this.unsubs.push(
      sim.subscribe((snapshot) => this.onSnapshot(snapshot)),
      sim.onEvent((e) => this.onSimEvent(e)),
      backend.onTouch((t) => this.onTouch(t)),
      backend.onBounds((b) => this.onBounds(b)),
    );
    if (this.pres.sleeping) this.enterSleepVisuals();
  }

  // ------------------------------------------------------------ public API

  get currentState(): PetState {
    return this.state;
  }
  get config(): Readonly<PetConfig> {
    return this.cfg;
  }
  get presentation(): Readonly<Presentation> {
    return this.pres;
  }

  on(event: "menu", cb: () => void): () => void;
  on(event: "state", cb: (s: PetState) => void): () => void;
  on(event: keyof Listeners, cb: (...args: never[]) => void): () => void {
    const set = this.listeners[event] as Set<unknown>;
    set.add(cb);
    return () => set.delete(cb);
  }

  setConfig(patch: Partial<PetConfig>) {
    if (patch.appearance) this.setAppearance(patch.appearance);
    const sizeChanged = patch.size !== undefined && patch.size !== this.cfg.size;
    this.cfg = { ...this.cfg, ...patch };
    if (sizeChanged) {
      const s = this.cfg.size;
      this.body.w = s * 0.65;
      this.body.h = s * 0.8;
      // Recreate the two sprites at the new display size.
      this.backend.destroySprite(this.bodySprite);
      this.backend.destroySprite(this.faceSprite);
      const faceScale = s / this.sprites.body.frameHeight;
      this.bodySprite = this.backend.createSprite({ atlas: this.sprites.body, layer: 20, interactive: true, label: "pet.body", width: s, height: s });
      this.faceSprite = this.backend.createSprite({
        atlas: this.sprites.face,
        layer: 21,
        interactive: false,
        label: "pet.face",
        width: this.sprites.face.frameWidth * faceScale,
        height: this.sprites.face.frameHeight * faceScale,
      });
    }
    this.world = this.computeWorld(this.backend.getBounds());
    this.body.clampInto(this.world);
    if (!this.cfg.wander) this.body.dir = 0;
  }

  setVisible(v: boolean) {
    this.visible = v;
    if (!v) {
      this.backend.update(this.bodySprite, { visible: false });
      this.backend.update(this.faceSprite, { visible: false });
      this.fx.clear();
      this.backend.commit();
    }
  }

  get isVisible() {
    return this.visible;
  }

  /** What the scheduler should budget for. */
  activity(): ActivityLevel {
    if (!this.visible) return "hidden";
    const b = this.body;
    if (b.held || !b.grounded || b.dir !== 0 || this.tween.isRunning() || this.fx.activeCount > 0 || this.reactionTimer > 0 || (b.tumbling && this.getUpTimer < 0))
      return "busy";
    if (this.pres.sleeping || this.pres.incapacitated) return "sleeping";
    return "idle";
  }

  getPosition() {
    return { x: this.body.x, y: this.body.y };
  }

  setPosition(x: number, y?: number) {
    this.body.x = x;
    this.body.y = y ?? this.world.floor;
    this.body.clampInto(this.world);
  }

  /** Explicit "pet" from UI (also used by taps). */
  pet() {
    const b = this.body;
    if (this.pres.sleeping || this.pres.incapacitated || b.tumbling || b.held) {
      this.squash(0.6);
      return;
    }
    if (this.sim.snapshot().stats.happiness < 8) {
      // DeskSaw petReject(): too upset to be petted.
      this.setFace("sad", 2);
      this.fx.spawn("sweat", b.x + this.facing * b.w * 0.3, b.y - b.h);
      return;
    }
    this.squash(1);
    this.setFace("happy", 5);
    this.fx.spawn("heart", b.x, b.y - b.h * 1.05);
    this.lastPetAt = this.clock;
  }

  /** Cosmetic reaction to local Discord activity; never touches the simulation. */
  notice(kind: string) {
    const b = this.body;
    if (!this.visible || this.pres.sleeping || this.pres.incapacitated || b.held || b.tumbling) return;
    const head = b.y - b.h * 1.05;
    switch (kind) {
      case "mentionReceived":
        this.fx.spawn("alert", b.x, head);
        this.squash(0.8);
        break;
      case "reactionAdded":
        this.fx.spawn("heart", b.x, head);
        break;
      case "messageSent":
        this.squash(0.5);
        break;
      case "voiceJoined":
        this.fx.spawn("sparkle", b.x, head);
        break;
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    dt = Math.min(Math.max(dt, 0), 0.5);
    this.clock += dt;
    this.think(dt);
    // Physics runs in every state: gravity still applies to a sleeping pet.
    this.body.step(dt, this.world);
    this.afterPhysics(dt);
    this.tween.update(dt);
    this.anim.update(dt);
    this.fx.update(dt);
    if (this.visible) this.draw();
    this.backend.commit();
  }

  setAppearance(appearance: Appearance) {
    this.cfg = { ...this.cfg, appearance };
    const next = this.library.get(appearance);
    if (next === this.sprites) return;
    this.sprites = next;
    this.backend.setAtlas(this.bodySprite, next.body);
    this.backend.setAtlas(this.faceSprite, next.face);
    this.fx.setSprites(next);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const u of this.unsubs) u();
    this.unsubs = [];
    this.fx.dispose();
    this.backend.destroySprite(this.bodySprite);
    this.backend.destroySprite(this.faceSprite);
    this.backend.commit();
    this.listeners.menu.clear();
    this.listeners.state.clear();
  }

  // ------------------------------------------------------------ simulation

  private onSnapshot(s: PetSnapshot) {
    const before = this.pres;
    this.pres = present(s);
    if (this.pres.sleeping && !before.sleeping) this.enterSleepVisuals();
    if (!this.pres.canWalk) this.body.dir = 0;
    if (!this.pres.canRun) this.body.running = false;
    this.body.limp = this.pres.limp;
  }

  private onSimEvent(e: OutcomeEvent) {
    const r = reactionFor(e);
    if (!r) return;
    const b = this.body;
    if (r.clip && !this.pres.sleeping) {
      this.reactionClip = r.clip;
      this.reactionTimer = r.clipSeconds ?? 1;
      this.body.dir = 0;
    }
    if (r.face) this.setFace(r.face, r.faceSeconds ?? 2);
    if (r.fx) this.fx.spawn(r.fx, b.x, b.y - b.h * 1.05, { count: r.fxCount ?? 1 });
    if (r.squash) this.squash(1);
  }

  private enterSleepVisuals() {
    this.body.dir = 0;
    this.restTimer = 0;
    this.reactionTimer = 0;
    this.zzzTimer = 0.3;
  }

  // ------------------------------------------------------------ behaviour

  private think(dt: number) {
    const b = this.body;
    const p = this.pres;
    this.impactCooldown -= dt;
    this.tickFace(dt);

    if (this.reactionTimer > 0) {
      this.reactionTimer -= dt;
      if (this.reactionTimer <= 0) this.reactionClip = null;
    }

    if (p.incapacitated || p.sleeping || b.held || b.tumbling) {
      b.dir = 0;
      if (p.sleeping) {
        this.zzzTimer -= dt;
        if (this.zzzTimer <= 0) {
          this.zzzTimer = 2.5;
          this.fx.spawn("zzz", b.x + b.w * 0.4 * this.facing, b.y - b.h * 0.7);
        }
      }
      return;
    }

    if (p.ambientFx) {
      this.ambientTimer -= dt;
      if (this.ambientTimer <= 0) {
        this.ambientTimer = 4;
        this.fx.spawn(p.ambientFx, b.x + b.w * 0.35 * this.facing, b.y - b.h);
      }
    }

    if (this.restTimer > 0) {
      this.restTimer -= dt;
      b.dir = 0;
      return;
    }
    if (this.reactionTimer > 0) return;

    if (this.moveTimer > 0) {
      this.moveTimer -= dt;
      if (this.moveTimer <= 0) {
        b.dir = 0;
        b.running = false;
      } else if (b.grounded && b.dir !== 0 && this.atWall(b.dir)) {
        // DeskSaw checkJump(): jump when walking into a wall, else turn.
        if (!(p.canJump && b.jump())) {
          b.dir = -b.dir;
        }
      }
    }

    if (!this.cfg.wander || !p.canWalk) {
      b.dir = 0;
      return;
    }

    this.wanderTimer -= dt;
    if (this.wanderTimer > 0 || this.moveTimer > 0 || !b.grounded) return;

    // DeskSaw wandering()
    this.wanderTimer = (1 + randInt(this.rng, 4, 8)) / Math.max(0.3, p.activity);
    if (randInt(this.rng, 1, 22) === 1) {
      this.restTimer = randInt(this.rng, 120, 200);
      b.dir = 0;
      return;
    }
    const center = this.world.width / 2;
    const offset = b.x - center;
    const th = this.world.width * 0.25;
    let dir: number;
    if (offset > th) dir = -1;
    else if (offset < -th) dir = 1;
    else dir = randInt(this.rng, -1, 1);
    b.dir = dir;
    b.running = dir !== 0 && p.canRun && this.rng() < 0.15 * p.activity;
    this.moveTimer = randRange(this.rng, 0.5, 2.0);
  }

  private atWall(dir: number) {
    const b = this.body;
    const margin = 2;
    if (dir < 0 && b.x - b.w / 2 <= margin) return true;
    if (dir > 0 && b.x + b.w / 2 >= this.world.width - margin) return true;
    return this.world.obstacles.some((o) => {
      const r = b.rect;
      const ahead = dir > 0 ? r.x + r.w + margin : r.x - margin;
      return ahead >= o.x && ahead <= o.x + o.w && r.y + r.h > o.y + 1 && r.y < o.y + o.h;
    });
  }

  private afterPhysics(dt: number) {
    const b = this.body;
    if (b.lastLanding && b.lastLanding.crouch > 0 && !b.tumbling) {
      const c = Math.min(0.35, b.lastLanding.crouch / (b.h * 2));
      this.tween.sequence("squashY", [
        { to: 1 - c, duration: 0.06, ease: "quadOut" },
        { to: 1, duration: 0.22, ease: "backOut" },
      ]);
      this.tween.sequence("squashX", [
        { to: 1 + c * 0.6, duration: 0.06, ease: "quadOut" },
        { to: 1, duration: 0.22, ease: "backOut" },
      ]);
    }

    const severity = b.impactSeverity();
    if (severity >= 0.35 && this.impactCooldown <= 0 && !b.held) {
      this.impactCooldown = 1.5;
      // Cosmetic only: the v1 contract has no impact action.
      if (severity >= 0.6) this.startShock();
    }

    // DeskSaw _handleRagdoll(): get up once settled for the get-up delay.
    if (b.tumbling) {
      const settled = b.grounded && Math.abs(b.vx) < 10 * b.k && Math.abs(b.vy) < 1;
      if (settled) {
        if (this.getUpTimer < 0) this.getUpTimer = 5 + randRange(this.rng, 0, 5);
        this.getUpTimer -= dt;
        if (this.getUpTimer <= 0 && !this.pres.incapacitated && !this.pres.sleeping) this.getUp();
      } else this.getUpTimer = -1;
    }
    this.updateState();
  }

  private getUp() {
    const b = this.body;
    this.getUpTimer = -1;
    const start = ((b.angle % 360) + 540) % 360 - 180;
    b.tumbling = false;
    b.spin = 0;
    // smoothGetup: rotate back over getupDuration (0.65 s).
    this.tween.sequence("getupAngle", [{ to: 0, duration: 0.65, ease: "cubicOut" }], { from: start, decorative: false });
    b.angle = 0;
    this.wanderTimer = 1.5;
  }

  private startShock() {
    this.shockStage = 1;
    this.shockTimer = 2;
    this.fx.spawn("alert", this.body.x, this.body.y - this.body.h * 1.1);
  }

  private tickFace(dt: number) {
    if (this.faceTimer > 0) {
      this.faceTimer -= dt;
      if (this.faceTimer <= 0) this.faceOverride = null;
    }
    if (this.shockStage > 0) {
      this.shockTimer -= dt;
      if (this.shockTimer <= 0) {
        this.shockStage++;
        this.shockTimer = this.shockStage === 2 ? 5 : 13;
        if (this.shockStage > 3) this.shockStage = 0;
      }
    }
    this.blinkTimer -= dt;
    if (this.blinkLeft > 0) this.blinkLeft -= dt;
    if (this.blinkTimer <= 0) {
      this.blinkTimer = randRange(this.rng, 2, 5);
      this.blinkLeft = 0.12;
    }
  }

  private setFace(name: string, seconds: number) {
    this.faceOverride = name;
    this.faceTimer = seconds;
  }

  private squash(strength: number) {
    const sx = 1 + 0.07 * strength;
    const sy = 1 - 0.07 * strength;
    this.tween.sequence("squashX", [
      { to: sx, duration: 0.08, ease: "quadOut" },
      { to: 1, duration: 0.25, ease: "elasticOut" },
    ]);
    this.tween.sequence("squashY", [
      { to: sy, duration: 0.08, ease: "quadOut" },
      { to: 1, duration: 0.25, ease: "elasticOut" },
    ]);
  }

  private updateState() {
    const b = this.body;
    const p = this.pres;
    let s: PetState;
    if (b.held) s = "dragged";
    else if (b.tumbling) s = "tumble";
    else if (p.sleeping || p.incapacitated) s = "sleep";
    else if (!b.grounded) s = b.vy < 0 ? "jump" : "fall";
    else if (this.reactionClip) s = "react";
    else if (b.dir !== 0 || Math.abs(b.vx) > 20 * b.k) s = b.running ? "run" : "walk";
    else if (this.restTimer > 0) s = "rest";
    else s = "idle";

    const clip = this.clipFor(s);
    this.anim.play(clip, { transition: s === "walk" || s === "run" || s === "idle" ? "frame" : "immediate", speed: this.clipSpeed(s) });
    if (s !== this.state) {
      this.state = s;
      for (const l of this.listeners.state) l(s);
    }
  }

  private clipFor(s: PetState): string {
    const p = this.pres;
    switch (s) {
      case "dragged":
        return "dragged";
      case "tumble":
        return "tumble";
      case "sleep":
        return "sleep";
      case "jump":
        return "jump";
      case "fall":
        return "fall";
      case "react":
        return this.reactionClip ?? "idle";
      case "run":
        return p.limp > 0.3 ? "limp" : "run";
      case "walk":
        return p.limp > 0.3 ? "limp" : "walk";
      case "rest":
        return "sit";
      default:
        return p.idleClip;
    }
  }

  private clipSpeed(s: PetState) {
    if (s !== "walk" && s !== "run") return 1;
    // movement_handler: animation speed follows actual velocity (ANIM_MULT 0.945).
    const n = Math.min(1.5, Math.abs(this.body.vx) / Math.max(1, this.body.walkLimit));
    return (0.4 + n * 0.8) * 0.945;
  }

  private faceName(): string {
    const p = this.pres;
    const b = this.body;
    if (p.dead || p.sleeping || p.incapacitated) return "sleep";
    if (this.faceOverride) return this.faceOverride;
    if (this.shockStage === 1) return "panic";
    if (this.shockStage === 2) return "scared";
    if (this.shockStage === 3) return "sad";
    if (b.held) return "scared";
    if (this.state === "jump" || this.state === "fall") return "scared";
    if (this.blinkLeft > 0 && p.expression !== "tired") return "blink";
    return EXPRESSION_FACE[p.expression] ?? "normal";
  }

  // ------------------------------------------------------------ input

  private onTouch(t: TouchInput) {
    if (t.sprite !== this.bodySprite || !this.visible) return;
    const b = this.body;
    switch (t.kind) {
      case "tap":
        this.pet();
        break;
      case "longPress":
        // Always the menu: a long press must never throw the pet unexpectedly.
        // Without drag positions, "Play" in the menu tosses it instead.
        for (const l of this.listeners.menu) l();
        break;
      case "dragStart":
        if (t.x === undefined || t.y === undefined) return;
        b.held = true;
        b.tumbling = false;
        b.angle = 0;
        b.dir = 0;
        this.restTimer = 0;
        this.dragOffset = { x: b.x - t.x, y: b.y - t.y };
        this.dragTrack = [{ t: this.clock, x: t.x, y: t.y }];
        break;
      case "dragMove":
        if (!b.held || t.x === undefined || t.y === undefined) return;
        b.x = t.x + this.dragOffset.x;
        b.y = t.y + this.dragOffset.y;
        b.clampInto(this.world);
        this.dragTrack.push({ t: this.clock, x: t.x, y: t.y });
        if (this.dragTrack.length > 6) this.dragTrack.shift();
        break;
      case "dragEnd": {
        if (!b.held) return;
        let vx = t.vx;
        let vy = t.vy;
        if (vx === undefined || vy === undefined) {
          const a = this.dragTrack[0];
          const z = this.dragTrack[this.dragTrack.length - 1];
          const span = z && a ? z.t - a.t : 0;
          vx = span > 0 ? (z.x - a.x) / span : 0;
          vy = span > 0 ? (z.y - a.y) / span : 0;
        }
        b.release(vx, vy);
        if (b.tumbling) this.getUpTimer = -1;
        break;
      }
    }
  }

  /** "Play": pick up and toss. Also the stand-in for dragging without pan positions. */
  toss() {
    const b = this.body;
    if (b.held || this.pres.incapacitated) return;
    const dir = this.rng() < 0.5 ? -1 : 1;
    b.grounded = false;
    b.release(dir * 300 * b.k, -900 * b.k);
    this.setFace("scared", 1.5);
  }

  // ------------------------------------------------------------ drawing

  private computeWorld(bounds: Bounds): World {
    return {
      width: Math.max(this.cfg.size, bounds.width),
      floor: Math.max(this.cfg.size, bounds.height - this.cfg.floorOffset),
      obstacles: [],
    };
  }

  private onBounds(b: Bounds) {
    this.world = this.computeWorld(b);
    this.body.clampInto(this.world);
  }

  private draw() {
    const b = this.body;
    const size = this.cfg.size;
    if (b.dir !== 0) this.facing = b.dir;
    else if (Math.abs(b.vx) > 30 * b.k) this.facing = Math.sign(b.vx);

    const sqx = this.tween.value("squashX", 1);
    const sqy = this.tween.value("squashY", 1);
    const angle = b.tumbling ? b.angle : this.tween.value("getupAngle", 0);
    // Rotation and scale pivot on the frame centre (Android default pivot);
    // shift so the feet stay on the floor while squashing.
    const left = b.x - size / 2;
    const top = b.y - size + (size * (1 - sqy)) / 2;
    const opacity = this.cfg.opacity * (this.pres.dead ? 0.6 : 1);

    this.backend.update(this.bodySprite, {
      visible: true,
      frame: this.anim.frame,
      x: left,
      y: top,
      rotation: angle,
      scaleX: sqx * this.facing,
      scaleY: sqy,
      opacity,
    });

    const showFace = !b.tumbling && Math.abs(angle) < 1;
    const ds = size / (BODY_SIZE * this.sprites.scale);
    const anchor = this.sprites.faceAnchor[this.anim.frame] ?? { x: 0, y: 0 };
    const fw = FACE_W * this.sprites.scale * ds;
    const fh = FACE_H * this.sprites.scale * ds;
    let ax = anchor.x * ds + fw / 2 - size / 2; // face centre relative to body centre
    const ay = anchor.y * ds + fh / 2 - size / 2;
    if (this.facing < 0) ax = -ax;
    const cx = left + size / 2 + ax * sqx;
    const cy = top + size / 2 + ay * sqy;
    this.backend.update(this.faceSprite, {
      visible: showFace,
      frame: this.sprites.faceIndex(this.faceName()),
      x: cx - fw / 2,
      y: cy - fh / 2,
      rotation: 0,
      scaleX: sqx * this.facing,
      scaleY: sqy,
      opacity,
    });
  }
}
