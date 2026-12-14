# Source and asset provenance

No original game source or assets have been imported into this repository.

| Source | Status | Rule |
|---|---|---|
| Casualties: Unknown | Permission not verified | Do not commit or redistribute source/assets; use original placeholders |
| DeskSaw (https://github.com/dee-dee-catorce/desksaw) | Review required before reuse | Verify pinned revision and file-level licenses; retain applicable copyright notices |
| Sunbird (https://github.com/sunbird-tools/sunbird) | API reference; pin pending | Verify license before copying source |
| Phoenix Motion | Optional future integration | No dependency until actual interface and rights are known |

Record path, upstream URL/commit, author, license, permission evidence and modifications before any reuse. Keep private permission evidence outside the public repo. No project-wide license has been selected yet.

## Client provenance (appended by `claude`, CLIENT-001/002)

| Path | Upstream / origin | License / permission | Modifications |
|---|---|---|---|
| `src/client/sprites/placeholderArt.ts` (pet, faces, effects) | Original procedural pixel art drawn in code by `claude` for this project | Project-owned; no third-party material | Placeholder only; not a Casualties: Unknown character; no image files committed |
| `src/client/physics/body.ts`, `src/client/pet/petController.ts` (behaviour/tuning) | DeskSaw `c8fabd4fd250548458704bec0da2d7d751fa34a4`, `Scripts/impo/movement_handler.gd`, `behavior.gd`, `project.godot` | MIT, © 2026 dee-dee-catorce (root `LICENSE`); notice retained in file headers | Re-implemented in TypeScript; no file copied; no DeskSaw assets (its art is Casualties: Unknown art) |
| `src/phoenix/sunbird-api.ts` | Interface subset written from Sunbird `9823d96a4de863cc1286d87a01cf9675004e53af` `crates/runtime/phoenix.d.ts` | Sunbird is EUPL-1.2; not vendored, own declarations only | Pinned reference only |
| `src/client/render/limbArt.ts` (16-part articulated placeholder, LIMB-RENDER-002 prototype) | Original procedural rectangles defined in code by `claude` for this project; rig dimensions from the project's own LIMB-001 rig | Project-owned; no third-party material | No images; no Casualties: Unknown or DeskSaw art, measurements or constants; not wired into the plugin |
| `src/client/render/articulatedPoses.ts` (pose presets, expression face details) and `src/phoenix/articulatedPet.ts` (LIMB-RENDER-003 experimental articulated pet) | Original procedural joint-angle presets and face rectangles defined in code by `claude` for this project, on the project's own LIMB-001 rig | Project-owned; no third-party material | No images; no Casualties: Unknown or DeskSaw art, poses, measurements or constants |
| `src/client/skins/examplePack.ts` (built-in "Patchwork" example skin) and the skin pipeline (`src/client/skins/*`, `pngDecode.ts` PNG reader written from the PNG/zlib specifications) | Original pixel art drawn procedurally in code by `claude` for this project (patches, stitches, scarf and bow), generated at runtime with the project's own `PixelCanvas`/`encodeIndexedPng` | Project-owned; no third-party material | No Casualties: Unknown or DeskSaw textures, skins, palettes or file layouts. Importing third-party packs is not implemented; an adapter for authorized C:U-compatible skins needs a separate permission record |
| Menu icons `res://ic_mana_*` | Discord's built-in drawables, referenced by name at runtime | Not redistributed | None |
