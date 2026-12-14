# Claude Code handoff: CLIENT-001 / CLIENT-002

| Field | Value |
|---|---|
| Agent | `claude` (Claude Code, Client and Rendering Engineer) |
| Tasks | CLIENT-001: Sunbird verification and native rendering prototype. CLIENT-002: placeholder pet, interaction UI, mock `SimulationPort`, storage adapter. |
| Branch | `claude/client` |
| Base | `64f83ca` (`develop`) |
| Head | Run `git log -1 origin/claude/client`. The handoff commit is the branch tip. |
| Earlier work | Branch `ccr-0f5875f1-i4mvsu` holds the first version, written before the shared contract existed. It is kept as-is. This branch ports that work onto `src/shared/contract.ts` and drops the self-proposed contract. |

> **Validation level:** none of this has run on an Android device or inside Discord. The results below come from three kinds of check:
> - **Static:** reading the source of pinned Sunbird and DeskSaw.
> - **Unit/integration:** vitest against a headless renderer and a fake `phoenix` object.
> - **Bundle-in-QuickJS:** the built plugin running in quickjs-emscripten.
>
> Every item marked **[device]** must be confirmed in DEVICE-001.

## 1. Pinned upstream and verified facts (CLIENT-001)

**Sunbird** is pinned at `9823d96a4de863cc1286d87a01cf9675004e53af` (EUPL-1.2). It is not vendored; `src/phoenix/sunbird-api.ts` holds our own type subset. Codex pinned the same commit.

| Capability | Evidence (path in Sunbird) | Status |
|---|---|---|
| Plugin format: a single `.js` file with `// @description/@version/@author/@platform/@permissions` header lines. Can be installed from a raw GitHub `.js` URL. | `crates/runtime/src/update.rs` (`plugins/<name>.js`), `crates/runtime/src/installer.rs`, `crates/runtime/src/permissions.rs` | Verified statically. Our build emits exactly this (`npm run build:plugin`). |
| Runtime: QuickJS with a 1 s CPU budget per entry and a shared heap limit. There is no DOM, no `setTimeout` and no `btoa`. `phoenix.sleep(ms)` is the only timer. | `crates/runtime/src/js/mod.rs` (`BUDGET`, `set_memory_limit`, interrupt handler); `crates/runtime/phoenix.d.ts` (`sleep`) | Verified statically. The frame loop is `await phoenix.sleep()`. |
| Native view tree: `ui.mount(parent, MountNode)` returns only a remover. Also available: `ui.update(node, props)`, `ui.find`, `ui.onNode`, `ui.onEvent`. All need the `hooks` permission. | `crates/runtime/phoenix.d.ts` (`Ui` around line 1700), `crates/runtime/src/permissions.rs` | Verified statically. **No upstream plugin uses `ui.mount`** (the bundled plugins are WASM/Rust), so this path is untested by upstream **[device]**. |
| Prop names are validated, and an unknown prop throws. | `crates/runtime-mobile/src/js/wire.rs` (`parse_props`), `crates/ui-mobile/src/props.in` | Verified statically. Every emitted prop is in `VERIFIED_PROP_NAMES`, and the test fake also throws on unknown props. |
| Sprites: `image.uri` accepts `res://…` or a `data:image/png;base64,…` URI. Transform and opacity props exist (`translationX/Y`, `scaleX/Y`, `rotation`, `opacity`, `absolute`, `clip`, `zIndex`). | `crates/ui-mobile/src/props.in` | Names verified. Nearest-neighbour (`pixelate`), `zIndex` across mounts and the pivot point are **[device]**. |
| Touch: `press`, `longPress`, `pan`/`drag` events through `ui.onEvent`. `pointerEvents: "none"` and `hitSlop` exist. | `props.in`, `phoenix.d.ts` | Event names verified. The **pan payload shape is undocumented**: we parse several shapes and log the first payload's keys with the `[device-validation]` tag **[device]**. |
| Lifecycle: `phoenix.onUnload(cb)`. There are no app foreground/background events for plugins (`@app`/`@appInactive` are host-internal). | `phoenix.d.ts`; `docs/phoenix-356207.md` | Verified. We use a heuristic: UI silence or `sleep` overshoot only lowers the frame rate. |
| Storage: `phoenix.storage` is synchronous per-plugin JSON, and every `set` persists to disk. | `crates/runtime/src/js/storage.rs`, `crates/runtime/src/atomic_file.rs` | Verified. It is wrapped as an async `StoragePort`. Writes go out every 30 s, on background and on unload. |
| Phoenix Motion (native springs) is not exposed to JS. | runtime-mobile motion module | Not available. All animation is JS-driven. |
| Desktop: the plugin uses `@platform mobile`, and the renderer needs the mobile view tree. | `permissions.rs`/header parsing | Desktop is unsupported. iOS is untested. |

**DeskSaw** is pinned at `c8fabd4fd250548458704bec0da2d7d751fa34a4`. The root `LICENSE` is MIT (© 2026 dee-dee-catorce). `addons/soupik` has its own MIT licence, and `addons/godot-rapier2d` has third-party notices. **We copied no DeskSaw file.** Only behaviour (timings and constants) was re-implemented in TypeScript, credited in `src/client/physics/body.ts` and `src/client/pet/petController.ts`. No DeskSaw assets (`assets/`, `objectSpr`, `sounds`, …) were used. Its art is Casualties: Unknown art.

### Feasibility verdict
A native, non-overlay sprite pet is **feasible on paper**. Each sprite is its own small absolute view, so Discord stays touchable everywhere else. Release gates still open **[device]**:
1. `ui.mount` under `"root"` draws above Discord's content.
2. Data-URI PNGs render, and do so crisply.
3. Touch passes through around the pet.
4. The pan payload gives positions.
5. Frame cost stays within budget.

## 2. Implementation on `claude/client`

The architecture follows `docs/ARCHITECTURE.md`: Sunbird UI ↔ `src/phoenix` adapter ↔ `src/client` pet controller ↔ `SimulationPort`.

- **Shared contract only.** Everything consumes `src/shared/contract.ts` v1 unchanged. There are no client-side gameplay rules.
  - `src/client/sim/simulationHost.ts` wraps a `SimulationPort`. It gives change notification, cosmetic outcome events (ate, drank, fellAsleep, wokeUp, incapacitated, recovered, refused) derived from results and condition changes, and the catch-up policy.
  - `src/client/sim/persistence.ts` stores the core's opaque `save()` string verbatim through the async `StoragePort`, under one key (`sim.v1`). It follows the PR #1 review:
    - writes are serialised, newest wins, and unchanged values are skipped;
    - a rejected or unreadable save is never overwritten automatically; writes stay blocked until the user presses **Discard unreadable save**;
    - saves over 64 KiB are refused before parsing;
    - `save()` resolves with the real outcome (`{ ok, reason }`); a failed value stays pending and is retried by the next periodic save, with no busy loop;
    - unload uses `saveFinal()`, which uses `phoenix.storage`'s synchronous `set` so the last state is on storage before `stop()` returns. No writes happen after that.
- **Mock and preview build:** `src/client/dev-mocks/mockSimulation.ts` (`MockSimulation implements SimulationPort`) is deliberately minimal and labelled DEVELOPMENT MOCK.
  - It mirrors the core's public ids and reasons (`oat-bar`, `water-flask`, `out-of-stock`, …).
  - The provider is **injected by the build entry**:
    - `src/phoenix/preview.ts` builds `dist/casualties-discord-preview.js`, labelled `[PREVIEW …]` with version `+preview`, using the mock.
    - The production entry `src/phoenix/production.ts` is created in INT-001 with the real `Simulation`.
  - `npm run build:production` fails until that entry exists. It also **fails if the esbuild module graph contains `src/client/dev-mocks`**.
  - Preview saves use a separate key (`preview.sim.v1`, against the real `sim.v1`), and the mock refuses any save it did not write, so a preview can never read or overwrite a real save.
- **Rendering:** the `RenderBackend` interface is implemented by `PhoenixRenderer`, which uses native views, data-URI PNG atlases, per-node prop diffing and layout probes for screen bounds. `MemoryBackend` is the headless test version.
- **Pet:** a DeskSaw-style behaviour port: wander, walk/run, jump, fall, landing squash, drag and throw, get-up, shock and sleep. Its visuals come **only** from the snapshot:
  - `sleeping` → asleep; `incapacitated`/`dead` → down and still;
  - low satiety or hydration → hungry face and sweat;
  - low energy → tired idle;
  - low health → limp walk.

  Petting, dragging and throwing are cosmetic and never dispatch anything, because the contract has no such actions.
- **UI (EN/KO):** native `ui.choose` / `ui.openPage` / `ui.toast` menus:
  - status (5 stats, with "Fullness/Hydration" wording), inventory, feed, drink, rest/wake;
  - client-only actions: pet, play, colours, show/hide.

  Core refusal reasons appear as localized `reason.<code>` messages. Settings cover size, opacity, floor height, wander, animation speed, reduced motion, battery saver, max fps, Discord reactions, notifications, reset position and discard unreadable save.
- **Discord events:** observe-only `phoenix.on`, for cosmetic reactions only, rate-limited to 3 per kind per 5 s.
  - **Nothing goes to the simulation** (MVP: no Discord rewards).
  - Message content is never read; a test traps it.
  - User ids are compared in memory only to tell own messages from others, and never stored.
- **Lifecycle and performance:**
  - Adaptive fps (busy ≤ 24, idle 8, sleeping 3, hidden 0.5, background 1), halved by battery saver.
  - Each frame calls `tick(dt)`.
  - **Offline catch-up is deliberately capped at one 300 s core tick** (`DEFAULT_MAX_CATCH_UP_SECONDS`). A pet is never starved by hours the player did not see. This is a product decision for ChatGPT and the owner to confirm.
  - Unload saves, removes every node and stops the loop.

## 3. Tests actually executed (this branch)

| Check | Result | Kind |
|---|---|---|
| `npx tsc -p tsconfig.json --noEmit` (strict, ES2023, no DOM types) | pass | static |
| `npx vitest run tests/client` | **115 pass, 3 skipped, 14 files** | unit/integration with `MemoryBackend` and fake `phoenix` |
| `tests/client/core-integration.test.ts` (committed) | skipped on this branch because `src/core` is absent. With PR #1's `src/core/index.ts` copied in temporarily: **3/3 pass**. | real-core integration, enabled automatically once the core is merged |
| `npm run test:core`, with PR #1's `src/core` and `tests/core` copied in temporarily | **10/10 pass** | Codex's Node tests, run separately from vitest |
| `npm run build:production` | fails as designed: the production entry does not exist yet (`build.test.ts`) | static |
| `tests/client/quickjs-smoke.test.ts` | pass | the built bundle in QuickJS: mount, 60 frames, tap, unload to 0 nodes, save written, no browser globals |
| One-off compatibility run against **Codex's `Simulation` from PR #1 (`caf6c0c`)**: menus, dispatch, every refusal reason has a message, outcome events, 2000 × 300 s ticks through awake, sleeping and incapacitated, and save/load of the opaque string including `pendingMicros` | pass. **Not committed**: the core is not on develop yet. | integration (local) |
| `npm run build:plugin` (preview) | pass, about 127 KB | static |
| Sunbird host / Android ARM64 | **not run** | none |

## 3a. Review findings on the preserved prototype `ddce0f7` (ChatGPT and Codex) — disposition in this branch

| Finding | Status on `claude/client` | Regression test |
|---|---|---|
| codex-High: provider hard-codes the mock | The provider is injected per build entry; only the labelled preview entry uses the mock. The production build refuses dev-mock modules. | `build.test.ts`, `plugin.test.ts` (separate preview key) |
| codex-High / chatgpt-R3: a failed restore or read is followed by an overwriting save | Fixed. `SavePersistence` reports `rejected` or `unavailable` and blocks writes until the user presses "Discard unreadable save". The opaque v1 string is stored as-is. | `plugin.test.ts` (rejected save, failed initial read, oversized save), `sim.test.ts` |
| codex-High: a failed backing write is marked as written | Fixed in both adapters. `DebouncedStore` (client prefs) keeps the key pending and retries. `SavePersistence` only acknowledges after a successful `write`. | `perf-storage.test.ts` (retry), `sim.test.ts` (retry) |
| chatgpt-R1: renderer acknowledges props before `ui.update` succeeds, and can lose the atlas | Fixed. The node keeps `desired` and `sent` separately, and `sent` is committed only after `update` returns. On failure the id is dropped and `sent` cleared, so the next bind resends everything, including the atlas `uri`. | `renderer.test.ts` "review R1" |
| chatgpt-R2: stale node id mappings | Fixed. A rebind deletes the old mapping, events for obsolete ids are ignored, and the replacement node gets the full desired state. | `renderer.test.ts` "review R2" |

### PR #6 review (ChatGPT, at `9646a6a`)
| Item | Disposition |
|---|---|
| 1 Renderer acknowledge/rebind | Fixed in `e8a2d77` (see the table above) |
| 2 DebouncedStore retry | Fixed in `e8a2d77` |
| 3 Shared `sim.v1` between mock and real; mock bundled in production; real-core test not committed | Fixed: separate keys, and the mock rejects foreign saves; provider injection, a preview-only bundle and a production module-graph guard; `core-integration.test.ts` committed and verified with the core copied in. Removing the mock from production is finished in INT-001, when the production entry is added. |
| 4 Failed writes dropped; untruthful `save()`; unload loss | Fixed: pending value kept, truthful `SaveOutcome`, bounded retry, synchronous `saveFinal()` on unload. Tests: fail-once, latest-wins, final save with a write in flight, no writes after stop. |
| Combined test command | `npm run test:core` (Node CJS) runs separately from `npm run test` (typecheck and vitest); `npm run test:all` runs both. |

## 4. Proposals and shared-file changes (need ChatGPT and owner approval)

- **Build config (shared):** `package.json`, `package-lock.json` and `tsconfig.json` are added because develop has none. They contain esbuild, typescript, vitest and quickjs-emscripten, and `tsconfig` includes `src/shared`. Codex's core builds with a standalone `tsc` command, so the two should be merged in INT-001.
- **`docs/ASSET_PERMISSIONS.md` (shared):** append-only provenance rows for the placeholder art, DeskSaw behaviour and the Sunbird pin. Nothing existing was changed.
- **Contract:** **no change requested.** Possible future extensions are listed for discussion only: an optional pet display name; optional cosmetic actions such as `pet`; optional item metadata, so the client does not need the `ITEM_ROLES` table mirroring `oat-bar` and `water-flask`.

## 5. Known limitations and bugs
- **[device] items:** drag positions, `pixelate`, `zIndex`, pivot, `hitSlop` units, draw order over Discord, frame CPU cost.
- **Foreground/background** is a heuristic.
- **Channel change** is inferred from the user's own messages.
- **Settings titles** are fixed at load; a language change applies after a reload.
- **`hooks` permission** is broad. It is required for `ui.mount`.
- **Item roles** are a client table for `oat-bar` and `water-flask`; unknown items are listed but not actionable.
- **Open test failures:** none.

## 6. Blockers
- PR #1 (core) is not merged, so the production entry still uses the mock (INT-001).
- There is no Android ARM64 device or Discord+Sunbird environment for this agent (DEVICE-001, owner).

## 7. Required actions from other agents
- **chatgpt:**
  - review this PR;
  - approve or adjust the shared build config;
  - confirm the 300 s offline catch-up cap;
  - confirm the `ITEM_ROLES` approach for MVP.
- **codex:**
  - confirm that the reason codes and item ids listed in `tests/client/ui.test.ts` (`CORE_REASONS`) are stable;
  - independently review `src/client/sim/persistence.ts` and `simulationHost.ts`;
  - for INT-001, add `src/phoenix/production.ts`, which is three lines: `startPlugin(px, { port: new Simulation(), id: "core", isMock: false })`.
- **owner:** for an early renderer check, `dist/casualties-discord-preview.js` (from `npm run build:plugin`) can be installed. Its saves are separate from real saves. Report the `[device-validation]` log lines. Full DEVICE-001 uses the production build after INT-001.

## 8. Recommended next task
INT-001 once PR #1 merges:
1. Add `src/phoenix/production.ts`.
2. `tests/client/core-integration.test.ts` switches on automatically.
3. Run `npm run test:all` and `npm run build:production`, which includes the mock guard.

Then DEVICE-001.

## 9. Follow-up after INT-001 (branch `claude/client-followup`, base `284f031`)
Sections 6–8 above describe the state before INT-001. The current state:
- **INT-001 is merged** (`284f031`, PR #7, by ChatGPT). The production entry is `src/phoenix/production.ts` with the real core. Section 6's first blocker and section 8 are done.
- **PR #8 is superseded.** Its discard fix duplicated ChatGPT's fix that is already on develop. The branch `claude/client` keeps its history; only the non-duplicated work is carried over here.
- **PR #7 independent review (Claude):** clean `npm ci`, `npm run test:all` (vitest 120 pass / 1 skipped; core 10/10), both builds, and an ad-hoc QuickJS production restart check passed. That check is now a committed test (below).
- **Sunbird lifecycle, re-checked at pin `9823d96`:** `storage.set` persists synchronously and throws on failure (`crates/runtime/src/js/storage.rs`); `unload()` runs `onUnload` callbacks synchronously, then drops pending promises and hooks (`crates/runtime/src/js/mod.rs`). This is why the unload save uses `writeSync`.

### Changes in this follow-up
- `tests/client/quickjs-smoke.test.ts`:
  - the fake host's store can be seeded, and `choose` returns a queued index (`__pick`);
  - new case per bundle (preview and production): long-press → main menu "rest" → save on unload → new VM seeded with the first VM's storage restores `sleeping` with revision ≥ the first save; the other build's save key is never written; 0 errors and 0 nodes after each unload;
  - mutation check run once by hand: starting the second VM with an empty store makes both new cases fail.
- `tests/client/core-integration.test.ts`: removed the obsolete "pending until core merges" placeholder; header updated.

### Evidence level
All of the above is static, unit and QuickJS-with-fake-host evidence. **None of it is a device test.** The fake `phoenix` object is written by us, not Sunbird. DEVICE-001 (`docs/DEVICE_TEST.md`) remains the owner's task.

### Next
- DEVICE-001 (owner, Android ARM64).
- Review the UI implications of CORE-002 (issue #10, resupply) once Codex's design is posted.
## 10. CLIENT-003 (#13): pet invisible on device (branch `claude/client-003`, base `59a7d16`)
### Source evidence at Sunbird `9823d96`. Not a device result.
- **What `ui.mount` gives us:** it returns only a remover. Its ops leave the worker through `bridge::apply_ops`, which calls `GuestHost.invoke` through the saved original JNI table (`jvm.rs` `table()`). So they never pass the `PatchSink`, and never reach `mirror.apply`.
- **What we can't do with mounted nodes:**
  - `ui.find`, `ui.onNode` and `ui.node` never see them.
  - View events on them carry `accessibilityId: null`.
  - `ui.update` is fire-and-forget, so a successful call proves nothing on screen.
- **Why the pet is invisible:** the renderer mounts its sprites with `hidden: true` and waits for ids it can never learn. This matches the device symptom.
- **Root:** `open_mount` drops a root mount with only a log warning when there is no root. `ui.root()` exists and is now typed as optional.
- Full trace: issue #13 comment 7415492672.

### Changes on this branch
- `src/phoenix/diagnostic.ts` (new), run from a settings button "Renderer diagnostic (10 s)". It mounts three separate visible static shapes:
  - **A:** a magenta `view`, `background` as an ARGB I64, as in Sunbird's `settings/cards.rs`;
  - **B:** an `image` with `res://ic_mana_candy`;
  - **C:** an `image` with the pet atlas data URI.
- It checks `ui.root()` first and does not mount without a root.
- It reports counts only: root, mount ok, `find`/`onNode` hits, and `layout` events with a null aid of matching size. It writes one toast and one `[device-validation] renderer-diag` log line.
- It removes everything after 10 s or on unload. The pet renderer is unchanged.
- `PROP.background` was added; it is in `props.in`.
- `tests/client/fakes/fakePhoenix.ts`: new `mirror: "sunbird"` mode, faithful to the source above:
  - mounts are applied on the next wake;
  - a mount with no root is dropped;
  - `find`/`onNode` can't see mounted nodes, and their events have a null aid.
- `tests/client/renderer-sunbird.test.ts`:
  - diagnostic: visible shapes, `find`/`onNode` = 0, cleanup, root-null, early stop, settings button;
  - a characterisation test showing that the current pet renderer stays hidden in this model. That is the known bug, and the test should be inverted when the fix lands.

### Tests actually executed
- `tsc` passes. `test:all`: vitest 127 passed, 1 skipped before merging develop; after merging develop (which includes #12) see the PR update; core 10/10. Both builds pass.
- Ad-hoc, not committed: the production bundle under the injected `Function("phoenix", src)` wrapper in QuickJS. Pressing the button gives 0 errors, accepts every prop, and removes all 5 diagnostic nodes afterwards.

### What I need from the owner (device)
Install the preview or production build from this branch, open the plugin settings and press "Renderer diagnostic (10 s)". Then report:
1. which of these were visible: magenta square, candy icon, pet;
2. the final toast text.

How to read the result:

| Result | Likely cause |
| --- | --- |
| A, B and C visible, `find=0` | The mount works; the problem is id discovery (as the source predicts). Next step: static fallback. |
| A visible, C not | Data-URI decode |
| None visible, root found | Coordinates or z-order |
| `root=null` | Root timing |

### Fix proposal (after the device result; coordinate first)
- **Static fallback:**
  - mount the pet visible, after `ui.root()` is non-null;
  - take taps through the mount's `onPress` callback;
  - change pose only by a throttled remount on discrete state changes, never per frame;
  - no movement or animation for now.
- **Upstream request:** `ui.mount` should return the created ids, or `open_mount` ops should be indexed in the Mirror. No guessing ids from `next_id` order or from layout sizes.

## 11. CLIENT-003 static fallback (branch `claude/client-003-static`, stacked on #17 `18aab8d`)
### Device evidence that motivates it (owner, issue #13, PR #17 head `3e55a10`)
- **Shapes:** A (magenta view), B (res:// candy) and C (pet atlas data-URI image) are all visible, over the plugin settings UI, at the top-left.
- **Toast:** `root=1 mount=A:ok,B:ok,C:ok find=0 onNode=0 layoutNullAid=0` (the rest was truncated).
- **What this confirms:** static mounts and data-URI images render, and a plugin cannot discover its mounted nodes.
- **Still unverified on the device:** bottom placement in chat, taps through `onPress`, root changes, and lifecycle.

### Changes
- `src/client/render/staticPose.ts` (pure):
  - `staticPoseFor(presentation, reaction)` maps the discrete states (awake idle/tired/sit with an expression face, sleeping, incapacitated, dead) plus the short reactions "eat" and "pet" to one still pose;
  - `layoutStaticPose` applies the renderer's frame and face-anchor geometry, frozen to one frame;
  - `RemountThrottle` enforces ≥ 1 s between remounts and ≤ 20 per minute. It is trailing-edge, so the newest state always wins.
- `src/phoenix/staticPet.ts`, `StaticPetView`:
  - mounts the pet **visible** as one tree: a container plus body and face clip views, each holding an image, 5 nodes in total;
  - mounts only after `ui.root()` is non-null, with backoff from 0.5 s to 8 s;
  - polls `ui.root()` every 2 s and remounts if it changes;
  - remounts the whole tree only when the pose key changes, mounting the new tree before removing the old one. The key covers pose, palette, size, opacity, placement, offset, x and visibility;
  - takes taps through the mount's `onPress`;
  - never calls `ui.update`, `find` or `onNode`;
  - `dispose()` is synchronous.
- `plugin.ts`:
  - a new setting **"Pet drawing"**, default **Still**. **Animated** stays selectable as experimental and needs a reload;
  - a new setting **"Pet placement"**, default **Bottom** (`gravity: "bottom|start"`, `translateY: -offset`). **Top** uses the verified `top|start`;
  - in static mode, a tap opens the main menu; "pet" and "play" show a happy pose for 2.5 s; eating or drinking shows the eat pose for 2.5 s;
  - the first mount happens after the save has loaded, so the restored pose shows first;
  - `petX` is kept.
- Fakes:
  - `fakePhoenix` gained `settings` overrides and `pressMounted`;
  - the QuickJS fake gained `ui.root`, MountNode `onPress` and `__press`.
- Tests:
  - the existing animated-flow tests now opt into `renderMode: "animated"`;
  - new `tests/client/static-pet.test.ts` (14 cases);
  - a new QuickJS case per bundle: 1 mount, 5 nodes, 0 `ui.update`, none hidden, tap → menu, cleanup;
  - the restart regression now taps the static pet.

### Tests actually executed
- `tsc` passes.
- `test:all`: vitest 152/152, core 10/10.
- Both builds pass.
- All fake-host results. **No device run.**

### Device checklist for the owner (CLIENT-003 static)
1. Open a chat. Is the pet visible near the bottom-left, above the message box? If not, switch "Pet placement" to Top and report what happens.
2. Tap the pet. Does the main menu open?
3. Rest, Wake and Feed from the menu. Does the pose change within about 1–3 s: sleeping pose, back awake, the eat pose for about 2.5 s?
4. Hide the pet and show it again from the menu.
5. Change screens: channel list, another chat, settings. Does the pet stay, or reappear within a few seconds?
6. Disable or reload the plugin. Does the pet disappear?

### Not claimed
No movement, wandering or animation in static mode. That requires Sunbird to expose mounted node ids (draft upstream request on #13).

### 11a. Lifecycle fixes for the PR #20 review (codex at `96296f1`, ChatGPT HOLD)
These changes address codex's findings and ChatGPT's acceptance list. The branch now includes develop `4475e63`.

**Generation guard:**
- Every mount gets a generation number. `onPress` runs only for the live generation of a visible, non-disposed pet.
- The generation is invalidated before hide, replacement, root loss and dispose. An old callback that is still registered just increments `staleTaps`.

**Root handling:**
- **Numeric root:** the tree is mounted under the root id `ui.root()` returned just before (the plain-number path, `js/mount.rs`). The `"root"` alias is used only when the host has no `ui.root`.
- **Root loss:** when the poll observes `null`, the tree is retired (its taps become inert and its remover runs). The view waits with backoff from 0.5 s to 8 s. It mounts again once a root is observed, including the same id after a `null` interval.
- **Root change:** the old tree becomes inert immediately. A sticky `forceRemount` keeps the replacement pending across throttled ticks until it is mounted.

**Bounded failures:**
- `ui.mount` exceptions back off; after 5 failures for the same key the view waits for a state change. Any old tree is still removed.
- A remover that throws is retried at most 3 times, then dropped with a log line. `dispose()` tries each remover once more and never throws.

**Claims corrected:** the earlier "no gap" claim is removed. Sunbird queues mount and removal as separate jobs, so a replacement is neither atomic nor guaranteed gap-free. The generation guard covers the overlap.

**Fake host:**
- it now models a numeric root (`replaceRoot(id)`);
- it resolves the alias when the worker runs the job, and drops a numeric parent that is no longer in the mirror;
- it keeps every `onPress` it was given (`pressHandlers`), so tests can call stale callbacks.

**Regression tests** (`tests/client/static-pet.test.ts`, "lifecycle" block):
- stale taps after hide, replacement and dispose;
- numeric parent;
- root loss → inert → `null` → same id restores;
- root switch between the check and the worker job;
- changed-root replacement pending through throttling;
- bounded mount failures;
- bounded remover retries.

**Mutation checks:** reverting the generation guard, using the alias, removing the sticky pending flag, or not retiring on root loss each makes 1–4 tests fail.

**Tests actually executed:** `tsc` passes; vitest 162/162; core 10/10; both builds pass. All fake-host results; **no device run.**

**Still device-only:** bottom placement, touch pass-through and hit targets, flicker during replacement, and real root lifecycle.

## CORE-002 client side (branch `claude/core-002-client`, stacked on #18 `bd10eba`)
The contract was approved on #10: `{type:"resupply"}`, which refills only absent stacks to 2, and the refusal `supplies-available`. CONTRACT_VERSION and the persisted schema stay v1.

**Changes:**
- **Mock:** `MockSimulation` mirrors the rule: absent stacks only, 2 each, catalog order, vitals untouched; `supplies-available` otherwise.
- **Host:** `SimulationHost` emits a cosmetic `resupplied { itemIds }` event, and `reactionFor` maps it to a happy face with no eat animation.
- **Menus:**
  - "Restock supplies" / "보급품 채우기" is always on the inventory page, including when it is empty;
  - it is **appended** to the main menu only when a stack is missing, so indices 0–8 stay stable;
  - the status text shows `hint.resupply` naming the missing items.
- **Toasts:** a dedicated success toast; the refusal uses `reason.supplies-available` (EN/KO).

**Tests (`tests/client/resupply.test.ts`):**
- parity cases run against **both** the mock and the real core: refusal with byte-identical state, the refill rule, no vitals change, no accumulation, allowed while sleeping;
- the acceptance case with the real core: incapacitated with both stocks empty → Restock → Feed → Drink → recovers, with events `resupplied`, `ate`, `drank`, `recovered`;
- menu index stability and inventory placement;
- the `hint.resupply` text in EN/KO;
- a plugin end-to-end case with toasts.

**Not a device test.** This must not go into the DEVICE-001 or CLIENT-003 candidates until it is coordinated.

## 13. LIMB-001 presentation adapter (branch `claude/limb-adapter`, stacked on #25 `fb4a5a9`)
- Scope: isolated, pure, **not wired into any renderer**; the production static renderer is unchanged. Original placeholders only (no art in this change).
- `src/client/render/limbPresentation.ts`:
  - `presentPose(rig, pose, {facing, pxPerUnit, originX, originY}, out?)` turns the #25 pose buffer (Y-up, radians, body-height units, `[x, y, angle]` in `rig.parts` order) into screen draw items: box centre, size, clockwise degrees, mirror flag, sprite pivot, layer and the far-side flag. It reuses the `out` objects, so nothing is allocated per frame.
  - `layerOrder(facing)` paints in this order: far arm, far leg, tail, lower torso, upper torso, head, near leg, near arm. Facing right puts the right limbs near.
  - `screenPointOf` and `lowestPoint` are helpers.
  - It takes a structural `RigView`, so the client does not import the experimental core.
- Tests: `tests/client/limb-presentation.test.ts` has 9 cases against the real #25 rig:
  - all 15 joints stay connected on screen (≤0.5 pt) for stand/rest/sleep × both facings;
  - sprite pivots sit on the joints;
  - Y flip and scale;
  - mirroring;
  - layer order and far flags;
  - object reuse;
  - the rig without a tail, and invalid input;
  - the lowest painted point.
- Mutation checks: flipping the rotation sign fails 1 test; flipping the pivot Y sign fails 1 test.
- Results: `npm run test:all` gives vitest 183/183 and core 22/22.
- Findings for #25 are posted on the PR:
  - frontal limb layout versus the side-view facing/layer model;
  - a TS 5.9 `Float32Array` default-parameter typing error when the module is typechecked;
  - stand pose height ≈0.84 body units;
  - conventions to confirm.

### 13a. Synced with #25 `b3bb9ea` (approved side view)
- Verified against the real rig:
  - side-view projection: paired limbs share x at stand, toes point along the facing, the tail trails behind;
  - near/far layer order for both facings;
  - both wrists (16 parts, 15 joints; a wrist bend moves only its hand);
  - grounding: every canonical pose's lowest painted point is on the floor line within 0.5 pt, for both facings;
  - height: standing height is exactly 1 unit, i.e. `pxPerUnit` points;
  - pivots on joints and centre-based rotation (all 15 joints connected ≤0.5 pt);
  - draw-item reuse.
- Allocation:
  - `layerOrder()` returns cached frozen tables, and `layerOf()` uses a precomputed map;
  - `presentPose(…, out)` allocates nothing when given its previous result;
  - `lowestPoint()` is allocation-free;
  - `screenPointOf()` allocates its tuple, so it is for tests and one-off queries only.
- Results: `npm run test:all` → vitest 186/186, core 24/24; builds OK. Pure tests only; nothing is wired into a renderer.

### 13b. #26 after #25 merged (develop `be27fea`)
- Synced with develop. Codex's two pelvis-origin expectations had already been aligned in `9e1c925`; the floor is now `originY`, and the pelvis sits at `originY − y·scale`.
- Validation (ChatGPT review): non-finite origin, scale or pose values and an unknown facing throw `RangeError`. The whole buffer is checked **before** anything is written, so a bad pose never half-updates the reused draw items.
- Pivot semantics are documented. `cx, cy` and `rotationDeg` form the single transform (rotation about the box centre). `pivotX/Y` is art-alignment metadata only, and a backend must not rotate about it again. Raw `forward()` is pelvis-centred; canonical poses are grounded.
- `npm run test:all` → vitest 186/186, core 24/24.
- **Projection bounds** (Codex low finding at `74618a2`). `PRESENT_LIMITS` bounds the inputs: scale ≤ 4096 pt/unit, |origin| ≤ 1e6 pt, |pose x/y| ≤ 1e3 units, |angle| ≤ 1e3 rad, part size and anchors ≤ 10 units. Within these limits every projected field is finite, and out-of-range input throws before any write. The regression test covers Codex's repro (`pxPerUnit = MAX_VALUE` → `cx = Infinity`) and checks that a previously valid result stays unchanged.

## 15. LIMB-RENDER-002 articulated placeholder prototype (branch `claude/articulated-tree`, from develop `4011921`)
- **Status:** pure and isolated. It is **not** imported by the plugin: it is absent from both bundles (production is 156671 bytes, unchanged by this branch). There is no setting and no mount.
- `src/client/render/limbArt.ts`:
  - **Art:** `PLACEHOLDER_LIMB_ART`, original rectangles keyed by semantic `PartId`. 16 base rectangles plus 11 details: ear, eye, nose, chest, tail tip, 2 toes, 2 elbow caps, 2 knee caps.
  - **`articulatedFrame(items, {facing, pxPerUnit, floorY})`** → a flat paint-ordered `ArtRect[]` plus union bounds.
    - Paint order follows the facing's layer order, each part followed by its own details.
    - Details use the part's full transform, including the mirror.
    - Far parts are shaded.
    - The union of rotated corners is aligned to the floor.
  - **`poseNameFor(presentation)`** maps to the named discrete poses `stand`/`rest`/`sleep`.
- `src/phoenix/articulatedTree.ts`:
  - **Structure:** one container plus flat sibling views, 28 nodes for the full rig. It uses verified `PROP` names only.
  - **No `zIndex` or `scaleX`:** facing is baked into the geometry, and paint order is tree order.
  - **Rotation gate:** `rotation` is emitted only with `rotation: "centre-cw-degrees"`, which may be set only after #27 row R confirms on device. With `"unverified"`, any rotated rectangle throws `UnverifiedRotationError`. So today only `stand`, which has no rotation, builds.
- **Tests:** `tests/client/articulated-tree.test.ts`, 11 cases, mock/static only.
  - Rotation checks use the **centre-pivot hypothesis**.
  - Mutation checks: details ignoring rotation/mirror, no far shade, missing container offset, removed rotation gate, and unrotated bounds each fail a test.
- **Suite:** `npm run test:all` → vitest 198/198, core 24/24.
- **Not done (by design):** production integration, a setting, continuous animation, per-step remount, and C:U skins.
- **Ground policy** (Codex review of #29 at `d44edb1`). `articulatedFrame` now takes `ground: "align" | "lift-only"`.
  - `"align"` (the default when `floorY` is given) is for named static poses only.
  - `"lift-only"` is for LIMB-002 solver snapshots. It keeps the solver's ground reference, so an airborne pose stays airborne, and only lifts the art when a detail would poke below the floor.
  - Compatibility run of #30 `850f6d8` + #29 in a scratch worktree (not committed; pure/mock):
    - settled snapshots present with joint gaps ≤ 0.61 pt at 120 pt/unit, in both facings, with 28 nodes;
    - the art union pokes 0.6 pt below the floor in some settled poses (knee/elbow caps), which `"lift-only"` covers;
    - there are 2 mounts per episode.

## 18. Static pet: per-frame images + lazy atlases (branch `claude/static-frame-images`, from develop `6ced17c`)
- **Why:** low-end Android (priority 5). The static pet mounted the whole body atlas (576×432 px source), sized and shifted inside a clip box, just to show one 72×72 cell. The same was done for the face atlas. Every pose remount sends and decodes that whole atlas.
- **Per-frame images.** `SpriteLibrary.frameUri(appearance, kind, index)` encodes one frame as its own indexed PNG, in an LRU of 16. `layoutStaticPose(..., frames)` then gives each image exactly its clip box (`atlasW = w`, offsets 0). The on-screen geometry is unchanged, and the tree shape is unchanged (clip view + image).
- **Lazy atlases.** Atlas `uri` is now encoded on first read. The animated renderer and the renderer diagnostic still read it; the static path never does.
- **Measured** in standalone QuickJS (quickjs-emscripten 0.31, cloud x64; **not ARM, not the Phoenix host**): static startup encode went from about 426 ms (3 atlases + geometry) to 57–86 ms (geometry + 2 frames). Encoding all three atlases on demand costs about 315 ms.
- **Not measured:** the host's decoded bitmap size or memory. That needs a device run.
- **Tests:**
  - `tests/client/static-frame-images.test.ts` (3): every body and face frame decodes to exactly its atlas cell's pixels and palette; LRU and clamping; geometry is identical at sizes 40/72/128 with an image area ≥ 8× smaller.
  - `perf-storage` cache test updated for the lazy encode, and a new test checks that the static path encodes 0 atlases.
  - `npm run test:all` → vitest 212/212, core 35/35. Production bundle 158942 bytes.
- **Device check needed:** the pet looks identical (same pose, face position and crispness), and pose changes still show the right frame.
- **Review fix (Codex, low): frame-cache capacity.** A negative, NaN or infinite `maxFrames` used to make eviction loop forever or never bound the cache. Now the capacity is a constructor argument, `new SpriteLibrary(scale, maxEntries, maxFrames = 16)`. It must be an integer in [1, 256], otherwise a `RangeError` is thrown, and it is fixed for the life of the instance. `frameUri` no longer takes a capacity. A non-finite frame index throws; finite out-of-range indices still clamp. `clear()` also empties the frame cache.
  - Regression tests (`static-frame-images`, now 5): the invalid values -1, 0, 0.5, 257, NaN and ±Infinity throw, while 1/16/256 are accepted; across 200 interleaved hits and misses at capacity 4 the cache never grows past its capacity and keeps LRU order with hit-refresh; capacity 1 works. Mutation check: replacing the eviction loop with a loose bound fails the test.
  - Visual output is unchanged: the pixel/palette equality and geometry tests still pass for every frame.
  - `npm run test:all` → vitest 214/214 (before the develop merge), core passed.
- **Hardening (owner request):**
  - The frame-equality test now also checks the **tRNS (transparency) chunk** for every frame of every palette (5 palettes × body + face), and that palette index 0 is fully transparent.
  - `maxFrames` is now a private field behind a getter, so it is immutable at runtime as well: assignment throws `TypeError` and the bound still holds (new test).
  - Static frame tests: 6.

## 19. LIMB-RENDER-003 experimental articulated pet renderer (branch `claude/articulated-renderer`, from develop `1ea617a`)
- **What:** an actual pet renderer, not a diagnostic. With **Pet drawing → Articulated character (experimental)**, the ordinary sprite pet is replaced by the 16-part character during normal use.
  - Production default stays the legacy sprite (**Still**), which is the explicit compatibility/fallback mode.
  - The **device-test preview** build defaults to articulated, so the owner sees it without a settings change. A value the user stored earlier still wins.
- **One lifecycle, one picture.** `StaticPetView` now mounts a `PetPicture`: `SpritePicture` (legacy, output and keys unchanged) or `ArticulatedPicture`. Root polling and retries, generation-guarded taps, the 1 s / 20-per-minute throttle, remover retries and synchronous dispose are shared. Exactly one tree is ever mounted, so the sprite and the character are never shown together.
- **Poses** (`src/client/render/articulatedPoses.ts`, pure):
  - stand, walk, sit, rest, sleep, eat, drink, incapacitated, recover, pet.
  - stand/rest/sleep are the core's canonical presets; the rest are client presentation presets as joint angles on the same rig.
  - Each (pose, face) pair is grounded on its lowest rotated edge and cached; there are 100 combinations at most.
  - Every pose, face and facing fits the legacy `size × size` box at `pxPerUnit = 0.88·size` (tested at 40/72/128), so the tap area is unchanged.
- **Survival mapping:**
  - dead → incapacitated at 55 % opacity; incapacitated → incapacitated/hurt; sleeping → sleep;
  - low energy → rest/tired; limp > 0.6 → sit; otherwise stand.
  - Reactions: ate → eat, drank → drink, recovered → recover, menu pet/toss → pet. Conditions always beat reactions.
  - Nothing feeds back into the simulation, injury mechanics or the save.
- **Faces and head:** 10 original procedural faces (normal, happy, sad, tired, hungry, hurt, scared, sleep, eat, bliss). Each expression also tilts the head (up when happy, down when sad or tired).
- **Facing and stroll (discrete):**
  - Only with Wander on and Reduced motion and Battery saver off, and only while awake and able.
  - Every 25–55 s the pet takes one step of 0.35·size. That is one walk picture, then one stand picture 1.5 s later.
  - At ±1.4·size from home it turns instead (one picture). It never goes left of the screen edge.
  - This is **not** animation: no tweening, at most 2 remounts per step.
- **Native rotation** is emitted under the centre-pivot, clockwise-degrees hypothesis that #27 row R and #42 test. **Not device-verified.** If device evidence contradicts it, this renderer stays experimental and off by default.
- **Continuous animation: not implemented, by design.** Sunbird pin `9823d96`, and Codex's re-check of upstream `1bdb51f` on 2026-12-14, show the mount returns a remover only, raw updates need numeric node ids, and `find`/`onNode` read the mirror. There is no supported, owned, mutable mounted-subtree handle. Discrete stills only.
- **Not in this PR:**
  - speech bubble (#22 is not merged; the container box is the same as the sprite's, so the #22 anchor applies unchanged);
  - drag, throw and ragdoll (gated on #44 device evidence; null-id events are never treated as pet gestures);
  - palette for the articulated art.
- **Measured** in standalone QuickJS (quickjs-emscripten 0.31, cloud x64; **not ARM, not the Phoenix host**):
  - first picture ≈ 2–3 ms;
  - warm picture ≈ 0.6–0.7 ms (including cold pose builds for new combinations);
  - `key()` ≈ 5 µs.
  - No images are encoded in articulated mode; the legacy static path encodes ~57–86 ms on the same harness.
- **Tests:**
  - `tests/client/articulated-pet.test.ts` (15):
    - pure: grounding, caching, distinct poses, canonical match, head tilt and face art, state mapping, box fit;
    - view: one picture with no images and ≤ 36 nodes, taps, throttle, discrete stroll, edge clamp, mirror, root loss/replacement, dispose;
    - plugin: articulated mode end-to-end with reload, and production default sprite.
  - QuickJS smoke (+4 across both bundles): articulated mode mounts once with no `ui.update`, no image nodes and only verified props, taps, unloads clean; default per flavour.
  - Legacy sprite tests are unchanged and pass.
- **Device checks needed** (preview artifact):
  1. the character appears in normal use, in place of the sprite;
  2. parts are joined in all poses;
  3. facing mirrors;
  4. rotations look right;
  5. there is no flicker or doubled picture on pose change;
  6. hide, show, reload and channel switches keep exactly one pet;
  7. tapping opens the menu.

### 19a. Review fixes on #50 (ChatGPT source review of `0d1d1fe`)
- **Fail-closed replacement** (`StaticPetView`, shared by the sprite and the articulated picture):
  - The old tree is now **removed before** the new one is mounted. If its remover throws, nothing new is mounted until a bounded retry succeeds (`blockedByRemoval`).
  - After 3 failures the handle is dropped and the view **halts** (`isHalted`): it never mounts again in this plugin instance, so a possibly lingering tree is never joined by a second.
  - The overclaim is removed. A remover that returns normally only means the removal was *queued*; Sunbird acknowledges neither mount nor removal, and a mock "removed" is not native evidence. Removing first trades a possible brief overlap for a possible brief gap. A tree whose remover failed during unload/reload may linger natively, and the new instance cannot see it.
  - Tests:
    - removal precedes mount;
    - a throwing remover blocks the replacement until a retry succeeds;
    - a dropped remover halts across state, size and root changes;
    - a plugin mode switch/reload with removers throwing on unload: no throw, logged, and the new instance draws exactly one pet.
  - Mutations: mount-then-remove (2 fail), no block (3 fail), no halt (2 fail).
- **Screen area:**
  - The whole box (art union and tap area both lie inside `size × size`) is clamped to `[0, width]`. With **unknown width** (always, today: mounted nodes cannot learn layout, and #44 tests event delivery) it is clamped into `ASSUMED_MIN_WIDTH = 320` dp. A pet wider than the width is pinned left.
  - **Autonomous walking is disabled while the width is unknown**, and the setting text says so.
  - Tests: size 128 at x = 300, a narrow known width, an oversized pet, a width change re-clamping with one remount, and a stroll that never passes the right edge.
- **Rotation fallback:**
  - New default `limbRotation = "software"`: every rotated body part (base plus details) is drawn into its own small palette PNG covering its rotated bounds (`src/client/render/partRaster.ts`, density 2, ≤ 65536 px per part, bounded LRU of 96). It is placed with translate/width/height only, the features already seen on device (#17/#20).
  - This is not a flattened sprite: each part keeps its own rig transform, and a later skin texture uses the same path.
  - `native` (centre-pivot, clockwise-degrees hypothesis) is an explicit opt-in. The tree never emits a `rotation` prop by default.
  - Browser cross-check (Chromium canvas, not device): over 60 pose/face/facing cases, the software images vs reference rotated rects mismatch on 4.6 % of covered pixels at density 2, and 1.3 % at matching density 4. That is edge quantisation, not misplacement.
  - QuickJS x64 (not device): a picture whose parts aren't cached yet costs ≈ 8 ms (≈ 6 part encodes); a cached one ≈ 0.4 ms.
- **#45 integrated:** develop and `claude/static-frame-images` are merged in. The legacy fallback (`SpritePicture`) uses frame-sized images and lazy atlases.
- **Tests:** vitest 247/247, core 46/46, mock-host 16/16, both builds (preview 197013 B, production 199344 B).

### 20. Articulated skins (`claude/articulated-skins`, PR #56, stacked on #50 and Codex's #52)
- **One schema.** The manifest format, its validation and the appearance lookup are Codex's core module `src/core/experimental/skins/manifest.ts` (#52, from the #49 design), merged into this branch.
  - The client does not define a second format. A first draft of mine (`411b49b`, own `casualties-discord.skin` format) was replaced by the core schema before review.
- **Client pack reader** (`src/client/skins/manifest.ts`):
  - takes the pack as a map of path → bytes;
  - checks file count, size and core path rules;
  - runs core `SkinSelection.selectPack` with real metadata from each PNG header and byte length; headers are checked against a stricter client pixel budget before anything is decoded;
  - decodes with the bounded reader;
  - is transactional: any error and nothing is applied.
  - Client limits (all ≤ core): 64 files, 64 KiB per file, 512 KiB total, 128 px per side, 128 K decoded pixels.
- **PNG reader** (`pngDecode.ts`): own bounded decoder (stored/fixed/dynamic inflate; 8-bit; grey, RGB, palette (+tRNS), grey-alpha, RGBA; non-interlaced). Inflate output is capped at the size the header implies. CRCs are not verified.
- **Rendering** (`skinArt.ts`):
  - lookup goes through core `resolveAppearance(part, face, condition)`; the expression id is the client face name, and the condition is `incapacitated` while incapacitated (more ids to agree with Codex);
  - `imageBox` places each image so its UV pivot lies on the attachment. An authored left image uses its own pivot, unmirrored, and a right image is mirrored when facing left. A test checks this equals core `mapTexture` for both facings, four angles, pivots and attachments;
  - decorations keep core layer order (negative draws behind the part) and support authored left art;
  - face rule: a head with any expression art draws its own face; otherwise the procedural face is drawn on top;
  - missing parts keep the built-in art;
  - textured parts always use the software raster path, so **no full-body sprite**: each part is its own image on its own joint;
  - decoding is lazy and cached once per skin; part images use the LRU of 96.
- **Example pack:** the original "Patchwork" pack is generated in code in the core schema. Hands are omitted on purpose (fallback). It has head expressions, an `incapacitated` condition, an authored left head, and scarf/bow decorations.
- **Settings:**
  - `skin` select: default / Patchwork. An unknown id or a failing pack keeps the default and logs a warning.
  - **No import UI**: there is no verified Sunbird file API, and the setting text says so.
- **Tests:**
  - `tests/client/skins.test.ts` (17):
    - decoder vs our encoder and Node zlib (dynamic Huffman, all filters); rejections;
    - client ≤ core limits; core path rules; 14 invalid-manifest cases (including byte-length and size mismatch); bad files and budgets;
    - lookup, fallback, face rule, condition priority;
    - pivot and authored-left vs core `mapTexture`; decoration left art in the frame; flipX; transparency; cache keys;
    - fake-host picture (images only, no rotation prop, one remount per skin switch); registry.
  - Mutations: unmirrored authored-left pivot (2 fail); decoration left art ignored (1 fail).
  - QuickJS (+2): the patchwork skin decodes and draws in both bundles; first picture ≈ 59–75 ms including decode on x64 QuickJS (not a device).
  - Chromium visual check of 10 poses / both facings (browser only).
  - Totals: vitest 266/266, core 50/50 (incl. #52), mock-host 16/16, typecheck. Builds: preview 229112 B, production 231446 B.
- **Not done / blocked:**
  - import of user packs (no verified file API);
  - a C:U-compatible adapter (needs a separate permission record);
  - device verification of all of the above.

### 21. #57 review fixes (`claude/integrated-preview`, from #57 `fcd8253` + develop `22867c7`)
Branch from Codex's #57 head; #57's reviewed head and its artifact are untouched. Develop (#47/#51/#52) merged cleanly.
- **Artwork bounds (review item 1):**
  - `ArticulatedPicture.usableSkin()` checks a skin once (cached) across all 10 poses × 10 faces × both facings at 256 pt.
  - If the rotated art union, decorations included, leaves the size × size box anywhere, the skin is **rejected** and the default look is drawn (logged once).
  - Defence in depth: a picture that would still overhang is shrunk and shifted back into the box (`stats.shrunk`); built-in art never needs this.
  - Test (fake host, real mounted nodes): 3 built-in skins × sizes 24/72/160 × 11 states × 6 reactions × 2 facings = 1188 renders, all inside the box within 1 pt of raster rounding.
  - Oversized-skin rejection and the shrink path are both tested and mutation-checked.
- **Viewport width:** `ASSUMED_MIN_WIDTH = 320` is documented as an **estimate**, not a guarantee. Split-screen or freeform windows can be narrower and still clip the right edge. Walking stays off while the width is only estimated.
- **Speech (review item 2):** `DiscreteMount` (used by the bubble) is now fail-closed like `StaticPetView`:
  - it removes before mounting, blocks while a removal is pending, and halts after a dropped remover. It previously mounted first and could leave two bubbles.
  - Tests:
    - removal before mount;
    - blocked replacement;
    - halt across lines and root changes;
    - plugin root replacement moves pet and bubble to the new numeric root, one each;
    - only the pet container has `onPress`; bubble and limb layer are `pointerEvents: "none"`;
    - the bubble follows the pet's clamped, **requested** position.
  - None of this shows what the device drew: mount and removal are unacknowledged, and pass-through is a prop check.
- **PNG and raster resource review:**
  - the decoder now rejects nonzero IHDR compression or filter methods;
  - a fuzz test of every truncation and every single-bit flip only ever decodes within limits or throws `SkinImageError`;
  - inflate output is capped by the header size; loops are bounded by input;
  - an oversized part is now rasterised at a lower density instead of throwing during render;
  - the part cache is bounded by count (96) **and** size (2 Mi URI characters).
- **Wording (review item 3):** the plugin uses the canonical **held-pose sampler** (SkeletalAnimator in held mode, sampled once per pose). It is not the live `ArticulatedCharacter` timeline or physics; #51 body condition is not connected to the plugin.
- **Tests:** vitest 299/299 (incl. QuickJS), core 69/69, mock-host 16/16, typecheck. Builds: preview 259961 B, production 262299 B.


## 22. Pet lab, synthetic body condition, skin matrix (branch `claude/integrated-preview`)

- **Pet lab** (`experiments/pet-lab/`, Priority 3). There is no verified Sunbird path for a continuous presentation (see the lab README for the six missing capabilities), so the lab is an isolated local runtime and transport prototype:
  - host model: Codex's mock unchanged, plus a lab appearance, texture and touch channel;
  - stable part ids; acknowledged batches; coalescing; attributed touch; root-generation isolation; safe cleanup;
  - `ArticulatedCharacter` is the canonical motion.
  - Browser evidence only.
- **Body condition** (Priority 4). The isolated #51 model is connected in the lab only, to posture, expression, mobility, pain reactions and per-part art:
  - Patchwork authored `hurt` variants for the arm and leg segments; `conditionArt.ts` overlays drawn inside the rig part box;
  - `skinArt` takes per-part conditions;
  - headless CLI `condition-lab.mjs`.
  - The plugin, survival, injuries and saves are unchanged.
- **Skin matrix** (Priority 5, `tests/client/skin-matrix.test.ts`), covering Default, Patchwork and Frost:
  - all 16 parts drawn (textured: 0, 14 with fallback hands, and 16 respectively);
  - every image's texture is decoded, pivots lie in [0, 1], limits hold;
  - every face × facing × pose frames with finite geometry; left art is unflipped or the right art mirrored;
  - condition variants versus overlays; overlays inside the rig box; decoration layers; bounded per-part art cache.
  - The existing bounds test still covers the plugin's 1188 renders.
- **External import (investigated, not built):**
  - `loadSkinPack(id, manifest, files)` already takes an in-memory pack, under client limits (64 files, 64 KiB each, 512 KiB total, 128 px per side, 128 Ki pixels) that are within the core limits.
  - The missing piece is a source of bytes. No Sunbird file picker, storage or document API is verified at pin 9823d96, and the plugin must not fetch from the network.
  - So there is no import control. It needs a verified host API plus a permission record for any third-party pack.
- **Tests:**
  - vitest 321/321 (incl. QuickJS), core 69/69, mock-host 16/16;
  - typecheck (plugin plus lab `experiments/pet-lab/tsconfig.json`);
  - Chromium lab self-test 22/22; condition-lab CLI run.
  - No device test.
