/**
 * Client pack READER for articulated skins. The manifest format, its
 * validation and appearance lookup are Codex's core module
 * (`src/core/experimental/skins/manifest.ts`, #52, from the #49 design); this
 * file does not define a second schema. It adds what the core leaves to the
 * reader:
 *  - the files of a pack are given as a map of relative path → bytes (pure:
 *    no host, file system or network access; no verified file API exists);
 *  - stricter CLIENT budgets for a QuickJS runtime on a phone;
 *  - each texture's real byte length and PNG header are checked against the
 *    manifest through the core `SkinSelection.selectPack`, then decoded with
 *    the bounded reader in `pngDecode.ts`.
 *
 * Loading is TRANSACTIONAL: either every texture validates and decodes, or
 * the result is an error and nothing is applied.
 *
 * Skins change appearance only. They never alter rig geometry, joints,
 * physics, survival state or saves.
 */
import { SkinSelection, texturePath, type SemanticSkin, type Texture } from "../../core/experimental/skins/manifest";
import type { TextureRef } from "../render/limbArt";
import { checkSupported, decodePng, readPngHeader, SkinImageError } from "./pngDecode";

/** Client limits; each is at or below the core pack limits. */
export const CLIENT_SKIN_LIMITS = Object.freeze({
  manifestChars: 32 * 1024,
  files: 64,
  fileBytes: 64 * 1024,
  totalBytes: 512 * 1024,
  /** Max width/height of one texture. */
  maxSide: 128,
  /** Decoded pixels across the whole pack (4 bytes each). */
  totalPixels: 128 * 1024,
});

export interface SkinTexture extends TextureRef {
  path: string;
}

export interface LoadedSkin {
  /** Registry id; prefixes texture ids so caches never mix packs. */
  id: string;
  /** The validated, frozen core skin. */
  semantic: SemanticSkin;
  /** Decoded textures by manifest path. */
  textures: ReadonlyMap<string, SkinTexture>;
  /** Decoded pixels held by this skin. */
  pixels: number;
}

export type SkinLoadResult = { ok: true; skin: LoadedSkin } | { ok: false; errors: string[] };

const message = (e: unknown) => (e instanceof RangeError || e instanceof SkinImageError ? e.message : "unreadable skin pack");

/** Validates and decodes a pack. Never throws for bad input; returns errors. */
export function loadSkinPack(id: string, manifestText: string, files: ReadonlyMap<string, Uint8Array>): SkinLoadResult {
  const errors: string[] = [];
  if (typeof manifestText !== "string" || manifestText.length > CLIENT_SKIN_LIMITS.manifestChars) return { ok: false, errors: ["manifest missing or too large"] };
  let json: unknown;
  try {
    json = JSON.parse(manifestText);
  } catch {
    return { ok: false, errors: ["manifest is not valid JSON"] };
  }

  // The files given: count, size, and the core's path rules.
  if (files.size > CLIENT_SKIN_LIMITS.files) return { ok: false, errors: [`more than ${CLIENT_SKIN_LIMITS.files} files`] };
  let totalBytes = 0;
  for (const [p, b] of files) {
    try {
      texturePath(p);
    } catch {
      errors.push(`unsafe file path "${String(p).slice(0, 64)}"`);
    }
    if (!(b instanceof Uint8Array)) errors.push(`file "${p}" is not bytes`);
    else {
      totalBytes += b.length;
      if (b.length > CLIENT_SKIN_LIMITS.fileBytes) errors.push(`file "${p}" is larger than ${CLIENT_SKIN_LIMITS.fileBytes} bytes`);
    }
  }
  if (totalBytes > CLIENT_SKIN_LIMITS.totalBytes) errors.push(`pack is larger than ${CLIENT_SKIN_LIMITS.totalBytes} bytes`);
  if (errors.length) return { ok: false, errors };

  // Core validation plus real metadata for every declared texture. Headers are
  // checked before anything is decoded, so the pixel budget is enforced first.
  let pixels = 0;
  let semantic: SemanticSkin;
  try {
    semantic = new SkinSelection().selectPack(json, (path): Texture | null => {
      const bytes = files.get(path);
      if (!bytes) return null;
      const h = readPngHeader(bytes);
      checkSupported(h, CLIENT_SKIN_LIMITS.maxSide);
      pixels += h.width * h.height;
      if (pixels > CLIENT_SKIN_LIMITS.totalPixels) throw new SkinImageError("pack exceeds the decoded pixel budget");
      return { path, pixelWidth: h.width, pixelHeight: h.height, byteLength: bytes.length };
    });
  } catch (e) {
    return { ok: false, errors: [message(e)] };
  }

  const textures = new Map<string, SkinTexture>();
  try {
    for (const t of semantic.textures) {
      const img = decodePng(files.get(t.path)!, CLIENT_SKIN_LIMITS.maxSide);
      textures.set(t.path, { id: `${id}/${t.path}`, path: t.path, width: img.width, height: img.height, argb: img.argb });
    }
  } catch (e) {
    return { ok: false, errors: [message(e)] };
  }
  return { ok: true, skin: { id, semantic, textures, pixels } };
}
