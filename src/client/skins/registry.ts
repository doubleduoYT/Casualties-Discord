/**
 * Built-in skin selection (pure). Packs are loaded lazily on first selection
 * through the same transactional loader an imported pack would use; a pack
 * that fails validation is never applied and the default appearance stays.
 */
import { patchworkPack } from "./examplePack";
import { loadSkinPack, type LoadedSkin } from "./manifest";

export const BUILT_IN_SKIN_IDS = Object.freeze(["default", "patchwork"] as const);
export type BuiltInSkinId = typeof BUILT_IN_SKIN_IDS[number];

export class SkinRegistry {
  private readonly loaded = new Map<string, LoadedSkin | null>();
  /** Validation errors from the last failed load, for logs and diagnostics. */
  lastErrors: string[] = [];

  constructor(private readonly onError: (id: string, errors: string[]) => void = () => undefined) {}

  /** null = the default placeholder appearance. */
  get(id: string | undefined): LoadedSkin | null {
    if (!id || id === "default" || !(BUILT_IN_SKIN_IDS as readonly string[]).includes(id)) return null;
    if (this.loaded.has(id)) return this.loaded.get(id)!;
    const pack = id === "patchwork" ? patchworkPack() : null;
    let skin: LoadedSkin | null = null;
    if (pack) {
      const r = loadSkinPack(id, pack.manifest, pack.files);
      if (r.ok) skin = r.skin;
      else {
        this.lastErrors = r.errors;
        this.onError(id, r.errors);
      }
    }
    this.loaded.set(id, skin);
    return skin;
  }
}
