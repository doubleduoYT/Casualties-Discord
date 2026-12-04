/**
 * Lightweight 2D body physics for the pet.
 *
 * Behaviour constants are ported from DeskSaw (MIT, (c) 2026 dee-dee-catorce),
 * Scripts/impo/movement_handler.gd "smooth movement" and project.godot gravity.
 * DeskSaw's units are desktop pixels for a pet roughly 120 px tall; here every
 * distance is scaled by `k = bodyHeight / 120`, mirroring DeskSaw's `_sizeK()`.
 * DeskSaw's multi-limb Rapier ragdoll is replaced by a single AABB with a
 * "tumbling" flag, which is what a phone can afford every frame.
 */

export const DESKSAW = {
  GRAVITY: 1400, // project.godot 2d/default_gravity
  MAX_SPEED: 240, // movement_handler.maxspeed
  MAX_SPEED_MULT: 10, // maxspeedMult (velocity clamp)
  WALK_MULT: 1.6,
  ACCEL: 2600,
  AIR_ACCEL: 900,
  SLOWDOWN: 0.18, // per 60 Hz physics step
  JUMP_POWER: -600,
  JUMP_MULT: 1.22,
  JUMP_COOLDOWN: 4,
  COYOTE_TIME: 0.11,
  RAGDOLL_SPEED: 2075,
  LAND_MIN: 150,
  LAND_CROUCH: 0.05,
  LAND_CROUCH_MAX: 55,
  REFERENCE_HEIGHT: 120,
} as const;

/** Run is not in DeskSaw; it is walking with a higher cap. */
export const RUN_FACTOR = 1.75;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface World {
  width: number;
  /** Y of the floor (the pet's feet rest here). */
  floor: number;
  /** Extra static colliders (solid from above and the sides). */
  obstacles: readonly Rect[];
}

export interface LandingInfo {
  speed: number;
  /** DeskSaw landing crouch in output units (0 when below LAND_MIN). */
  crouch: number;
}

export class PetBody {
  /** Bottom-centre position. */
  x = 0;
  y = 0;
  vx = 0;
  vy = 0;
  w: number;
  h: number;
  grounded = false;
  tumbling = false;
  held = false;
  /** Degrees, used while tumbling. */
  angle = 0;
  spin = 0;
  /** -1 left, 0 stop, 1 right. */
  dir = 0;
  running = false;
  /** 0..1 slows walking (limp). */
  limp = 0;
  private sinceGrounded = 0;
  private jumpTimer = 0;
  private acc = 0;
  /** Set during a step when the body landed; read by the controller. */
  lastLanding: LandingInfo | null = null;
  /** Largest wall/floor impact speed during the last `step`. */
  lastImpact = 0;

  constructor(w: number, h: number) {
    this.w = w;
    this.h = h;
  }

  get k() {
    return Math.max(0.05, this.h / DESKSAW.REFERENCE_HEIGHT);
  }

  get walkLimit() {
    const base = DESKSAW.MAX_SPEED * DESKSAW.WALK_MULT * this.k * (this.running ? RUN_FACTOR : 1);
    return base * (1 - 0.6 * this.limp);
  }

  get rect(): Rect {
    return { x: this.x - this.w / 2, y: this.y - this.h, w: this.w, h: this.h };
  }

  /** DeskSaw jump(): only on the floor or within coyote time, with cooldown. */
  jump(): boolean {
    if (this.held || this.tumbling) return false;
    const onFloor = this.grounded || this.sinceGrounded <= DESKSAW.COYOTE_TIME;
    if (!onFloor || this.jumpTimer > 0) return false;
    this.vy = DESKSAW.JUMP_POWER * DESKSAW.JUMP_MULT * Math.sqrt(this.k);
    this.jumpTimer = DESKSAW.JUMP_COOLDOWN;
    this.sinceGrounded = DESKSAW.COYOTE_TIME + 1;
    this.grounded = false;
    return true;
  }

  /** Releases a held body with a throw velocity (clamped like DeskSaw). */
  release(vx: number, vy: number) {
    const cap = DESKSAW.MAX_SPEED * DESKSAW.MAX_SPEED_MULT * this.k;
    this.held = false;
    this.vx = Math.max(-cap, Math.min(cap, vx));
    this.vy = Math.max(-cap, Math.min(cap, vy));
    this.grounded = false;
    if (Math.hypot(this.vx, this.vy) > this.walkLimit * 1.5) {
      this.tumbling = true;
      this.spin = this.vx * 0.6;
    }
  }

  /** Advances with fixed 60 Hz sub-steps; `dt` is real seconds. */
  step(dt: number, world: World) {
    this.lastLanding = null;
    this.lastImpact = 0;
    this.acc = Math.min(this.acc + dt, 0.25); // never simulate more than 15 steps
    const h = 1 / 60;
    while (this.acc >= h) {
      this.acc -= h;
      this.fixed(h, world);
    }
  }

  private fixed(h: number, world: World) {
    this.jumpTimer -= h;
    if (this.held) {
      this.vx = 0;
      this.vy = 0;
      this.grounded = false;
      return;
    }
    const k = this.k;
    const wasGrounded = this.grounded;

    // horizontal control (movement_handler._smoothPhysics)
    if (!this.tumbling) {
      const v = this.vx;
      const limit = this.walkLimit;
      let nv = v;
      if (this.dir !== 0 && (Math.sign(v) !== Math.sign(this.dir) || Math.abs(v) < limit)) {
        nv += this.dir * (this.grounded ? DESKSAW.ACCEL : DESKSAW.AIR_ACCEL) * k * h;
        if (Math.sign(nv) === Math.sign(this.dir) && Math.abs(nv) > limit) nv = this.dir * limit;
      }
      if (this.dir === 0 || Math.sign(nv) === -Math.sign(this.dir)) nv *= 1 - DESKSAW.SLOWDOWN * (this.grounded ? 1 : 0.5);
      if (this.grounded && Math.abs(nv) > limit * 1.05) nv = Math.sign(nv) * limit;
      this.vx = nv;
    } else if (this.grounded) {
      this.vx *= 1 - DESKSAW.SLOWDOWN * 0.5;
      this.spin *= 0.85;
    }

    this.vy += DESKSAW.GRAVITY * k * h;
    const cap = DESKSAW.MAX_SPEED * DESKSAW.MAX_SPEED_MULT * k;
    this.vx = Math.max(-cap, Math.min(cap, this.vx));
    this.vy = Math.max(-cap, Math.min(cap, this.vy));

    this.x += this.vx * h;
    this.y += this.vy * h;
    if (this.tumbling) this.angle = (this.angle + this.spin * h) % 360;

    this.grounded = false;
    this.collideWorld(world);
    for (const o of world.obstacles) this.collideRect(o);

    if (this.grounded && !wasGrounded) {
      const speed = this.landingSpeed;
      this.lastLanding = {
        speed,
        crouch: speed < DESKSAW.LAND_MIN * k ? 0 : Math.min(DESKSAW.LAND_CROUCH_MAX * k, speed * DESKSAW.LAND_CROUCH),
      };
    }
    this.sinceGrounded = this.grounded ? 0 : this.sinceGrounded + h;

    if (this.tumbling && this.grounded && Math.abs(this.vx) < 10 * k && Math.abs(this.spin) < 30) {
      this.spin = 0;
    }
  }

  private landingSpeed = 0;

  private collideWorld(world: World) {
    const half = this.w / 2;
    if (this.y >= world.floor) {
      this.landingSpeed = Math.max(0, this.vy);
      this.noteImpact(this.vy);
      this.y = world.floor;
      this.vy = this.tumbling && this.vy > 200 * this.k ? -this.vy * 0.25 : 0;
      if (this.vy === 0) this.grounded = true;
    }
    if (this.y - this.h < 0) {
      this.noteImpact(-this.vy);
      this.y = this.h;
      if (this.vy < 0) this.vy = -this.vy * 0.2;
    }
    if (this.x - half < 0) {
      this.noteImpact(-this.vx);
      this.x = half;
      if (this.vx < 0) this.vx = this.tumbling ? -this.vx * 0.3 : 0;
    } else if (this.x + half > world.width) {
      this.noteImpact(this.vx);
      this.x = world.width - half;
      if (this.vx > 0) this.vx = this.tumbling ? -this.vx * 0.3 : 0;
    }
  }

  /** Resolves overlap with a static rectangle along the shallowest axis. */
  private collideRect(o: Rect) {
    const r = this.rect;
    const ox = Math.min(r.x + r.w, o.x + o.w) - Math.max(r.x, o.x);
    const oy = Math.min(r.y + r.h, o.y + o.h) - Math.max(r.y, o.y);
    if (ox <= 0 || oy <= 0) return;
    if (oy < ox) {
      if (r.y + r.h / 2 < o.y + o.h / 2) {
        this.landingSpeed = Math.max(0, this.vy);
        this.noteImpact(this.vy);
        this.y = o.y;
        if (this.vy > 0) this.vy = 0;
        this.grounded = true;
      } else {
        this.y = o.y + o.h + this.h;
        if (this.vy < 0) this.vy = 0;
      }
    } else {
      this.noteImpact(Math.abs(this.vx));
      this.x += r.x + r.w / 2 < o.x + o.w / 2 ? -ox : ox;
      this.vx = 0;
    }
  }

  private noteImpact(speed: number) {
    if (speed > this.lastImpact) this.lastImpact = speed;
  }

  /** Impact on the DeskSaw ragdoll scale (1 = RAGDOLL_SPEED). */
  impactSeverity(): number {
    return this.lastImpact / (DESKSAW.RAGDOLL_SPEED * this.k);
  }

  clampInto(world: World) {
    const half = this.w / 2;
    this.x = Math.max(half, Math.min(world.width - half, this.x));
    this.y = Math.min(world.floor, Math.max(this.h, this.y));
  }

  /** Is the point inside the body (with a touch margin)? */
  hit(px: number, py: number, margin = 6): boolean {
    const r = this.rect;
    return px >= r.x - margin && px <= r.x + r.w + margin && py >= r.y - margin && py <= r.y + r.h + margin;
  }
}
