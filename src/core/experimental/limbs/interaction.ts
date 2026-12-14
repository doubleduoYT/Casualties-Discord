import { KinematicModel } from "./index";
import { CosmeticPhysics, MAX_LINEAR, MAX_POSITION, type PhysicsOptions, type RootVelocity } from "./physics";

const STRIDE = 3;
const DRAG_LIMIT = 16;
const RELEASE_WINDOW_SECONDS = 0.1;
const REST_VELOCITY = Object.freeze({ x: 0, y: 0, angle: 0 });

export type InteractionTransition = "settled" | "timed-out" | "recovered" | "numerical-reset";

/**
 * Headless interaction and scheduling for cosmetic physics. The presenter
 * decides whether to draw or publish a semantic snapshot.
 */
export class CosmeticInteraction {
  readonly #physics: CosmeticPhysics;
  readonly #initial: Float32Array;
  readonly #scratch: Float32Array;
  readonly #model: KinematicModel;
  readonly #floorY: number;
  #grabbed = false;
  #lastTime = 0;
  #lastX = 0;
  #lastY = 0;
  #minY = 0;
  #minX = -DRAG_LIMIT;
  #maxX = DRAG_LIMIT;
  #velocityX = 0;
  #velocityY = 0;

  constructor(model: KinematicModel, options: PhysicsOptions = {}) {
    this.#model = model;
    this.#physics = new CosmeticPhysics(model, options);
    this.#floorY = options.floorY ?? 0;
    this.#initial = this.#physics.readPose();
    this.#scratch = this.#initial.slice();
  }

  get mode() { return this.#physics.mode; }
  get settlement() { return this.#physics.settlement; }
  get grabbed() { return this.#grabbed; }
  get needsStep() { return this.mode === "recovering" || this.settlement === "moving"; }

  readPose(out: Float32Array): Float32Array { return this.#physics.readPose(out); }

  /** Caller-authored poses must clear the floor and any configured side walls. */
  setPose(pose: Float32Array, sampleSeconds?: number): boolean {
    return !this.#grabbed && this.#physics.setPosedPose(pose, sampleSeconds);
  }

  /** Timestamps use a monotonic clock in seconds. Drag distances are world-space offsets from grab. */
  beginGrab(now: number): boolean {
    if (this.mode !== "posed" || this.#grabbed || !Number.isFinite(now)) return false;
    this.#physics.readPose(this.#initial);
    let bottom = Infinity;
    for (let i = 0; i < this.#model.rig.parts.length; i++) {
      const offset = i * STRIDE;
      const { width, length } = this.#model.rig.parts[i];
      const a = this.#initial[offset + 2];
      const halfHeight = (Math.abs(Math.sin(a)) * width + Math.abs(Math.cos(a)) * length) * 0.5;
      bottom = Math.min(bottom, this.#initial[offset + 1] - halfHeight);
    }
    const limits = this.#physics.horizontalOffsetRange(this.#initial);
    this.#minX = limits ? Math.max(-DRAG_LIMIT, Math.min(0, limits[0])) : -DRAG_LIMIT;
    this.#maxX = limits ? Math.min(DRAG_LIMIT, Math.max(0, limits[1])) : DRAG_LIMIT;
    this.#minY = Math.max(-DRAG_LIMIT, Math.min(0, this.#floorY - bottom));
    this.#lastTime = now;
    this.#lastX = this.#lastY = this.#velocityX = this.#velocityY = 0;
    this.#grabbed = true;
    return true;
  }

  moveGrab(x: number, y: number, now: number): boolean {
    if (!this.#grabbed || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(now) || now <= this.#lastTime) return false;
    x = Math.max(this.#minX, Math.min(this.#maxX, x));
    y = Math.max(this.#minY, Math.min(DRAG_LIMIT, y));
    for (let i = 0; i < this.#scratch.length; i += STRIDE) {
      // Keep the submitted sample within the solver's supported position range.
      if (Math.abs(this.#initial[i] + x) > MAX_POSITION || Math.abs(this.#initial[i + 1] + y) > MAX_POSITION) return false;
      this.#scratch[i] = this.#initial[i] + x;
      this.#scratch[i + 1] = this.#initial[i + 1] + y;
      this.#scratch[i + 2] = this.#initial[i + 2];
    }
    if (!this.#physics.setPosedPose(this.#scratch)) return false;
    const elapsed = now - this.#lastTime;
    this.#velocityX = Math.max(-MAX_LINEAR, Math.min(MAX_LINEAR, (x - this.#lastX) / elapsed));
    this.#velocityY = Math.max(-MAX_LINEAR, Math.min(MAX_LINEAR, (y - this.#lastY) / elapsed));
    this.#lastTime = now;
    this.#lastX = x;
    this.#lastY = y;
    return true;
  }

  /** Equal timestamps reuse the most recent movement sample. */
  releaseGrab(now: number): boolean {
    if (!this.#grabbed || !Number.isFinite(now) || now < this.#lastTime) return false;
    const recent = now - this.#lastTime <= RELEASE_WINDOW_SECONDS;
    this.#grabbed = false;
    return this.launch(recent ? { x: this.#velocityX, y: this.#velocityY, angle: 0 } : REST_VELOCITY);
  }

  cancelGrab(): boolean {
    if (!this.#grabbed) return false;
    this.#grabbed = false;
    return this.#physics.setPosedPose(this.#initial);
  }

  launch(velocity: RootVelocity): boolean {
    if (this.#grabbed || this.mode !== "posed" || !this.#physics.enterRagdoll(velocity)) return false;
    this.#startEpisode();
    return true;
  }

  recover(allowTimeout = false): boolean {
    if (!this.#physics.recover(allowTimeout)) return false;
    this.#startEpisode();
    return true;
  }

  #startEpisode(): void {
    // Discard fractional debt from the preceding active episode. The
    // underlying solver leaves it intact for other callers.
    this.#physics.pause();
    this.#physics.resume();
  }

  /** A held or posed state uses no solver time. An inactive frame emits no transition. */
  advance(seconds: number): InteractionTransition | null {
    if (!this.needsStep) return null;
    this.#physics.advance(seconds);
    return this.#physics.lastHandoff
      ?? (this.settlement === "settled" || this.settlement === "timed-out" ? this.settlement : null);
  }
}
