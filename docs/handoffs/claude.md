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

## 12. DIALOGUE-001 speech bubble on the static renderer (branch `claude/dialogue-bubble`, stacked on #20 `35025e1`)

Task: Priority 3 of the 2026-12-05 assignment: native speech bubble using the merged `DialogueEngine` (#15), no per-character remounting, discrete text while Sunbird 9823d96 cannot update mounted nodes.

Changes (client/phoenix/locales/tests only; core and the engine are unchanged):
- `src/phoenix/discreteMount.ts`: the PR #20 mount lifecycle (generations, numeric root, root loss/restore, pending replacement through the throttle, bounded mount/remover failures, synchronous dispose) extracted unchanged so pet and bubble share one implementation. `StaticPetView` now delegates to it; its 23 tests pass unchanged and log lines keep the "static pet" prefix.
- `src/client/render/speechPresenter.ts` (pure; kept out of `src/client/dialogue/`, which ChatGPT owns per #15): wraps the engine; `current()` is null while the engine is typing and the complete line once typing finished, so each line is at most one mount and one removal. Extra rate limits on top of the engine cooldown: 12 s between ordinary lines, 4 s between priority lines (alternating eat/pet bursts), at most 4 lines per minute; passive mood lines every 90–240 s only when silent; time steps split to ≤1 s with a 10 s catch-up cap.
- `src/phoenix/speechBubble.ts`: `view > text` tree beside the pet (above it at the bottom placement, below it at the top), `pointerEvents: "none"`, no `onPress`. Text props are those Sunbird's own native text uses at the pin (banners.rs/tabs.rs: `text`, `color` I64, `fontSize`, `fontWeight`, `lineHeight`, `maxLines`, `ellipsize`; container `background` I64, `radius`, `padding`); every name checked in `ui-mobile/src/props.in` and added to `PROP`/`VERIFIED_PROP_NAMES`. Plain text only, control characters flattened, 160 code points max.
- `plugin.ts`: static mode only. Triggers: `start` after load; ate → EatOk, drank → drank, wokeUp, recovered, refused feed/drink `stat-full` → Full, pet/toss → pet (all priority, still rate-limited). Asleep, incapacitated or dead → quiet and cleared. Language change swaps EN/KO pools. Disposed in `stop`. Animated mode has no bubble.
- Setting `speech` (switch, default on) with EN/KO strings. No custom dialogue import yet (SKIN-001 format is still under review).

Tests actually run (local, fake host / QuickJS; NOT device): `npm run test:all` → typecheck OK, vitest 178/178 (new `tests/client/speech.test.ts` 14 cases; QuickJS static case now expects pet + bubble, plus a speech-off case for both bundles), core 10/10; `build:plugin` 167480 bytes, `build:production` 169823 bytes. Mutation checks: showing partially typed text fails 4 tests; removing the presenter rate limit fails 1.

Limitations / device gates (DEVICE-001): text node rendering inside an absolute view without a height; bubble position and width (180 pt, anchored at the pet's left edge; no screen width is known in static mode, so it may overflow on the right); taps passing through `pointerEvents: "none"`; replacement flicker. In static mode the plugin loop runs every 2 s, so a line appears up to ~2 s after it finished "typing"; the engine holds lines ≥2 s, so each line is still shown at least once.

Next: device check of the bubble together with #20; custom dialogue import after the SKIN-001 format decision.

### 12a. Review fixes on #22 (codex review at `1143f03`)
- **Orphaned bubble after hiding (medium, fixed).** Every static-pet config change, including the menu's hide/show, `showPet`, size/placement settings and palette, now goes through one helper, `setStaticPet`. That helper calls `syncSpeech()` in the same call, so hiding the pet removes the bubble synchronously, with no loop tick in between. Regression test: `hiding the pet from the menu removes the bubble in the same call, without a loop tick`. It asserts that `debug.frames` is unchanged and runs only `flushMounts()` (the host worker). With the old direct `staticPet.setConfig` call, the test fails.
- **Right edge / narrow screens (device gate, mitigated).** No viewport query was added: Sunbird 9823d96 gives the plugin no verified way to read the screen width. `bubbleLeft()` now aligns the bubble's right edge with the pet's right edge, and its left edge is clamped at 0. As a result the bubble never extends past `max(180 pt, pet right edge)`, so it is clipped on the right only if the pet itself is clipped or the screen is narrower than 180 pt. Taps still pass through via `pointerEvents: "none"`, and the DiscreteMount guarantees are unchanged.
- Synced with develop `e61d2fa` (#18, #21, #24 merged); the only conflict was additive, in the handoff. `npm run test:all` → vitest 192/192, core 14/14; builds: preview 169785 bytes, production 172173 bytes. Fake host only.
