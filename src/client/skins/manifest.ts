/**
 * Articulated skin packs (client side of the semantic skin design merged in
 * #49). Pure: no host, file system or network access. A pack is a manifest
 * (JSON text) plus a map of relative path → bytes, supplied by the caller.
 *
 * Import is TRANSACTIONAL: `loadSkinPack` validates the whole manifest, every
 * referenced file and every image (fully decoded, within budgets) before it
 * returns a skin. On any error it returns the errors and nothing else, so the
 * caller's current appearance is untouched.
 *
 * Coordinates follow the rig: a part's local frame has +X forward (the box
 * width) and +Y up (the box length). Textures are authored facing RIGHT; image
 * u runs along +X and image v runs DOWN (−Y). Facing left mirrors the texture
 * once, unless a separately authored `left` texture is given (used as is).
 *
 * Skins change appearance only. They never alter rig geometry, joints,
 * physics, survival state or saves.
 */
import { FACE_NAMES, type FaceName } from "../render/articulatedPoses";
import type { TextureRef } from "../render/limbArt";
import { checkSupported, decodePng, readPngHeader, SkinImageError } from "./pngDecode";

export const SKIN_FORMAT = "casualties-discord.skin";
export const SKIN_VERSION = 1;

/** Semantic part ids of the 16-part anatomical rig (LIMB-001). */
export const SKIN_PART_IDS = Object.freeze([
  "lowerTorso", "upperTorso", "head", "tail",
  "leftUpperArm", "leftForearm", "leftHand", "rightUpperArm", "rightForearm", "rightHand",
  "leftThigh", "leftShin", "leftFoot", "rightThigh", "rightShin", "rightFoot",
] as const);
export type SkinPartId = typeof SKIN_PART_IDS[number];

export const SKIN_LIMITS = Object.freeze({
  manifestChars: 16 * 1024,
  files: 64,
  fileBytes: 64 * 1024,
  totalBytes: 512 * 1024,
  /** Max width/height of one texture. */
  maxSide: 128,
  /** Decoded pixels across the whole pack (4 bytes each). */
  totalPixels: 128 * 1024,
  decorationsPerPart: 4,
});

export interface SkinTexture extends TextureRef {
  path: string;
}

export interface SkinDecoration {
  key: string;
  texture: SkinTexture;
  /** Centre in the part's local frame, model units. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Negative = behind the part, otherwise in front. */
  order: number;
}

export interface SkinPart {
  texture: SkinTexture;
  left?: SkinTexture;
  /** Texture size in model units; null = the rig part's own box. */
  size: [number, number] | null;
  /** Texture UV that sits on the part's box centre. */
  pivot: [number, number];
  /** Head only: draw the procedural face on top of the texture. */
  faceOverlay: boolean;
  /** Variant textures keyed by face/expression (fallback: the base texture). */
  variants: Partial<Record<FaceName, SkinTexture>>;
  decorations: SkinDecoration[];
}

export interface LoadedSkin {
  id: string;
  name: string;
  author: string;
  license: string;
  parts: Partial<Record<SkinPartId, SkinPart>>;
  /** Decoded pixels held by this skin. */
  pixels: number;
}

export type SkinLoadResult = { ok: true; skin: LoadedSkin } | { ok: false; errors: string[] };

const PATH_RE = /^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_-]*)*\.png$/;
const ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const KEY_RE = /^[a-z0-9][a-z0-9-]{0,23}$/;

/** Safe relative path: lower-case segments, no "..", no leading slash, no scheme, ".png" only. */
export function isSafeSkinPath(p: unknown): p is string {
  return typeof p === "string" && p.length <= 64 && PATH_RE.test(p);
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function pair(v: unknown, lo: number, hi: number, loInclusive: boolean): v is [number, number] {
  return Array.isArray(v) && v.length === 2 && v.every((x) => finite(x) && (loInclusive ? x >= lo : x > lo) && x <= hi);
}

/**
 * Validates and decodes a pack. Never throws for bad input; returns errors.
 * `files` maps safe relative paths to bytes.
 */
export function loadSkinPack(manifestText: string, files: ReadonlyMap<string, Uint8Array>): SkinLoadResult {
  const errors: string[] = [];
  const fail = (e: string) => {
    if (errors.length < 50) errors.push(e);
  };
  if (typeof manifestText !== "string" || manifestText.length > SKIN_LIMITS.manifestChars) return { ok: false, errors: ["manifest missing or too large"] };
  let m: unknown;
  try {
    m = JSON.parse(manifestText);
  } catch {
    return { ok: false, errors: ["manifest is not valid JSON"] };
  }
  if (!isObj(m)) return { ok: false, errors: ["manifest must be an object"] };
  for (const k of Object.keys(m)) if (!["format", "version", "id", "name", "author", "license", "parts"].includes(k)) fail(`unknown manifest field "${k}"`);
  if (m.format !== SKIN_FORMAT) fail(`format must be "${SKIN_FORMAT}"`);
  if (m.version !== SKIN_VERSION) fail(`unsupported version (expected ${SKIN_VERSION})`);
  if (typeof m.id !== "string" || !ID_RE.test(m.id)) fail("id must be 1–32 of a-z, 0-9, -");
  if (typeof m.name !== "string" || m.name.length < 1 || m.name.length > 48) fail("name must be 1–48 characters");
  for (const k of ["author", "license"] as const) if (typeof m[k] !== "string" || (m[k] as string).length < 1 || (m[k] as string).length > 120) fail(`${k} must be 1–120 characters`);
  if (!isObj(m.parts) || Object.keys(m.parts).length === 0) fail("parts must be a non-empty object");

  // Files: count, size, type. Unreferenced files are ignored but still bounded.
  if (files.size > SKIN_LIMITS.files) fail(`more than ${SKIN_LIMITS.files} files`);
  let totalBytes = 0;
  for (const [p, b] of files) {
    if (!isSafeSkinPath(p)) fail(`unsafe file path "${String(p).slice(0, 64)}"`);
    if (!(b instanceof Uint8Array)) fail(`file "${p}" is not bytes`);
    else {
      totalBytes += b.length;
      if (b.length > SKIN_LIMITS.fileBytes) fail(`file "${p}" is larger than ${SKIN_LIMITS.fileBytes} bytes`);
    }
  }
  if (totalBytes > SKIN_LIMITS.totalBytes) fail(`pack is larger than ${SKIN_LIMITS.totalBytes} bytes`);
  if (errors.length) return { ok: false, errors };

  // Textures are decoded once per path; the pixel budget is checked from headers first.
  const textures = new Map<string, SkinTexture>();
  let pixels = 0;
  const id = m.id as string;
  const texture = (where: string, p: unknown): SkinTexture | null => {
    if (!isSafeSkinPath(p)) {
      fail(`${where}: unsafe or invalid texture path`);
      return null;
    }
    const cached = textures.get(p);
    if (cached) return cached;
    const bytes = files.get(p);
    if (!bytes) {
      fail(`${where}: missing file "${p}"`);
      return null;
    }
    try {
      const h = readPngHeader(bytes);
      checkSupported(h, SKIN_LIMITS.maxSide);
      if (pixels + h.width * h.height > SKIN_LIMITS.totalPixels) throw new SkinImageError("pack exceeds the decoded pixel budget");
      const img = decodePng(bytes, SKIN_LIMITS.maxSide);
      pixels += img.width * img.height;
      const t: SkinTexture = { id: `${id}/${p}`, path: p, width: img.width, height: img.height, argb: img.argb };
      textures.set(p, t);
      return t;
    } catch (err) {
      fail(`${where}: ${err instanceof SkinImageError ? err.message : "unreadable image"} ("${p}")`);
      return null;
    }
  };

  const parts: Partial<Record<SkinPartId, SkinPart>> = {};
  if (isObj(m.parts))
    for (const [pid, raw] of Object.entries(m.parts)) {
      if (!(SKIN_PART_IDS as readonly string[]).includes(pid)) {
        fail(`unknown part "${pid.slice(0, 32)}"`);
        continue;
      }
      const where = `parts.${pid}`;
      if (!isObj(raw)) {
        fail(`${where} must be an object`);
        continue;
      }
      for (const k of Object.keys(raw)) if (!["texture", "left", "size", "pivot", "faceOverlay", "variants", "decorations"].includes(k)) fail(`${where}: unknown field "${k}"`);
      const tex = texture(`${where}.texture`, raw.texture);
      const left = raw.left === undefined ? undefined : texture(`${where}.left`, raw.left) ?? undefined;
      let size: [number, number] | null = null;
      if (raw.size !== undefined) {
        if (pair(raw.size, 0, 2, false)) size = [raw.size[0], raw.size[1]];
        else fail(`${where}.size must be two numbers in (0, 2]`);
      }
      let pivot: [number, number] = [0.5, 0.5];
      if (raw.pivot !== undefined) {
        if (pair(raw.pivot, 0, 1, true)) pivot = [raw.pivot[0], raw.pivot[1]];
        else fail(`${where}.pivot must be two numbers in [0, 1]`);
      }
      if (raw.faceOverlay !== undefined && typeof raw.faceOverlay !== "boolean") fail(`${where}.faceOverlay must be true or false`);
      if (raw.faceOverlay !== undefined && pid !== "head") fail(`${where}.faceOverlay is only for the head`);
      const variants: Partial<Record<FaceName, SkinTexture>> = {};
      if (raw.variants !== undefined) {
        if (!isObj(raw.variants)) fail(`${where}.variants must be an object`);
        else
          for (const [vk, vp] of Object.entries(raw.variants)) {
            if (!(FACE_NAMES as readonly string[]).includes(vk)) {
              fail(`${where}.variants: unknown variant "${vk.slice(0, 24)}"`);
              continue;
            }
            const t = texture(`${where}.variants.${vk}`, vp);
            if (t) variants[vk as FaceName] = t;
          }
      }
      const decorations: SkinDecoration[] = [];
      if (raw.decorations !== undefined) {
        if (!Array.isArray(raw.decorations) || raw.decorations.length > SKIN_LIMITS.decorationsPerPart) fail(`${where}.decorations must be a list of at most ${SKIN_LIMITS.decorationsPerPart}`);
        else {
          const keys = new Set<string>();
          raw.decorations.forEach((d, i) => {
            const dw = `${where}.decorations[${i}]`;
            if (!isObj(d)) return fail(`${dw} must be an object`);
            for (const k of Object.keys(d)) if (!["key", "texture", "offset", "size", "order"].includes(k)) fail(`${dw}: unknown field "${k}"`);
            if (typeof d.key !== "string" || !KEY_RE.test(d.key)) return fail(`${dw}.key must be 1–24 of a-z, 0-9, -`);
            if (keys.has(d.key)) return fail(`${dw}: duplicate key "${d.key}"`);
            keys.add(d.key);
            if (!pair(d.offset, -1, 1, true)) return fail(`${dw}.offset must be two numbers in [-1, 1]`);
            if (!pair(d.size, 0, 1, false)) return fail(`${dw}.size must be two numbers in (0, 1]`);
            const order = d.order === undefined ? 1 : d.order;
            if (!Number.isInteger(order) || (order as number) < -4 || (order as number) > 4) return fail(`${dw}.order must be an integer in [-4, 4]`);
            const t = texture(`${dw}.texture`, d.texture);
            if (t) decorations.push({ key: d.key, texture: t, x: d.offset[0], y: d.offset[1], w: d.size[0], h: d.size[1], order: order as number });
          });
        }
      }
      if (tex) parts[pid as SkinPartId] = { texture: tex, left, size, pivot, faceOverlay: raw.faceOverlay === undefined ? true : (raw.faceOverlay as boolean), variants, decorations };
    }
  if (errors.length) return { ok: false, errors };
  return { ok: true, skin: { id, name: m.name as string, author: m.author as string, license: m.license as string, parts, pixels } };
}
