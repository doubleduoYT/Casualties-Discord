# Handoff — Client & Rendering

- **Agent name:** Claude (Client and Rendering Engineer)
- **Task ID:** client-rendering-v0.1 (initial client, rendering adapter and Phoenix plugin)
- **Git branch:** `ccr-0f5875f1-i4mvsu`
- **Base commit:** none. The repository was empty: no `main`, no `AGENTS.md`, `CLAUDE.md`, `docs/API_CONTRACT.md` or Codex handoff.
- **Latest commit:** `04a73fd` (code and tests); the docs commit follows it. Run `git log -1` for the hash.

> **Validation status, in one line:** nothing here has been run on a phone.
> Every result below comes from static analysis of Sunbird's source, from unit tests against a headless renderer and a fake `phoenix`, or from running the built bundle inside a QuickJS VM.
> Each item marked **[device]** still needs real-device confirmation.

---

## 1. Research: verified platform facts

Sources: Sunbird at commit `9823d96` (EUPL-1.2), read from source; DeskSaw at its default branch (MIT), read from source.
Everything listed here was read in the code or docs. Nothing was assumed.

### Sunbird / Phoenix plugin runtime
| Fact | Where it was verified | Consequence for us |
|---|---|---|
| Plugins are single JS files run in **QuickJS**. The runtime has no DOM, `window`, `setTimeout`, `requestAnimationFrame` or `btoa`. | runtime JS bootstrap; `phoenix.d.ts` | The update loop is `await phoenix.sleep(ms)`, and we use our own base64 and PNG encoder. |
| `phoenix.sleep(ms)` is capped at 1 h. | `phoenix.d.ts` | The loop interval is always well below the cap. |
| Each callback has a **1 s CPU budget**, and all plugins share a **128 MiB** heap. | runtime limits | Sprite sheets are encoded once per palette (about 16 ms) and LRU-cached with 3 entries. Frames do O(sprites) work. |
| Header comments: `@description @version @author @platform @permissions`. | plugin loader | `src/phoenix/manifest.ts` and the build banner |
| `hooks` permission is required for the raw view tree (`ui.mount/update/find/onNode/onEvent`) and grants every other permission. | permission table | We ask for `hooks` only. This is broad, so we document it and never call `phoenix.hook` (modify). |
| **An unknown prop name throws.** | `runtime-mobile/src/js/wire.rs` `parse_props` | Every prop we emit is in `VERIFIED_PROP_NAMES` (`src/phoenix/renderer.ts`), checked against `props.in`. The test fakes also throw on unknown props. |
| `ui.mount` returns only a remover, not node ids. | `phoenix.d.ts` | Nodes are found by `accessibilityId`, through `onNode({prefix})` or a throttled `find()`. |
| `image.uri` accepts `res://…` or a `data:image/png;base64,…` URI on mobile. | `props.in`, image loader | Sprites are data-URI PNG atlases generated at runtime. |
| On an image, `scale` is a content-mode **string**, so flipping and squash use `scaleX` / `scaleY`. | `props.in` | `PROP` map |
| `absolute`, `gravity`, `clip`, `zIndex`, `pointerEvents`, `pixelate`, `opacity`, `rotation`, `translationX/Y`, `hitSlop` and `accessibilityId/Label` exist as prop names. | `props.in` | The names are verified. The **semantics** of `zIndex`, `pointerEvents` and `pixelate` are not **[device]**. |
| `layout` event payload carries the node's measured size. | event wire format | 1 pt "probe" strips report screen width and height. Rotation and window resizes are handled through them. |
| `ui.onEvent(name)` delivers that event for **all** nodes. | `phoenix.d.ts` | The renderer filters events by our id prefix. |
| Host lifecycle events (`@app`, `@appInactive`) are **not** exposed to plugins. | event registry | Foreground and background are estimated by a heuristic (§5). |
| **Phoenix Motion** (native spring/worklet animation) is internal Rust and is **not exposed to JS**. | runtime-mobile motion module | All animation is JS-driven (`src/client/anim`). This was investigated as asked; it is not usable today. |
| `storage.set` writes to disk on **every call**. | `runtime/src/js/storage.rs` | `DebouncedStore` writes at most once per 30 s, plus once on unload. |
| `phoenix.gateway.<name>`: names are camelCase registry names, and any of them may be missing in a given build. Typed: `ready, userUpdate, messageCreate, messageUpdate, messageDelete`. | `phoenix.d.ts`, gateway registry | `attachDiscordEvents` attaches only what exists and reports which events it attached. |
| `bridge.invoke` returns only a bool. | `phoenix.d.ts` | Not used. |
| A command's `execute` that returns nothing sends nothing. | `phoenix.d.ts` | `/pet` opens the menu and never posts a message. |
| UI: `addHeaderButton`, `choose`, `openPage`, `notify`, `toast`, `settings.define` | `phoenix.d.ts`; docs `phoenix-356207.json` (Mana icon names) | Every native menu and page uses these. |

### DeskSaw (behaviour that was ported)
Gravity 1400. Max speed 240, walk ×1.6, accel 2600 / air 900, slowdown 0.18 per 60 Hz step.
Jump −600 × 1.22 × √k, with a 4 s cooldown and 0.11 s coyote time. Ragdoll threshold 2075.
Landing squash: min 150, crouch 0.05, max 55. Wander every 4–8 s; a 1/22 chance to rest for 120–200 s; head back to the centre when more than 25 % of the width away; walks last 0.5–2 s; jump at walls.
Get-up after 5 + rand(0–5) s, with a 0.65 s smooth get-up. Shock: panic 2 s → scared 5 s → sad 13 s.
Pet squash 1.07/0.93 over 0.08 s, then an elastic return over 0.25 s, then a happy face for 5 s.
The desktop window is click-through except over the body. We get the same effect by giving each sprite its own small node (no full-screen overlay).
Distances are scaled by `k = height / 120`, as in DeskSaw's `_sizeK()`.

---

## 2. Completed work

| Area | Files | Summary |
|---|---|---|
| Rendering adapter | `src/client/render/backend.ts`, `src/phoenix/renderer.ts`, `src/client/render/memoryBackend.ts` | An engine-independent `RenderBackend` covers sprites, atlas frames, position, rotation, scale, opacity, layers, bounds, touch and lifecycle. `PhoenixRenderer` builds it from native views: an absolute, clipped container plus an image translated to the current frame. It diffs props per node, uses layout probes for bounds and maps press/longPress/pan/drag to touch. `MemoryBackend` is a headless version for tests. |
| Sprites | `src/client/sprites/*` | An indexed-PNG encoder (fixed-Huffman deflate, PLTE+tRNS) and a pixel canvas. Original procedural placeholder art: 13 body clips, 12 faces, 8 effects. Palette presets and custom colours. Per-palette LRU cache. |
| Animation | `src/client/anim/*` | Easing functions, a channel tweener with sequences, a sprite clip animator with frame-boundary transitions, and an effect pool with node reuse. Speed is configurable; **reduced motion** skips decorative tracks. |
| Physics (DeskSaw port) | `src/client/physics/body.ts` | Fixed 60 Hz substeps with gravity, acceleration and friction, jump/coyote, collision with screen bounds, landing impact severity, tumble and throw. |
| Pet controller | `src/client/pet/petController.ts` | States: idle, walk, run, jump, fall, land, sleep, sit, dragged, tumble, get-up and eat. Wander AI, wall jumps, shock sequence. Tap pets; long-press opens the menu; drag and throw; menu "Play" tosses. Face overlay and effects. **Visuals come from the core snapshot.** The controller never edits vitals. It only *dispatches* actions (`pet`, `physicalImpact`). |
| Presentation | `src/client/presentation/mapper.ts` | Maps snapshot → expression, idle clip, limp, ability flags and ambient effects. Also maps core events → reactions. |
| Native UI | `src/client/ui/viewModels.ts`, `src/phoenix/menus.ts`, `src/phoenix/settings.ts` | Main menu plus status, health/body, inventory, feed, drink, sleep/wake, treat (part → item), explore, play, character selection and appearance. Uses `ui.choose`, `ui.openPage`, `ui.toast` and `settings.define`. |
| i18n | `src/client/i18n.ts`, `locales/en.json`, `locales/ko.json` | English and Korean with identical keys (a test checks this). Auto-detected from Discord's locale, with a manual override. |
| Discord events | `src/phoenix/discordEvents.ts`, `src/client/events/discordActivity.ts` | **Observe-only.** Covers message sent/received, mention, reaction and voice join/leave where the gateway exposes them. Channel change is inferred from the user's own messages. Only counts and ids are compared, and **message content is never read** (a test throws if it is). Events are rate-capped (10 per 5 s) before reaching the core. Nothing is sent or stored remotely. |
| Performance | `src/client/perf/adaptive.ts`, `src/phoenix/plugin.ts` | Adaptive frame interval: busy ≤ 24 fps, idle 8 fps, sleeping 3 fps, hidden 0.5 fps, background 1 fps. Battery saver halves these. The foreground/background heuristic, debounced storage, the sprite cache and node reuse round this out. |
| Storage | `src/phoenix/storage.ts` | `client.v1` (pet position and visibility) and `sim.v1` (core `serialize()`), debounced and flushed on unload. |
| Plugin entry and build | `src/phoenix/plugin.ts`, `index.ts`, `manifest.ts`, `build/build.mjs` | `npm run build:plugin` produces `dist/casualties-discord.js`, an IIFE targeting ES2023 with the header banner (about 125 KB). If the renderer fails, the plugin falls back to menus only. |
| Mock simulation | `src/client/dev-mocks/mockSimulation.ts`, `src/phoenix/simulationProvider.ts` | **DEVELOPMENT MOCK** with placeholder numbers. `simulationProvider.ts` is the only file that imports it, and the UI shows a "mock" banner. |

## 3. Changed files

All files are new. The repository was empty before this work.
- `src/client/**`, `src/phoenix/**`, `locales/**`, `tests/client/**`: assigned areas.
- `docs/handoffs/claude.md`, `docs/ASSET_PERMISSIONS.md`: required by the assignment.
- **Shared config needing coordination with Codex:** `package.json`, `package-lock.json`, `tsconfig.json`, `.gitignore`. These are provisional and were created only because none existed. Codex should merge its own `src/core` and `tests/core` scripts and paths into them, or replace them and tell me.

`src/core/` was **not touched**.

## 4. Public interface changes (proposals for Codex)

`src/client/contracts/simulation.ts` is a **proposed** `SimulationApi`. No contract existed, so the client codes against this proposal rather than inventing core internals:
```ts
getSnapshot(): CharacterSnapshot          // immutable, has `revision`
listCharacters(): CharacterSummary[]
subscribe(cb: (s) => void): () => void
onEvent(cb: (e: SimulationEvent) => void): () => void
dispatch(a: SimulationAction): { ok: boolean; reasonKey?: string }
advance(elapsedSeconds: number): void      // client calls this once per frame and on resume
serialize(): unknown; restore(data: unknown): void
```
Actions: `feed, drink, sleep, wake, treat{partId,inventoryId}, explore{durationMinutes}, pet, selectCharacter, setAppearance, discordActivity{kind,count}, physicalImpact{severity 0..1}`.
Events: `ate, drank, treated, injured, fellAsleep, wokeUp, explorationFinished, levelChanged`.
Snapshot fields read by the client: `vitals{energy,satiety,hydration,mood,health,pain}` on a 0–100 scale; `status{sleeping,unconscious,dead,canWalk,canRun,canJump,limp 0..1,posture,exploring}`; `body[]{id,labelKey,condition 0..1,bleeding,fractured,bandaged}`; `inventory[]{id,labelKey,quantity,tags[]}`; `appearance{preset,palette,customColors?}`.
`reasonKey` and `labelKey` are i18n keys. The client falls back to a generic string when a key is missing.

## 5. Known limitations and unverified behaviour

- **[device] Drag:** the shape of the `pan`/`drag` payload is not documented. The parser accepts `dx/dy`, `touchX/touchY` or `x/y`, plus state strings, and logs the first payload's keys with the `[device-validation]` tag. Until coordinates are seen, `capabilities.drag = "none"`. Long-press still opens the menu, and "Play" in the menu tosses the pet.
- **[device] Pivot:** squash and rotation assume pivoting about the view centre (the Android default).
- **[device] `zIndex`** ordering between root-mounted nodes, **`pointerEvents: "none"`** pass-through, and **`pixelate`** nearest-neighbour filtering are prop names that exist but whose effect is unconfirmed. If `pixelate` has no effect, upscaled sprites may look soft. Sprites are pre-upscaled 3× to limit this.
- **Touch passthrough:** each sprite is its own small view and there is no full-screen overlay. Discord stays usable everywhere except directly on the pet **[device]**.
- **Foreground/background** is a heuristic, because host lifecycle events are not exposed. "Background" means 10 min without UI events, or `phoenix.sleep` overshooting by more than 30 s. It only lowers the frame rate to 1 fps and never freezes the pet.
- **Channel change** is not a gateway event. It is inferred from `channel_id` on the user's *own* messages.
- Reactions and voice are attached only if the build's gateway registry exposes `messageReactionAdd` / `voiceStateUpdate`.
- **No Phoenix Motion:** it is not exposed to JS.
- **Platform:** `@platform mobile`. Android ARM64 is the target. iOS is untested, and desktop is unsupported (the renderer needs the mobile view tree).
- Settings labels are fixed at load. A language change takes full effect after the plugin reloads.
- The `hooks` permission is broad (it implies all permissions). The plugin uses only observe-only `phoenix.on` and its own view nodes.
- Placeholder art is original and is not Casualties: Unknown art. See `docs/ASSET_PERMISSIONS.md`.

## 6. Test results

| Command | Result | Kind |
|---|---|---|
| `npx tsc -p tsconfig.json --noEmit` | pass | static |
| `npx vitest run tests/client` | **81 / 81 pass** (11 files) | unit and integration against `MemoryBackend` and a fake `phoenix` (`tests/client/fakes/fakePhoenix.ts`) |
| `tests/client/quickjs-smoke.test.ts` | pass | the **built bundle** runs in QuickJS (quickjs-emscripten) with a VM-side fake `phoenix`: it mounts, animates over 60 sleep ticks, handles a tap, unloads to 0 nodes and flushes storage. No browser globals. |
| `npm run build:plugin` | pass, about 125 KB | static |
| Real device (Discord + Sunbird, Android ARM64) | **not run** | none |

Coverage includes: the PNG encoder round trip, easing and tweens, reduced motion, sprite clip transitions, physics (gravity, cooldown, coyote time, bounds, landing), wander staying on screen for 5 min, tap/drag/throw/get-up, long-press → menu, Play → toss, sleep visuals, injury limp, the treatment reaction, rotation re-clamp, appearance swap without remounting, idle write budget, dispose, the renderer's prop allow-list and id resolution, privacy of Discord events, the rate cap, menus and locale key parity, debounced storage, the sprite LRU, and the full plugin lifecycle.

## 7. Known bugs

- None open in the tests.
- Possible **[device]** risks: the effect of `pixelate`; `zIndex` across separate mounts; drag coordinates; `hitSlop` units.

## 8. Blockers

- No real-device test environment (Discord + Sunbird on Android ARM64) has been available to this agent.
- There is no simulation core or `docs/API_CONTRACT.md` yet, so the client runs on the dev mock.

## 9. Required actions from the other agent (Codex)

1. Review the proposed `SimulationApi` (`src/client/contracts/simulation.ts`). Then accept it, or publish `docs/API_CONTRACT.md` with the differences, and I will adapt the client.
2. Implement it in `src/core`. Then change **only** `src/phoenix/simulationProvider.ts` to return the real core with `isMock: false`.
3. The core owns every gameplay number. The mock's rates are placeholders and must not be read as design.
4. Confirm or merge the shared `package.json` / `tsconfig.json`.
5. Provide i18n `labelKey` / `reasonKey` values, or a list of them, so they can be added to `locales/`.

## 10. Recommended next task

Run a real-device validation pass on Android ARM64 with Discord and Sunbird:
1. Install `dist/casualties-discord.js`.
2. Confirm that sprites render crisp, that layering and touch pass-through work, and that the drag payload is what we expect (read the `[device-validation]` log).
3. Measure CPU per frame and battery use while idle.
4. Fix any prop semantics that differ from what we assumed.

After that, integrate Codex's core in place of the mock.
