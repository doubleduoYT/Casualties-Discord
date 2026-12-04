# Asset and source permissions

Every asset, and every source the client and Phoenix layers draw on, is listed here.
If you add an asset, add a row before committing it.

## Assets shipped in this repository

| Asset | Origin | Licence / permission | Notes |
|---|---|---|---|
| Pet body, face and effect sprites (`src/client/sprites/placeholderArt.ts`) | Original procedural pixel art. It is drawn in code at load time and was created for this project. | Project-owned (HGSoft). Safe to redistribute. | **Placeholder.** This is an original "blob" creature. It is not a Casualties: Unknown character, and no game sprite was traced, sampled or recoloured. No binary image files are committed. |
| Colour palettes (`src/client/sprites/palettes.ts`) | Original | Project-owned | |
| Menu icons (`res://ic_mana_*`) | Discord's own built-in Mana drawables, referenced by name at runtime | Not redistributed. The names were checked against Sunbird's published docs (see `docs/handoffs/claude.md`). | Nothing is copied into this repository. |
| English and Korean strings (`locales/*.json`) | Original | Project-owned | |

## Third-party code and behaviour

| Source | Licence | How it is used |
|---|---|---|
| DeskSaw, https://github.com/dee-dee-catorce/desksaw (Godot/GDScript) | MIT, © 2026 dee-dee-catorce | Its **behaviour and tuning constants** were re-implemented in TypeScript in `src/client/physics/body.ts` and `src/client/pet/petController.ts`. The ported parts are gravity, walk and run, the jump with cooldown and coyote time, landing squash, the ragdoll and get-up, wander timing, and the shock→scared→sad sequence. Attribution is in those file headers. **No DeskSaw art, audio or scenes were used.** DeskSaw's art is Casualties: Unknown art and was deliberately excluded. |
| Sunbird, https://github.com/sunbird-tools/sunbird | EUPL-1.2 | **Not vendored and not linked.** `src/phoenix/sunbird-api.ts` holds our own minimal type declarations for the runtime API we call, written from the documented interface. The built plugin runs *inside* Sunbird and does not include its code. |
| esbuild, TypeScript, vitest, quickjs-emscripten | MIT | Development and build tooling only. None of it is bundled into the plugin output. |

## Restricted material

No proprietary Casualties: Unknown code, sprites, sounds or text are in this repository or its history.
Replacing the placeholder art with official art needs written permission from the rights holder. Until that permission exists, any such art must stay outside public Git history.
