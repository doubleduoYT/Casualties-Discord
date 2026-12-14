import { PART_IDS, POSES, POSE_STRIDE, type KinematicModel, type PartId } from "./index";

export type CharacterStance = "stand" | "sit" | "rest" | "sleep" | "walk" | "exhausted" | "incapacitated";
export type CharacterAction = "eat" | "drink" | "pet" | "pain" | "turn";
export type CharacterClip = CharacterStance | CharacterAction | "wake" | "rise";
type Angles = Partial<Record<PartId, number>>;
const TAU = Math.PI * 2;
const duration: Record<CharacterAction | "wake" | "rise", number> = { eat: 1.15, drink: 0.95, pet: 0.7, pain: 0.45, turn: 0.35, wake: 0.65, rise: 0.9 };
const heldPhase: Partial<Record<CharacterClip, number>> = { eat: 0.36, drink: 0.35, pet: 0.32, pain: 0.13, turn: 0.16, wake: 0.50, rise: 0.56, walk: 0.22 };

function smooth(x: number): number {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
}

/** Original cosmetic choreography. World motion is supplied by the caller. */
export class SkeletalAnimator {
  private stance: CharacterStance = "stand";
  private clip: CharacterClip = "stand";
  private elapsed = 0;
  private micros = 0;
  private blend = 0;
  private fromAngle = 0;
  private usingHeldPose = false;
  private lookTarget = 0;
  private lookFrom = 0;
  private lookMicros = 180_000;
  private readonly angles: Angles = {};
  private readonly from: Angles = {};
  private readonly root = { x: 0, y: 0, angle: 0 };

  constructor(private readonly model: KinematicModel) {}

  get current(): CharacterClip { return this.clip; }
  get transient(): boolean { return this.clip in duration; }

  /** Physics stood the rig up independently. Reconcile with the latest caller stance. */
  reconcileAfterPhysics(): boolean {
    const needsPose = this.stance !== "stand";
    this.clip = this.stance;
    this.elapsed = this.micros = this.blend = 0;
    return needsPose;
  }
  get needsTime(): boolean { return this.blend > 0 || this.clip in duration || (!this.usingHeldPose && this.clip !== "incapacitated"); }

  setHeadTarget(angle: number): boolean {
    if (!Number.isFinite(angle)) return false;
    const target = Math.max(-0.32, Math.min(0.32, angle));
    if (target === this.lookTarget) return false;
    this.lookFrom = this.lookAngle();
    this.lookTarget = target;
    this.lookMicros = 0;
    return true;
  }

  private lookAngle(): number {
    return this.usingHeldPose ? this.lookTarget
      : this.lookFrom + (this.lookTarget - this.lookFrom) * smooth(this.lookMicros / 180_000);
  }

  setStance(stance: CharacterStance): boolean {
    if (stance === this.stance) return false;
    const old = this.stance;
    this.stance = stance;
    const available = stance !== "sleep" && stance !== "incapacitated";
    this.enter(available && old === "incapacitated" ? "rise" : available && old === "sleep" ? "wake" : stance);
    return true;
  }

  react(action: CharacterAction): boolean {
    if (this.stance === "sleep" || this.stance === "incapacitated" || this.clip === "wake" || this.clip === "rise") return false;
    // Pain can interrupt a lower-priority reaction. Authoritative stance changes still win.
    if (this.transient && (action !== "pain" || this.clip === "pain")) return false;
    this.enter(action);
    return true;
  }

  setHeldPose(held: boolean): void {
    this.usingHeldPose = held;
    if (held) this.blend = 0;
  }

  /** Advances cosmetic time. Large deltas are capped; this is independent of physics stepping. */
  advance(seconds: number): boolean {
    if (!Number.isFinite(seconds) || seconds <= 0 || !this.needsTime) return false;
    const dt = Math.round(Math.min(seconds, 1) * 1_000_000);
    this.micros += dt;
    this.lookMicros = Math.min(180_000, this.lookMicros + dt);
    this.elapsed = this.micros / 1_000_000;
    this.blend = Math.max(0, this.blend - dt);
    const clip = this.clip;
    if (clip in duration) {
      const until = duration[clip as keyof typeof duration];
      if (this.elapsed >= until) {
        const remainder = this.micros - Math.round(until * 1_000_000);
        this.elapsed = until;
        this.enter(this.stance);
        this.micros = remainder;
        this.elapsed = remainder / 1_000_000;
        this.blend = Math.max(0, this.blend - remainder);
        return true;
      }
    }
    return !this.usingHeldPose;
  }

  sample(out: Float32Array, x = 0, floorY = 0): Float32Array {
    if (!Number.isFinite(floorY) || Math.abs(floorY) > 64) throw new RangeError("Invalid animation floor");
    this.evaluate();
    this.root.x = x;
    this.model.forward(this.angles, this.root, out);
    let bottom = Infinity;
    for (let i = 0; i < this.model.rig.parts.length; i++) {
      const p = this.model.rig.parts[i], j = i * POSE_STRIDE, a = out[j + 2];
      bottom = Math.min(bottom, out[j + 1] - (Math.abs(Math.cos(a)) * p.length + Math.abs(Math.sin(a)) * p.width) / 2);
    }
    const lift = floorY - bottom;
    for (let i = 1; i < out.length; i += POSE_STRIDE) out[i] += lift;
    return out;
  }

  private enter(clip: CharacterClip): void {
    this.evaluate();
    for (const id of PART_IDS) this.from[id] = this.angles[id];
    this.fromAngle = this.root.angle;
    this.clip = clip;
    this.micros = this.elapsed = 0;
    this.blend = this.usingHeldPose ? 0 : 180_000;
  }

  private evaluate(): void {
    const a = this.angles, clip = this.clip;
    const t = this.usingHeldPose ? heldPhase[clip] ?? 0 : this.elapsed;
    const preset = POSES[clip === "sleep" || clip === "wake" || clip === "incapacitated" || clip === "rise" ? "sleep"
      : clip === "sit" || clip === "rest" ? "rest" : "stand"];
    for (const id of PART_IDS) a[id] = preset.angles[id] ?? 0;
    let rootAngle = preset.root.angle;
    const breathe = Math.sin(TAU * (t % 3.6) / 3.6);
    switch (clip) {
      case "stand":
        a.head = 0.07 * Math.sin(TAU * (t % 5) / 5); a.upperTorso = 0.022 * breathe; a.tail = 0.07 * breathe;
        break;
      case "sit": a.upperTorso = 0.12 + 0.02 * breathe; a.head = -0.16; a.leftThigh = a.rightThigh = 0.89; a.leftShin = a.rightShin = -1.12; break;
      case "exhausted":
        a.upperTorso = -0.24; a.head = -0.20 + 0.025 * breathe; a.tail = -0.27;
        a.leftThigh = a.rightThigh = 0.18; a.leftShin = a.rightShin = -0.29;
        break;
      case "pain": {
        const flinch = Math.sin(Math.PI * Math.min(1, t / duration.pain));
        a.head = -0.33 * flinch; a.upperTorso = 0.18 * flinch;
        a.leftUpperArm = a.rightUpperArm = 0.32 * flinch;
        a.leftForearm = a.rightForearm = 0.78 * flinch;
        break;
      }
      case "turn": {
        const twist = Math.sin(Math.PI * Math.min(1, t / duration.turn));
        a.head = 0.15 * twist; a.upperTorso = -0.16 * twist; a.tail = -0.26 * twist;
        break;
      }
      case "rest": a.head = 0.17 + 0.03 * breathe; break;
      case "sleep": a.upperTorso = 0.20 + 0.018 * breathe; break;
      case "incapacitated":
      case "rise": {
        const strain = clip === "rise" ? 1 - smooth(t / duration.rise) : 1;
        rootAngle = -1.30;
        a.upperTorso = -0.17; a.head = -0.42; a.tail = 0.32;
        a.leftForearm = 0.10; a.rightForearm = 0.47;
        a.leftThigh = 0.21; a.rightThigh = 0.42; a.leftShin = -0.38; a.rightShin = -0.54;
        rootAngle *= strain;
        if (clip === "rise") for (const id of PART_IDS) a[id] = a[id]! * strain;
        break;
      }
      case "walk": {
        const stride = Math.sin(TAU * (t % 0.85) / 0.85);
        a.leftThigh = 0.50 * stride; a.rightThigh = -0.50 * stride;
        a.leftShin = -0.63 * Math.max(0, stride); a.rightShin = -0.63 * Math.max(0, -stride);
        a.leftUpperArm = -0.34 * stride; a.rightUpperArm = 0.34 * stride;
        a.leftForearm = a.rightForearm = 0.20;
        a.head = -0.055 * stride; a.tail = 0.22 * stride;
        break;
      }
      case "wake": {
        const rise = smooth(t / duration.wake);
        rootAngle *= 1 - rise;
        for (const id of PART_IDS) a[id] = a[id]! * (1 - rise);
        break;
      }
      case "eat":
      case "drink":
      case "pet": {
        const amplitude = Math.sin(Math.PI * Math.min(1, t / duration[clip]));
        if (clip === "pet") {
          a.head = 0.42 * amplitude; a.tail = 0.35 * amplitude * Math.sin(TAU * t * 4);
        } else {
          const sip = clip === "drink";
          a.head = amplitude * (sip ? 0.31 : -0.24 + 0.07 * Math.sin(TAU * t * 5));
          a.upperTorso = -0.18 * amplitude;
          a.rightUpperArm = (sip ? 1.10 : 0.92) * amplitude;
          a.rightForearm = 1.48 * amplitude;
          a.rightHand = 0.19 * amplitude;
        }
        break;
      }
    }
    if (!this.transient && clip !== "sleep" && clip !== "incapacitated") a.head = a.head! + this.lookAngle();
    if (this.blend > 0) {
      const weight = smooth(1 - this.blend / 180_000);
      rootAngle = this.fromAngle + (rootAngle - this.fromAngle) * weight;
      for (const id of PART_IDS) a[id] = this.from[id]! + (a[id]! - this.from[id]!) * weight;
    }
    this.root.angle = rootAngle;
  }
}
