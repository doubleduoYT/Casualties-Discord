import { SkeletalAnimator, type CharacterAction, type CharacterClip, type CharacterStance } from "./animation";
import { CosmeticInteraction, type InteractionTransition } from "./interaction";
import { POSE_STRIDE, type KinematicModel, type PartId } from "./index";
import type { PhysicsOptions, RootVelocity } from "./physics";

export interface PresentationPolicy {
  /** Continuous requires a host with verified in-place presentation. */
  mode: "discrete" | "continuous";
  hz?: number;
  reducedMotion?: boolean;
  batterySaving?: boolean;
}
export type CharacterFacing = "left" | "right";
export type CharacterPublication = InteractionTransition | "pose" | null;

/** Owns cosmetic time only. Callers own survival outcomes, host input and drawing. */
export class ArticulatedCharacter {
  private readonly animator: SkeletalAnimator;
  private interaction: CosmeticInteraction;
  private readonly sample: Float32Array;
  private readonly standingFallback: Float32Array;
  private blockedClip: CharacterClip | null = null;
  private readonly floorY: number;
  private bounds?: readonly [number, number];
  private readonly timeoutSteps?: number;
  private continuous = false;
  private period = 1 / 30;
  private pending = true;
  private interval = 0;
  private sampleAge = 0;
  private originX: number;
  private direction: CharacterFacing = "right";

  constructor(private readonly model: KinematicModel, options: PhysicsOptions = {}, policy: PresentationPolicy = { mode: "discrete" }) {
    this.animator = new SkeletalAnimator(model);
    this.interaction = new CosmeticInteraction(model, options);
    this.sample = new Float32Array(model.rig.parts.length * POSE_STRIDE);
    this.interaction.readPose(this.sample);
    this.originX = this.sample[0];
    this.standingFallback = this.sample.slice();
    this.floorY = options.floorY ?? 0;
    this.timeoutSteps = options.settleTimeoutSteps;
    this.bounds = options.boundsX && [options.boundsX[0], options.boundsX[1]];
    this.setPolicy(policy);
  }

  get mode() { return this.interaction.mode; }
  get settlement() { return this.interaction.settlement; }
  get facing(): CharacterFacing { return this.direction; }
  get clip() { return this.animator.current; }
  get needsTime() {
    return this.interaction.needsStep || (this.mode === "posed"
      && (this.interaction.grabbed ? this.continuous && this.pending : this.pending || this.animationNeedsTime));
  }
  get usingViewportFallback(): boolean { return this.blockedClip !== null; }
  private get animationNeedsTime(): boolean {
    return (this.blockedClip === null || this.animator.transient) && this.animator.needsTime;
  }
  readPose(out: Float32Array): Float32Array { return this.interaction.readPose(out); }

  /** Replace wall geometry between episodes. A caller may defer while a gesture or solve owns the pose. */
  setViewportBounds(boundsX?: readonly [number, number]): boolean {
    if (this.mode !== "posed" || this.interaction.grabbed) return false;
    const next = new CosmeticInteraction(this.model, {
      floorY: this.floorY, boundsX, settleTimeoutSteps: this.timeoutSteps,
    });
    this.interaction = next;
    this.bounds = boundsX && [boundsX[0], boundsX[1]];
    next.readPose(this.standingFallback);
    this.sample.set(this.standingFallback);
    this.blockedClip = null;
    this.originX = this.sample[0];
    this.interval = this.sampleAge = 0;
    this.pending = true;
    return true;
  }

  setPolicy(policy: PresentationPolicy): void {
    const hz = policy.hz ?? 30;
    if (!Number.isFinite(hz) || hz < 1 || hz > 60) throw new RangeError("Invalid presentation rate");
    this.continuous = policy.mode === "continuous" && !policy.reducedMotion;
    this.period = 1 / (policy.batterySaving ? Math.min(15, hz) : hz);
    this.animator.setHeldPose(!this.continuous);
    this.blockedClip = null;
    this.interval = 0;
    this.sampleAge = 0;
    this.pending = true;
  }

  setStance(stance: CharacterStance): boolean {
    const changed = this.animator.setStance(stance);
    if (changed) {
      this.pending = true;
      this.blockedClip = null;
    }
    return changed;
  }

  react(action: CharacterAction): boolean {
    if (this.mode !== "posed" || this.interaction.grabbed || !this.animator.react(action)) return false;
    this.pending = true;
    this.blockedClip = null;
    return true;
  }

  setHeadTarget(angle: number): boolean {
    if (!this.animator.setHeadTarget(angle)) return false;
    if (this.blockedClip === null) this.pending = true;
    return true;
  }

  /** Publish facing as metadata. Model-space physics and joint IDs never mirror in core. */
  setFacing(facing: CharacterFacing): boolean {
    if (facing !== "left" && facing !== "right") return false;
    if (facing === this.direction || this.mode !== "posed" || this.interaction.grabbed) return false;
    this.direction = facing;
    if (this.animator.current === "stand" || this.animator.current === "walk" || this.animator.current === "exhausted") {
      this.animator.react("turn");
    }
    this.blockedClip = null;
    this.pending = true;
    return true;
  }

  beginGrab(seconds: number, part?: PartId): boolean { return this.interaction.beginGrab(seconds, part); }
  interruptRecovery(): boolean { return this.interaction.interruptRecovery(); }
  moveGrab(x: number, y: number, seconds: number): boolean {
    const moved = this.interaction.moveGrab(x, y, seconds);
    if (moved && this.continuous) this.pending = true;
    return moved;
  }
  cancelGrab(): boolean {
    const cancelled = this.interaction.cancelGrab();
    this.pending ||= cancelled;
    return cancelled;
  }
  /** Clear elapsed-time carry at a host lifecycle boundary. */
  clearClock(): void {
    this.interaction.clearClock();
    this.interval = this.sampleAge = 0;
  }
  launch(velocity: RootVelocity): boolean { return this.interaction.launch(velocity); }
  releaseGrab(seconds: number): boolean { return this.interaction.releaseGrab(seconds); }
  recover(afterTimeout = false): boolean { return this.interaction.recover(afterTimeout); }

  /** One semantic or timed publication per call. Physics retains its own fixed 60 Hz clock. */
  advance(seconds: number): CharacterPublication {
    const dt = Number.isFinite(seconds) && seconds > 0 ? Math.min(1, seconds) : 0;
    if (this.interaction.needsStep) {
      const event = this.interaction.advance(dt);
      if (event) {
        this.interval = this.sampleAge = 0;
        if (event === "recovered" || event === "numerical-reset") {
          this.interaction.readPose(this.sample);
          this.originX = this.sample[0];
          this.standingFallback.set(this.sample);
          this.blockedClip = null;
          this.pending = this.animator.reconcileAfterPhysics();
        }
        return event;
      }
      if (!this.continuous) return null;
      this.interval += dt;
      if (this.interval < this.period) return null;
      this.interval %= this.period;
      return "pose";
    }
    if (this.mode !== "posed") return null;
    if (this.interaction.grabbed) {
      if (!this.continuous || !this.pending) return null;
      this.interval += dt;
      if (this.interval < this.period) return null;
      this.interval %= this.period;
      this.pending = false;
      return "pose";
    }
    if (!this.pending && !this.animationNeedsTime) return null;
    const previousClip = this.animator.current;
    this.interval += dt;
    this.sampleAge += dt;
    const changed = this.animator.advance(dt);
    if (this.blockedClip && previousClip === this.animator.current) return null;
    if (this.blockedClip) {
      this.blockedClip = null;
      this.pending = true;
    }
    if (changed && !this.animator.needsTime) this.pending = true;
    if (!this.pending && (!changed || (this.continuous && this.interval < this.period))) return null;
    this.animator.sample(this.sample, this.originX, this.floorY);
    this.containSample();
    const sampleTime = this.sampleAge;
    this.interval = this.pending ? 0 : this.interval % this.period;
    this.pending = false;
    this.sampleAge = 0;
    const timed = this.continuous && sampleTime >= 0.001 && sampleTime <= 1;
    if (!this.interaction.setPose(this.sample, timed ? sampleTime : undefined)) {
      this.blockedClip = this.animator.current;
      // This pose was captured from the same solver and viewport.
      if (!this.interaction.setPose(this.standingFallback)) throw new Error("Invalid internal standing fallback");
    }
    return "pose";
  }

  private containSample(): void {
    if (!this.bounds) return;
    let left = Infinity, right = -Infinity;
    for (let i = 0; i < this.model.rig.parts.length; i++) {
      const { width, length } = this.model.rig.parts[i];
      const j = i * POSE_STRIDE, a = this.sample[j + 2];
      const radius = (Math.abs(Math.cos(a)) * width + Math.abs(Math.sin(a)) * length) * 0.5;
      left = Math.min(left, this.sample[j] - radius);
      right = Math.max(right, this.sample[j] + radius);
    }
    const [min, max] = this.bounds;
    const offset = Math.max(min - left, Math.min(0, max - right));
    for (let i = 0; i < this.sample.length; i += POSE_STRIDE) this.sample[i] += offset;
  }
}
