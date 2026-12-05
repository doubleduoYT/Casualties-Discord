/** Experimental headless pose model. Coordinates are Y-up, in body-height units and radians. */
export const PART_IDS = Object.freeze([
  "lowerTorso", "upperTorso", "head", "tail",
  "leftUpperArm", "leftForearm", "rightUpperArm", "rightForearm",
  "leftThigh", "leftShin", "leftFoot", "rightThigh", "rightShin", "rightFoot",
  "leftHand", "rightHand",
] as const);

export type PartId = typeof PART_IDS[number];
export type Vec2 = readonly [x: number, y: number];
export interface JointDefinition {
  readonly parent: PartId;
  readonly parentAnchor: Vec2;
  readonly childAnchor: Vec2;
  readonly restAngle: number;
  /** Bounds on the requested angle offset from rest, inclusive. */
  readonly minAngle: number;
  readonly maxAngle: number;
}
export interface PartDefinition {
  readonly id: PartId;
  /** Local Y and X extents, respectively, in normalized body-height units. */
  readonly length: number;
  readonly width: number;
  readonly joint: JointDefinition | null;
}
export interface Rig {
  /** Stable parent-first order. Each part occupies three floats at index * POSE_STRIDE. */
  readonly parts: readonly PartDefinition[];
}
export type JointAngles = Readonly<Partial<Record<PartId, number>>>;
export interface RootTransform { readonly x: number; readonly y: number; readonly angle: number }
export const POSE_STRIDE = 3;

const MAX_COORDINATE = 1_000;
const TAU = 2 * Math.PI;
const known = new Set<string>(PART_IDS);

function checked(value: number, limit: number, label: string): number {
  if (!Number.isFinite(value) || Math.abs(value) > limit) throw new RangeError(`Invalid ${label}`);
  return value;
}

function extent(value: number, label: string): number {
  if (checked(value, 1, label) <= 0) throw new RangeError(`Invalid ${label}`);
  return value;
}

function anchor(value: Vec2): Vec2 {
  if (!Array.isArray(value) || value.length !== 2) throw new RangeError("Invalid joint anchor");
  return Object.freeze([checked(value[0], 1, "anchor x"), checked(value[1], 1, "anchor y")] as const);
}

/** Validate and detach a rig, preserving canonical sibling order independently of input order. */
export function createRig(definitions: readonly PartDefinition[]): Rig {
  const byId = new Map<PartId, PartDefinition>();
  for (const part of definitions) {
    if (!known.has(part.id) || byId.has(part.id)) throw new RangeError(`Invalid or duplicate part: ${part.id}`);
    const j = part.joint;
    if (part.id === "lowerTorso" ? j !== null : !j) throw new RangeError("Expected exactly one lowerTorso root");
    let joint: JointDefinition | null = null;
    if (j) {
      const minAngle = checked(j.minAngle, Math.PI, "joint minimum");
      const maxAngle = checked(j.maxAngle, Math.PI, "joint maximum");
      if (minAngle > 0 || maxAngle < 0) throw new RangeError("Joint limits must contain the rest pose");
      joint = Object.freeze({
        parent: j.parent, parentAnchor: anchor(j.parentAnchor), childAnchor: anchor(j.childAnchor),
        restAngle: checked(j.restAngle, Math.PI, "joint rest angle"), minAngle, maxAngle,
      });
    }
    byId.set(part.id, Object.freeze({
      id: part.id, joint, length: extent(part.length, "part length"), width: extent(part.width, "part width"),
    }));
  }
  if (!byId.has("lowerTorso")) throw new RangeError("Missing lowerTorso root");

  const parts: PartDefinition[] = [];
  const visiting = new Set<PartId>();
  const sorted = new Set<PartId>();
  function visit(id: PartId) {
    if (sorted.has(id)) return;
    if (visiting.has(id)) throw new RangeError(`Joint cycle: ${id}`);
    const part = byId.get(id);
    if (!part) throw new RangeError(`Missing joint parent: ${id}`);
    visiting.add(id);
    if (part.joint) visit(part.joint.parent);
    visiting.delete(id);
    sorted.add(id);
    parts.push(part);
  }
  for (const id of PART_IDS) if (byId.has(id)) visit(id);
  return Object.freeze({ parts: Object.freeze(parts) });
}

function segment(
  id: PartId, length: number, width: number, parent: PartId, parentAnchor: Vec2,
  childAnchor: Vec2, minAngle: number, maxAngle: number,
): PartDefinition {
  return { id, length, width, joint: { parent, parentAnchor, childAnchor, restAngle: 0, minAngle, maxAngle } };
}

/** Original placeholder dimensions, anchors and joint limits. */
export const anatomicalRig = createRig([
  { id: "lowerTorso", length: 0.16, width: 0.17, joint: null },
  segment("upperTorso", 0.20, 0.21, "lowerTorso", [0, 0.08], [0, -0.09], -0.35, 0.35),
  segment("head", 0.16, 0.16, "upperTorso", [0, 0.1], [0, -0.05], -0.7, 0.7),
  segment("tail", 0.045, 0.22, "lowerTorso", [-0.07, -0.025], [0.1, 0], -1.05, 1.05),
  segment("leftUpperArm", 0.135, 0.055, "upperTorso", [-0.085, 0.075], [0, 0.065], -1.8, 1.8),
  segment("leftForearm", 0.125, 0.048, "leftUpperArm", [0, -0.065], [0, 0.06], -0.15, 2.2),
  segment("rightUpperArm", 0.135, 0.055, "upperTorso", [0.085, 0.075], [0, 0.065], -1.8, 1.8),
  segment("rightForearm", 0.125, 0.048, "rightUpperArm", [0, -0.065], [0, 0.06], -2.2, 0.15),
  segment("leftThigh", 0.18, 0.082, "lowerTorso", [-0.052, -0.06], [0, 0.085], -1.45, 1.55),
  segment("leftShin", 0.18, 0.058, "leftThigh", [0, -0.085], [0, 0.085], -2.25, 0.12),
  segment("leftFoot", 0.055, 0.105, "leftShin", [0, -0.085], [-0.025, 0.015], -0.65, 0.8),
  segment("rightThigh", 0.18, 0.082, "lowerTorso", [0.052, -0.06], [0, 0.085], -1.55, 1.45),
  segment("rightShin", 0.18, 0.058, "rightThigh", [0, -0.085], [0, 0.085], -0.12, 2.25),
  segment("rightFoot", 0.055, 0.105, "rightShin", [0, -0.085], [0.025, 0.015], -0.8, 0.65),
  // Hands append to the solve order, retaining existing full-rig part offsets.
  segment("leftHand", 0.065, 0.052, "leftForearm", [0, -0.06], [0, 0.025], -0.42, 0.55),
  segment("rightHand", 0.065, 0.052, "rightForearm", [0, -0.06], [0, 0.025], -0.55, 0.42),
]);

const ROOT: RootTransform = Object.freeze({ x: 0, y: 0, angle: 0 });
type Preset = Readonly<{ root: RootTransform; angles: JointAngles }>;
function preset(root: RootTransform, angles: JointAngles): Preset {
  return Object.freeze({ root: Object.freeze(root), angles: Object.freeze(angles) });
}
export const POSES = Object.freeze({
  stand: preset(ROOT, {}),
  rest: preset({ x: 0, y: -0.12, angle: 0 }, {
    upperTorso: -0.18, head: 0.16, leftThigh: 1.2, leftShin: -1.6, rightThigh: -1.2, rightShin: 1.6,
  }),
  sleep: preset({ x: 0, y: -0.3, angle: -Math.PI / 2 }, {
    upperTorso: 0.28, head: 0.42, tail: -0.65, leftUpperArm: 0.5, leftForearm: 1.05,
    rightUpperArm: -0.5, rightForearm: -1.05, leftHand: 0.18, rightHand: -0.18,
    leftThigh: 1.1, leftShin: -1.65, rightThigh: -1.05, rightShin: 1.6,
  }),
});

export type PoseName = keyof typeof POSES;

/** Compiles the hierarchy once. Reuse a caller-owned buffer for allocation-free solves. */
export class KinematicModel {
  readonly rig: Rig;
  private readonly parentIndices: readonly number[];

  constructor(definitions: readonly PartDefinition[] = anatomicalRig.parts) {
    this.rig = createRig(definitions);
    const indices = new Map(this.rig.parts.map(({ id }, index) => [id, index]));
    this.parentIndices = this.rig.parts.map(({ joint }) => joint ? indices.get(joint.parent)! * POSE_STRIDE : -1);
  }

  forward(angles: JointAngles = {}, root: RootTransform = ROOT, out = new Float32Array(this.rig.parts.length * POSE_STRIDE)): Float32Array {
    const { parts } = this.rig;
    if (out.length !== parts.length * POSE_STRIDE) throw new RangeError("Invalid pose buffer size");
    const rootX = checked(root.x, MAX_COORDINATE, "root x");
    const rootY = checked(root.y, MAX_COORDINATE, "root y");
    const rootAngle = checked(root.angle, TAU, "root angle");
    for (const { id } of parts) {
      const angle = requestedAngle(angles, id);
      if (!Number.isFinite(angle)) throw new RangeError(`Invalid joint angle: ${id}`);
    }
    for (let index = 0; index < parts.length; index++) {
      const { id, joint } = parts[index];
      const offset = index * POSE_STRIDE;
      if (!joint) {
        out[offset] = rootX;
        out[offset + 1] = rootY;
        out[offset + 2] = rootAngle;
        continue;
      }

      const parent = this.parentIndices[index];
      const parentAngle = out[parent + 2];
      const local = Math.max(joint.minAngle, Math.min(joint.maxAngle, requestedAngle(angles, id)));
      const angle = parentAngle + joint.restAngle + local;
      const parentCos = Math.cos(parentAngle);
      const parentSin = Math.sin(parentAngle);
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const [ax, ay] = joint.parentAnchor;
      const [bx, by] = joint.childAnchor;
      out[offset] = out[parent] + ax * parentCos - ay * parentSin - (bx * cos - by * sin);
      out[offset + 1] = out[parent + 1] + ax * parentSin + ay * parentCos - (bx * sin + by * cos);
      out[offset + 2] = angle;
    }
    return out;
  }

  pose(name: PoseName, out?: Float32Array): Float32Array {
    if (!Object.prototype.hasOwnProperty.call(POSES, name)) throw new RangeError("Unknown pose");
    const predefined = POSES[name];
    return this.forward(predefined.angles, predefined.root, out);
  }
}

function requestedAngle(angles: JointAngles, id: PartId): number {
  return Object.prototype.hasOwnProperty.call(angles, id) ? angles[id]! : 0;
}
