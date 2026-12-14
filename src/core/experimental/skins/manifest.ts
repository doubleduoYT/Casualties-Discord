import { PART_IDS, type PartId } from "../limbs";

export const SKIN_LIMITS = Object.freeze({
  textures: 64, imageEdge: 1024, packagedBytes: 2_000_000, imageBytes: 512_000, decodedBytes: 8_000_000,
  variantsPerKind: 8, decorationsPerPart: 4, size: 2, offset: 1,
});
export type Facing = "left" | "right";
export interface Texture {
  readonly path: string;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  readonly byteLength: number;
}
export interface Image {
  readonly texture: string;
  /** Display dimensions in normalized body heights. */
  readonly width: number;
  readonly height: number;
  /** Texture UV pivot, top-left origin. */
  readonly pivotX: number;
  readonly pivotY: number;
}
export interface Appearance {
  readonly right: Image;
  /** Already faces left. The pivot is measured in this image's own UV space. */
  readonly left?: Image;
}
export interface Decoration {
  readonly id: string;
  readonly appearance: Appearance;
  /** Attachment relative to segment center in canonical model axes. */
  readonly x: number;
  readonly y: number;
  /** Local order relative to the base at zero, inside the segment's draw slot. */
  readonly layer: number;
}
export interface SkinPart {
  readonly base: Appearance;
  readonly expressions: Readonly<Record<string, Appearance>>;
  readonly conditions: Readonly<Record<string, Appearance>>;
  readonly decorations: readonly Decoration[];
}
export interface SemanticSkin {
  readonly version: 1;
  readonly textures: readonly Texture[];
  readonly parts: Readonly<Partial<Record<PartId, SkinPart>>>;
}

type Obj = Record<string, unknown>;
const identities = new Set<string>(PART_IDS);
const key = /^[a-z][a-z0-9_-]{0,31}$/;
function requireSkin(test: unknown, message: string): asserts test {
  if (!test) throw new RangeError(message);
}

function shape(value: unknown, allowed?: readonly string[]): Obj {
  requireSkin(value && typeof value === "object" && !Array.isArray(value), "Expected a skin object");
  const proto = Object.getPrototypeOf(value);
  requireSkin(proto === Object.prototype || proto === null, "Expected a plain skin object");
  const o = value as Obj;
  if (allowed) requireSkin(Object.keys(o).every(k => allowed.includes(k)), "Unknown skin property");
  return o;
}

function scalar(value: unknown, min: number, max: number): number {
  requireSkin(typeof value === "number" && Number.isFinite(value) && value >= min && value <= max, "Invalid skin number");
  return value;
}

function integer(value: unknown, min: number, max: number): number {
  const n = scalar(value, min, max);
  requireSkin(Number.isInteger(n), "Invalid skin integer");
  return n;
}

/** Lexical pack-relative paths only. The pack reader must reject links and verify containment. */
export function texturePath(value: unknown): string {
  requireSkin(typeof value === "string" && value.length <= 160 && value.endsWith(".png"), "Expected a pack-relative PNG path");
  const parts = value.split("/");
  requireSkin(parts.every(p => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(p)), "Invalid pack path");
  return value;
}

/** Validate parsed JSON and detach all data. Pixel metadata must also be checked by the pack reader. */
export function validateSkin(value: unknown): SemanticSkin {
  const root = shape(value, ["version", "textures", "parts"]);
  requireSkin(root.version === 1, "Unsupported skin version");
  requireSkin(Array.isArray(root.textures) && root.textures.length <= SKIN_LIMITS.textures, "Too many textures");
  const names = new Set<string>();
  let packed = 0, decoded = 0;
  const textures = Array.from(root.textures, value => {
    const t = shape(value, ["path", "pixelWidth", "pixelHeight", "byteLength"]);
    const path = texturePath(t.path);
    requireSkin(!names.has(path.toLowerCase()), "Duplicate texture path");
    names.add(path.toLowerCase());
    const pixelWidth = integer(t.pixelWidth, 1, SKIN_LIMITS.imageEdge);
    const pixelHeight = integer(t.pixelHeight, 1, SKIN_LIMITS.imageEdge);
    const byteLength = integer(t.byteLength, 1, SKIN_LIMITS.imageBytes);
    packed += byteLength;
    decoded += pixelWidth * pixelHeight * 4;
    requireSkin(packed <= SKIN_LIMITS.packagedBytes && decoded <= SKIN_LIMITS.decodedBytes, "Skin exceeds texture budget");
    return Object.freeze({ path, pixelWidth, pixelHeight, byteLength });
  });
  const paths = new Set(textures.map(t => t.path));
  function image(value: unknown): Image {
    const o = shape(value, ["texture", "width", "height", "pivotX", "pivotY"]);
    const texture = texturePath(o.texture);
    requireSkin(paths.has(texture), "Unknown texture");
    return Object.freeze({
      texture, width: scalar(o.width, 0.001, SKIN_LIMITS.size), height: scalar(o.height, 0.001, SKIN_LIMITS.size),
      pivotX: scalar(o.pivotX, 0, 1), pivotY: scalar(o.pivotY, 0, 1),
    });
  }
  function appearance(value: unknown): Appearance {
    const o = shape(value, ["right", "left"]);
    const right = image(o.right);
    return Object.freeze(o.left === undefined ? { right } : { right, left: image(o.left) });
  }
  function variants(value: unknown): Readonly<Record<string, Appearance>> {
    const entries = value === undefined ? [] : Object.entries(shape(value));
    requireSkin(entries.length <= SKIN_LIMITS.variantsPerKind, "Too many appearance variants");
    const result: Record<string, Appearance> = Object.create(null);
    for (const [id, v] of entries) {
      requireSkin(key.test(id), "Invalid variant ID");
      result[id] = appearance(v);
    }
    return Object.freeze(result);
  }
  const entries = Object.entries(shape(root.parts));
  requireSkin(entries.length <= PART_IDS.length, "Too many skin parts");
  const parts: Partial<Record<PartId, SkinPart>> = Object.create(null);
  for (const [id, input] of entries) {
    requireSkin(identities.has(id), "Unknown part ID");
    const o = shape(input, ["base", "expressions", "conditions", "decorations"]);
    const list = o.decorations ?? [];
    requireSkin(Array.isArray(list) && list.length <= SKIN_LIMITS.decorationsPerPart, "Too many decorations");
    const seen = new Set<string>();
    const decorations = Array.from(list, input => {
      const d = shape(input, ["id", "appearance", "x", "y", "layer"]);
      requireSkin(typeof d.id === "string" && key.test(d.id) && !seen.has(d.id), "Invalid decoration ID");
      seen.add(d.id);
      return Object.freeze({
        id: d.id, appearance: appearance(d.appearance), x: scalar(d.x, -SKIN_LIMITS.offset, SKIN_LIMITS.offset),
        y: scalar(d.y, -SKIN_LIMITS.offset, SKIN_LIMITS.offset), layer: integer(d.layer, -8, 8),
      });
    });
    decorations.sort((a, b) => a.layer - b.layer || (a.id < b.id ? -1 : 1));
    parts[id as PartId] = Object.freeze({
      base: appearance(o.base), expressions: variants(o.expressions), conditions: variants(o.conditions),
      decorations: Object.freeze(decorations),
    });
  }
  return Object.freeze({ version: 1, textures: Object.freeze(textures), parts: Object.freeze(parts) });
}

export class SkinSelection {
  private value: SemanticSkin | null = null;
  get current(): SemanticSkin | null { return this.value; }
  select(input: unknown): SemanticSkin {
    const next = validateSkin(input);
    this.value = next;
    return next;
  }
  /** The pack reader owns opening a verified, contained regular file without following links. */
  selectPack(input: unknown, inspect: (path: string) => Texture | null): SemanticSkin {
    const next = validateSkin(input);
    for (const expected of next.textures) {
      const actual = inspect(expected.path);
      requireSkin(actual && actual.path === expected.path && actual.pixelWidth === expected.pixelWidth
        && actual.pixelHeight === expected.pixelHeight && actual.byteLength === expected.byteLength,
      "Skin texture missing or metadata mismatch");
    }
    this.value = next;
    return next;
  }
  clear(): void { this.value = null; }
}

export function resolveAppearance(part: SkinPart, expression?: string, condition?: string): Appearance {
  return (condition ? part.conditions[condition] : undefined)
    ?? (expression ? part.expressions[expression] : undefined)
    ?? part.base;
}

export interface TextureTransform {
  texture: string;
  x: number; y: number; angle: number;
  width: number; height: number; mirror: boolean;
  left: number; right: number; bottom: number; top: number;
}

/** Project canonical center, angle and attachment into facing-relative Y-up coordinates. */
export function mapTexture(
  appearance: Appearance, facing: Facing, x: number, y: number, angle: number,
  out: TextureTransform, attachX = 0, attachY = 0,
): TextureTransform {
  scalar(x, -1_000, 1_000);
  scalar(y, -1_000, 1_000);
  scalar(angle, -1_000, 1_000);
  scalar(attachX, -SKIN_LIMITS.offset, SKIN_LIMITS.offset);
  scalar(attachY, -SKIN_LIMITS.offset, SKIN_LIMITS.offset);
  requireSkin(facing === "left" || facing === "right", "Invalid texture facing");
  const leftFacing = facing === "left";
  const art = (leftFacing ? appearance.left : undefined) ?? appearance.right;
  const mirror = leftFacing && !appearance.left;
  const sign = leftFacing ? -1 : 1;
  const cosine = Math.cos(angle), sine = Math.sin(angle);
  const attachWorldX = sign * (x + attachX * cosine - attachY * sine);
  const attachWorldY = y + attachX * sine + attachY * cosine;
  const pivot = mirror ? 1 - art.pivotX : art.pivotX;
  const offsetX = (0.5 - pivot) * art.width, offsetY = (art.pivotY - 0.5) * art.height;
  const facedSin = sign * sine;
  out.x = attachWorldX + offsetX * cosine - offsetY * facedSin;
  out.y = attachWorldY + offsetX * facedSin + offsetY * cosine;
  out.texture = art.texture;
  out.width = art.width;
  out.height = art.height;
  out.angle = sign * angle;
  out.mirror = mirror;
  const dx = (Math.abs(cosine) * art.width + Math.abs(sine) * art.height) * 0.5;
  const dy = (Math.abs(sine) * art.width + Math.abs(cosine) * art.height) * 0.5;
  out.left = out.x - dx;
  out.right = out.x + dx;
  out.bottom = out.y - dy;
  out.top = out.y + dy;
  return out;
}
