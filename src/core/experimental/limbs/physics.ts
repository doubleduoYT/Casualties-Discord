import type { KinematicModel, Vec2 } from "./index";

const STRIDE = 3;
export const PHYSICS_HZ = 60;
export const MAX_SUBSTEPS = 4;
const DT = 1 / PHYSICS_HZ;
const MICROS = 1_000_000;
const ITERATIONS = 4;
export const MAX_POSITION = 512;
export const MAX_LINEAR = 10;
export const MAX_ANGULAR = 18;
const GRAVITY = 5.5;
const LINEAR_DAMPING = 0.98;
const ANGULAR_DAMPING = 0.96;
const GROUND_FRICTION = 0.40;
const SETTLE_STEPS = 24;
const RECOVERY_STEPS = 39;
const JOINT_TOLERANCE = 0.018;
// Quiet supported poses can retain a small angular residual after floor projection.
const ANGLE_TOLERANCE = 0.06;
const CONTACT_SLOP = 0.001;
const POSITION_SLOP = 0.00004;
const TAU = 2 * Math.PI;

export type PhysicsMode = "posed" | "ragdoll" | "recovering";
export type PhysicsHandoff = "recovered" | "numerical-reset";
export type Settlement = "inactive" | "moving" | "settled" | "timed-out";
export interface PhysicsOptions {
  floorY?: number;
  /** Optional side walls in absolute model-space units. */
  boundsX?: readonly [min: number, max: number];
  /** Maximum active ragdoll ticks before holding the pose with timed-out status. */
  settleTimeoutSteps?: number;
}
export interface RootVelocity { readonly x: number; readonly y: number; readonly angle: number }
interface Joint {
  parent: number;
  child: number;
  parentAnchor: Vec2;
  childAnchor: Vec2;
  restAngle: number;
  minAngle: number;
  maxAngle: number;
}

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const wrap = (angle: number) => angle - TAU * Math.floor((angle + Math.PI) / TAU);
const bounded = (v: number, max: number) => Number.isFinite(v) && Math.abs(v) <= max;

export class CosmeticPhysics {
  private readonly joints: Joint[];
  private readonly floorY: number;
  private readonly boundsX?: readonly [number, number];
  private readonly wallOffsets: [number, number] = [0, 0];
  private readonly timeoutSteps: number;
  private readonly halfWidths: Float64Array;
  private readonly halfLengths: Float64Array;
  private readonly inverseMass: Float64Array;
  private readonly inverseInertia: Float64Array;
  private readonly pose: Float64Array;
  private readonly previous: Float64Array;
  private readonly velocity: Float64Array;
  private readonly contacts: Uint8Array;
  private readonly stand: Float32Array;
  private readonly recoveryStart: Float64Array;
  /** Parent-local anchor error and relative rotation at the capture point. */
  private readonly recoveryLocal: Float64Array;

  private modeValue: PhysicsMode = "posed";
  private settlementValue: Settlement = "inactive";
  private paused = false;
  private sampledVelocity = false;
  private hasPosedSample = false;
  private lastHandoffValue: PhysicsHandoff | null = null;
  private carry = 0;
  private ragdollSteps = 0;
  private quietSteps = 0;
  private recoveryStep = 0;
  private jointErrorValue = 0;
  private angleErrorValue = 0;
  private droppedStepsValue = 0;
  private resetsValue = 0;

  constructor(model: KinematicModel, options: PhysicsOptions = {}) {
    this.floorY = options.floorY ?? 0;
    if (options.boundsX !== undefined) {
      const [min, max] = options.boundsX;
      if (!bounded(min, MAX_POSITION) || !bounded(max, MAX_POSITION) || min >= max) {
        throw new RangeError("Invalid cosmetic wall bounds");
      }
      this.boundsX = [min, max];
    }
    this.timeoutSteps = options.settleTimeoutSteps ?? 720;
    if (!bounded(this.floorY, 64) || !Number.isInteger(this.timeoutSteps)
      || this.timeoutSteps < 1 || this.timeoutSteps > 3600) throw new RangeError("Invalid cosmetic physics options");

    const { parts } = model.rig;
    const size = parts.length * STRIDE;
    this.pose = new Float64Array(size);
    this.previous = new Float64Array(size);
    this.velocity = new Float64Array(size);
    this.stand = model.pose("stand");
    this.recoveryStart = new Float64Array(size);
    this.recoveryLocal = new Float64Array(size);
    this.contacts = new Uint8Array(parts.length);
    this.halfWidths = Float64Array.from(parts, part => part.width / 2);
    this.halfLengths = Float64Array.from(parts, part => part.length / 2);
    // Original equal-density approximation with small-part inertia floors.
    this.inverseMass = Float64Array.from(parts, part => 1 / Math.max(0.035, 4 * part.width * part.length));
    this.inverseInertia = Float64Array.from(parts, (part, i) =>
      this.inverseMass[i] / Math.max(0.012, (part.width ** 2 + part.length ** 2) / 12));
    const indices = new Map(parts.map((part, index) => [part.id, index * STRIDE]));
    this.joints = [];
    for (const [index, part] of parts.entries()) {
      const joint = part.joint;
      if (joint) this.joints.push({ ...joint, parent: indices.get(joint.parent)!, child: index * STRIDE });
    }
    const standingLimits = this.horizontalOffsetRange(this.stand, this.wallOffsets);
    if (standingLimits && standingLimits[0] > standingLimits[1]) {
      throw new RangeError("Cosmetic wall span must fit the standing pose");
    }
    this.writeStandingPose(0);
  }

  get partCount(): number { return this.contacts.length; }
  get jointCount(): number { return this.joints.length; }
  get mode(): PhysicsMode { return this.modeValue; }
  get settlement(): Settlement { return this.settlementValue; }
  get jointError(): number { return this.jointErrorValue; }
  get angleError(): number { return this.angleErrorValue; }
  get droppedSteps(): number { return this.droppedStepsValue; }
  get numericalResets(): number { return this.resetsValue; }
  get lastHandoff(): PhysicsHandoff | null { return this.lastHandoffValue; }

  readPose(out: Float32Array = new Float32Array(this.pose.length)): Float32Array {
    if (out.length !== this.pose.length) throw new RangeError("Invalid pose buffer size");
    out.set(this.pose);
    return out;
  }

  readVelocity(out: Float32Array = new Float32Array(this.pose.length)): Float32Array {
    if (out.length !== this.pose.length) throw new RangeError("Invalid velocity buffer size");
    out.set(this.velocity);
    return out;
  }

  /** Limits on translating the complete rotated pose without crossing either wall. */
  horizontalOffsetRange(pose: ArrayLike<number>, out?: [number, number]): readonly [number, number] | null {
    if (!this.boundsX) return null;
    let left = Infinity, right = -Infinity;
    for (let i = 0; i < pose.length; i += STRIDE) {
      const angle = pose[i + 2], part = i / STRIDE;
      const halfWidth = Math.abs(Math.cos(angle)) * this.halfWidths[part]
        + Math.abs(Math.sin(angle)) * this.halfLengths[part];
      left = Math.min(left, pose[i] - halfWidth);
      right = Math.max(right, pose[i] + halfWidth);
    }
    const limits = out ?? [0, 0];
    limits[0] = this.boundsX[0] - left;
    limits[1] = this.boundsX[1] - right;
    return limits;
  }

  private shiftX(offset: number): void {
    for (let i = 0; i < this.pose.length; i += STRIDE) this.pose[i] += offset;
  }

  private projectWalls(): number {
    const limits = this.horizontalOffsetRange(this.pose, this.wallOffsets);
    if (!limits) return 0;
    if (limits[0] > limits[1]) return NaN;
    const offset = clamp(0, limits[0], limits[1]);
    if (offset) this.shiftX(offset);
    return offset;
  }

  /** Submit an absolute model-space pose. A positive sample interval enables per-part velocity transfer. */
  setPosedPose(next: Float32Array, sampleSeconds?: number): boolean {
    if (this.modeValue !== "posed") return false;
    if (next.length !== this.pose.length || (sampleSeconds !== undefined
      && (!Number.isFinite(sampleSeconds) || sampleSeconds < 0.001 || sampleSeconds > 1))) {
      throw new RangeError("Invalid posed sample");
    }
    for (const value of next) if (!bounded(value, MAX_POSITION)) throw new RangeError("Invalid posed sample");
    const limits = this.horizontalOffsetRange(next, this.wallOffsets);
    if (limits && (limits[0] > POSITION_SLOP || limits[1] < -POSITION_SLOP)) return false;
    if (sampleSeconds === undefined || !this.hasPosedSample || this.paused) {
      this.velocity.fill(0);
      this.sampledVelocity = false;
    } else {
      this.deriveVelocities(next, this.pose, 1 / sampleSeconds, false);
      this.sampledVelocity = true;
    }
    this.hasPosedSample = !this.paused;
    this.pose.set(next);
    return true;
  }

  /** Preserve the visible transforms exactly. Optional root motion seeds velocity when no samples exist. */
  enterRagdoll(fallback?: RootVelocity): boolean {
    if (this.modeValue === "ragdoll") return false;
    if (fallback && (!bounded(fallback.x, MAX_POSITION) || !bounded(fallback.y, MAX_POSITION)
      || !bounded(fallback.angle, MAX_POSITION))) throw new RangeError("Invalid root velocity");
    if (this.modeValue === "posed" && !this.sampledVelocity && fallback) {
      const spin = clamp(fallback.angle, -MAX_ANGULAR, MAX_ANGULAR);
      for (let i = 0; i < this.pose.length; i += STRIDE) {
        this.velocity[i] = clamp(fallback.x - spin * (this.pose[i + 1] - this.pose[1]), -MAX_LINEAR, MAX_LINEAR);
        this.velocity[i + 1] = clamp(fallback.y + spin * (this.pose[i] - this.pose[0]), -MAX_LINEAR, MAX_LINEAR);
        this.velocity[i + 2] = spin;
      }
    }
    this.lastHandoffValue = null;
    this.hasPosedSample = false;
    this.modeValue = "ragdoll";
    this.settlementValue = "moving";
    this.ragdollSteps = 0;
    this.quietSteps = 0;
    this.measureResiduals();
    return true;
  }

  /** Timeouts hold without claiming settlement. The caller must explicitly opt into recovery from one. */
  recover(allowTimeout = false): boolean {
    if (this.modeValue !== "ragdoll" || (this.settlementValue !== "settled"
      && !(allowTimeout && this.settlementValue === "timed-out"))) return false;
    this.recoveryStart.set(this.pose);
    for (const joint of this.joints) this.captureLocal(joint);
    this.recoveryStep = 0;
    this.modeValue = "recovering";
    this.settlementValue = "inactive";
    return true;
  }

  pause(): void {
    this.paused = true;
    this.carry = 0;
    if (this.modeValue === "posed") {
      this.sampledVelocity = false;
      this.hasPosedSample = false;
      this.velocity.fill(0);
    }
  }

  resume(): void { this.paused = false; }

  /** Advance in seconds. Quantize to microseconds, retain fractional debt and drop excess whole steps. */
  advance(seconds: number): number {
    if (this.paused || !Number.isFinite(seconds) || seconds <= 0) return 0;
    const micros = Math.round(Math.min(seconds, 1) * MICROS);
    const debt = this.carry + micros * PHYSICS_HZ;
    const whole = Math.floor(debt / MICROS);
    const count = Math.min(whole, MAX_SUBSTEPS);
    this.carry = debt % MICROS;
    this.droppedStepsValue += whole - count;
    for (let i = 0; i < count; i++) {
      if (this.modeValue === "ragdoll" && this.settlementValue === "moving") this.stepRagdoll();
      else if (this.modeValue === "recovering") this.stepRecovery();
    }
    return count;
  }

  private stepRagdoll() {
    this.previous.set(this.pose);
    this.contacts.fill(0);
    for (let i = 0; i < this.pose.length; i += STRIDE) {
      this.pose[i] += DT * this.velocity[i] * LINEAR_DAMPING;
      this.pose[i + 1] += DT * (this.velocity[i + 1] * LINEAR_DAMPING - GRAVITY * DT);
      this.pose[i + 2] = wrap(this.pose[i + 2] + DT * this.velocity[i + 2] * ANGULAR_DAMPING);
    }
    for (let pass = 0; pass < ITERATIONS; pass++) {
      for (let i = 0; i < this.joints.length; i++) {
        this.solveJoint(this.joints[pass % 2 === 0 ? i : this.joints.length - 1 - i]);
      }
      this.projectFloor();
    }
    const wallOffset = this.projectWalls();
    if (Number.isNaN(wallOffset)) return this.resetPose();
    this.deriveVelocities(this.pose, this.previous, PHYSICS_HZ, true);
    if (wallOffset) {
      for (let i = 0; i < this.velocity.length; i += STRIDE) {
        // Remove the outward component and damp motion parallel to the wall.
        if (wallOffset * this.velocity[i] < 0) this.velocity[i] = 0;
        this.velocity[i + 1] *= 1 - GROUND_FRICTION;
      }
    }
    if (!this.validateState()) return;
    this.measureResiduals();
    this.ragdollSteps++;
    const supported = this.contacts.includes(1);
    let quiet = supported && this.jointErrorValue <= JOINT_TOLERANCE && this.angleErrorValue <= ANGLE_TOLERANCE;
    for (let i = 0; quiet && i < this.velocity.length; i += STRIDE) {
      quiet = Math.hypot(this.velocity[i], this.velocity[i + 1]) < 0.22 && Math.abs(this.velocity[i + 2]) < 0.65;
    }
    this.quietSteps = quiet ? this.quietSteps + 1 : 0;
    if (this.quietSteps >= SETTLE_STEPS) this.hold("settled");
    else if (this.ragdollSteps >= this.timeoutSteps) this.hold("timed-out");
  }

  private hold(state: "settled" | "timed-out") {
    this.settlementValue = state;
    this.velocity.fill(0);
  }

  private deriveVelocities(next: ArrayLike<number>, previous: ArrayLike<number>, rate: number, floorContact: boolean) {
    for (let i = 0; i < this.pose.length; i += STRIDE) {
      const contact = floorContact && this.contacts[i / STRIDE] === 1;
      const vy = (next[i + 1] - previous[i + 1]) * rate;
      this.velocity[i] = clamp((next[i] - previous[i]) * rate * (contact ? 1 - GROUND_FRICTION : 1), -MAX_LINEAR, MAX_LINEAR);
      this.velocity[i + 1] = clamp(contact ? Math.max(0, vy) : vy, -MAX_LINEAR, MAX_LINEAR);
      this.velocity[i + 2] = clamp(wrap(next[i + 2] - previous[i + 2]) * rate * (contact ? 0.8 : 1), -MAX_ANGULAR, MAX_ANGULAR);
    }
  }

  private solveJoint(j: Joint) {
    const { parent: p, child: c } = j;
    const a = this.pose;
    const ip = this.inverseInertia[p / STRIDE], ic = this.inverseInertia[c / STRIDE];
    const angle = wrap(a[c + 2] - a[p + 2] - j.restAngle);
    const adjustment = clamp(angle - clamp(angle, j.minAngle, j.maxAngle), -0.3, 0.3) / (ip + ic);
    a[p + 2] += adjustment * ip;
    a[c + 2] -= adjustment * ic;

    const wp = this.inverseMass[p / STRIDE], wc = this.inverseMass[c / STRIDE];
    for (let axis = 0; axis < 2; axis++) {
      // The first axis changes both angles. Recompute for the second axis.
      const ps = Math.sin(a[p + 2]), pc = Math.cos(a[p + 2]);
      const cs = Math.sin(a[c + 2]), cc = Math.cos(a[c + 2]);
      const px = j.parentAnchor[0] * pc - j.parentAnchor[1] * ps;
      const py = j.parentAnchor[0] * ps + j.parentAnchor[1] * pc;
      const cx = j.childAnchor[0] * cc - j.childAnchor[1] * cs;
      const cy = j.childAnchor[0] * cs + j.childAnchor[1] * cc;
      const error = a[c + axis] - a[p + axis] + (axis === 0 ? cx - px : cy - py);
      const dp = axis === 0 ? -py : px;
      const dc = axis === 0 ? -cy : cx;
      const correction = clamp(error, -0.08, 0.08) * 0.85 / (wp + wc + ip * dp * dp + ic * dc * dc);
      a[p + axis] += correction * wp;
      a[c + axis] -= correction * wc;
      a[p + 2] += correction * ip * dp;
      a[c + 2] -= correction * ic * dc;
    }
  }

  private bottom(i: number): number {
    const angle = this.pose[i + 2], part = i / STRIDE;
    return this.pose[i + 1] - Math.abs(Math.sin(angle)) * this.halfWidths[part]
      - Math.abs(Math.cos(angle)) * this.halfLengths[part];
  }

  private projectFloor() {
    for (let i = 0; i < this.pose.length; i += STRIDE) {
      const gap = this.bottom(i) - this.floorY;
      const part = i / STRIDE;
      this.contacts[part] = gap <= CONTACT_SLOP ? 1 : 0;
      if (gap < 0) this.pose[i + 1] -= gap;
    }
  }

  private measureResiduals() {
    this.jointErrorValue = 0;
    this.angleErrorValue = 0;
    for (let i = 0; i < this.joints.length; i++) {
      const j = this.joints[i];
      const { parent: p, child: c } = j, a = this.pose;
      const pa = a[p + 2], ca = a[c + 2];
      const ps = Math.sin(pa), pc = Math.cos(pa), cs = Math.sin(ca), cc = Math.cos(ca);
      const dx = a[c] - a[p] + j.childAnchor[0] * cc - j.childAnchor[1] * cs
        - j.parentAnchor[0] * pc + j.parentAnchor[1] * ps;
      const dy = a[c + 1] - a[p + 1] + j.childAnchor[0] * cs + j.childAnchor[1] * cc
        - j.parentAnchor[0] * ps - j.parentAnchor[1] * pc;
      this.jointErrorValue = Math.max(this.jointErrorValue, Math.hypot(dx, dy));
      const relative = wrap(ca - pa - j.restAngle);
      this.angleErrorValue = Math.max(this.angleErrorValue, Math.abs(relative - clamp(relative, j.minAngle, j.maxAngle)));
    }
  }

  private captureLocal(j: Joint) {
    const { parent: p, child: c } = j, a = this.pose;
    const angle = wrap(a[c + 2] - a[p + 2]);
    const dx = a[c] - a[p], dy = a[c + 1] - a[p + 1];
    this.recoveryLocal[c] = dx * Math.cos(a[p + 2]) + dy * Math.sin(a[p + 2]) - j.parentAnchor[0]
      + j.childAnchor[0] * Math.cos(angle) - j.childAnchor[1] * Math.sin(angle);
    this.recoveryLocal[c + 1] = -dx * Math.sin(a[p + 2]) + dy * Math.cos(a[p + 2]) - j.parentAnchor[1]
      + j.childAnchor[0] * Math.sin(angle) + j.childAnchor[1] * Math.cos(angle);
    this.recoveryLocal[c + 2] = angle;
  }

  private stepRecovery() {
    const fraction = ++this.recoveryStep / RECOVERY_STEPS;
    const x = this.recoveryStart[0] - this.stand[0];
    if (fraction >= 1) {
      this.writeStandingPose(x);
      if (this.validateState()) this.lastHandoffValue = "recovered";
      return;
    }
    this.previous.set(this.pose);
    const t = fraction * fraction * (3 - 2 * fraction);
    const a = this.pose, start = this.recoveryStart;
    a[0] = start[0];
    a[1] = start[1] + (this.stand[1] + this.floorY - start[1]) * t;
    a[2] = start[2] + wrap(this.stand[2] - start[2]) * t;
    for (let index = 0; index < this.joints.length; index++) {
      const { child: c, parent: p, parentAnchor, childAnchor } = this.joints[index];
      const relative = this.recoveryLocal[c + 2];
      const local = relative + wrap(this.stand[c + 2] - this.stand[p + 2] - relative) * t;
      const pa = a[p + 2], ca = pa + local;
      const ax = parentAnchor[0] + this.recoveryLocal[c] * (1 - t);
      const ay = parentAnchor[1] + this.recoveryLocal[c + 1] * (1 - t);
      a[c] = a[p] + ax * Math.cos(pa) - ay * Math.sin(pa)
        - childAnchor[0] * Math.cos(ca) + childAnchor[1] * Math.sin(ca);
      a[c + 1] = a[p + 1] + ax * Math.sin(pa) + ay * Math.cos(pa)
        - childAnchor[0] * Math.sin(ca) - childAnchor[1] * Math.cos(ca);
      a[c + 2] = ca;
    }
    // Lift the entire recovery pose, preserving all local anchors.
    let lift = 0;
    for (let i = 0; i < a.length; i += STRIDE) lift = Math.max(lift, this.floorY - this.bottom(i));
    for (let i = 1; i < a.length; i += STRIDE) a[i] += lift;
    if (Number.isNaN(this.projectWalls())) return this.resetPose();
    this.deriveVelocities(a, this.previous, PHYSICS_HZ, false);
    if (this.validateState()) this.measureResiduals();
  }

  private validateState(): boolean {
    for (let i = 0; i < this.pose.length; i++) {
      if (!bounded(this.pose[i], MAX_POSITION)) {
        this.resetPose();
        return false;
      }
    }
    return true;
  }

  private resetPose(): void {
    this.resetsValue++;
    this.writeStandingPose(0);
    this.lastHandoffValue = "numerical-reset";
  }

  private writeStandingPose(x: number) {
    this.pose.set(this.stand);
    for (let i = 0; i < this.pose.length; i += STRIDE) {
      this.pose[i] += x;
      this.pose[i + 1] += this.floorY;
    }
    this.projectWalls();
    this.velocity.fill(0);
    this.sampledVelocity = false;
    this.hasPosedSample = false;
    this.modeValue = "posed";
    this.settlementValue = "inactive";
    this.measureResiduals();
  }
}
