import type { RenderBackend, SpriteId } from "../render/backend";
import type { SpriteSet } from "../sprites/library";
import type { MotionSettings } from "./tween";

interface Particle {
  sprite: SpriteId;
  active: boolean;
  frame: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  wobble: number;
}

/**
 * Floating reaction icons (hearts, Zzz, sweat, ...). A fixed pool of sprites
 * is created once and recycled; idle sprites stay hidden instead of being
 * unmounted, so reactions cost no node creation on the UI thread.
 */
export class EffectPool {
  private pool: Particle[] = [];

  constructor(
    private readonly backend: RenderBackend,
    private sprites: SpriteSet,
    private readonly motion: () => MotionSettings,
    readonly size = 6,
    layer = 30,
  ) {
    for (let i = 0; i < size; i++) {
      const sprite = backend.createSprite({ atlas: sprites.fx, layer, interactive: false, label: `pet.fx.${i}` });
      backend.update(sprite, { visible: false });
      this.pool.push({ sprite, active: false, frame: 0, x: 0, y: 0, vx: 0, vy: 0, age: 0, life: 1, wobble: 0 });
    }
  }

  setSprites(s: SpriteSet) {
    this.sprites = s;
    for (const p of this.pool) this.backend.setAtlas(p.sprite, s.fx);
  }

  get activeCount() {
    return this.pool.filter((p) => p.active).length;
  }

  /** Spawns `name` centred at (x, y). Returns false when the pool is full. */
  spawn(name: string, x: number, y: number, opts: { count?: number; spread?: number; life?: number } = {}): boolean {
    const count = opts.count ?? 1;
    const reduced = this.motion().reducedMotion;
    let spawned = false;
    for (let n = 0; n < count; n++) {
      const p = this.pool.find((q) => !q.active);
      if (!p) break;
      const spread = opts.spread ?? 10;
      p.active = true;
      p.frame = this.sprites.fxIndex(name);
      p.x = x - this.sprites.fx.frameWidth / 2 + (count > 1 ? (n - (count - 1) / 2) * spread : 0);
      p.y = y - this.sprites.fx.frameHeight / 2;
      p.vx = reduced ? 0 : (n - (count - 1) / 2) * 6;
      p.vy = reduced ? 0 : -28;
      p.age = 0;
      p.life = opts.life ?? 1.2;
      p.wobble = n * 1.7;
      spawned = true;
    }
    return spawned;
  }

  update(dt: number) {
    const speed = Math.max(0.05, this.motion().speed);
    const reduced = this.motion().reducedMotion;
    for (const p of this.pool) {
      if (!p.active) continue;
      p.age += dt * speed;
      if (p.age >= p.life) {
        p.active = false;
        this.backend.update(p.sprite, { visible: false });
        continue;
      }
      p.x += p.vx * dt * speed;
      p.y += p.vy * dt * speed;
      const t = p.age / p.life;
      this.backend.update(p.sprite, {
        visible: true,
        frame: p.frame,
        x: Math.round(p.x + (reduced ? 0 : Math.sin(p.age * 6 + p.wobble) * 2)),
        y: Math.round(p.y),
        opacity: t < 0.7 ? 1 : 1 - (t - 0.7) / 0.3,
      });
    }
  }

  clear() {
    for (const p of this.pool) {
      p.active = false;
      this.backend.update(p.sprite, { visible: false });
    }
  }

  dispose() {
    for (const p of this.pool) this.backend.destroySprite(p.sprite);
    this.pool = [];
  }
}
