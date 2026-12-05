# LIMB-RENDER-002 — Rendering the 16-part placeholder character (proposal)

Author: claude. Status: **proposed** for review by ChatGPT (architecture) and Codex (rig/solver interface). Design only: no source, contract, setting or asset changes until approved.
Basis: develop `be27fea` (LIMB-001 rig), PR #26 adapter (`544312f`), PR #27 transform diagnostic (`27bc8f6`), Sunbird pin `9823d96`.

## 1. What is fixed by the host (pin 9823d96)
- `ui.mount` returns only a remover. Mounted nodes are not in the Mirror, so node ids are never learned and **nothing can be updated in place**.
- A picture change therefore means one remove plus one mount. That is acceptable for **discrete** poses, and is **forbidden per frame**: no per-frame or per-physics-step remount, no `ui.update` guesses, no viewport APIs.
- **Continuous animation stays disabled.** It is a hard-coded `false`, not a user setting. It is re-opened only when a supported native update path is verified on device with the pinned (or a newer, re-pinned) Sunbird.

## 2. Pipeline (pure until the last step)
```
model.pose(name) ─▶ presentPose(rig, pose, {facing, pxPerUnit, origin}) ─▶ DrawItem[16]
                 ─▶ articulatedTree(items, art)  (pure, new, src/client/render/)
                 ─▶ DiscreteMount.show(tree)     (existing lifecycle from #22)
```
- **Flat, not nested.** All 16 part views are siblings under one container, each with its own screen transform from `presentPose` (`translateX/Y = cx − w/2, cy − h/2` relative to the container, `rotation = rotationDeg`). This does not depend on nested transform composition, which the #27 chain row only *observes*.
- **Paint order = tree order** (`layerOrder(facing)`). Do not rely on `zIndex` among siblings unless #27 row L confirms it.
- **Rotation** is about the view centre, applied once (#26 contract). If #27 row R shows a **corner** pivot instead, add an analytic per-item translation correction behind a verified constant. Never guess. If rotation is broken or not in degrees, the articulated renderer stays off.
- **Mirror.** Geometry is already mirrored by `presentPose`. Part art is drawn from shapes that are symmetric in local X, or mirrored by building the art's child offsets mirrored. `scaleX: -1` is used only if #27 row M confirms it.
- **Grounding.** `originY` is the floor line. The grounded presets put the lowest point on it (tested).
- **Bounds.** `PRESENT_LIMITS` makes every projected field finite. The pet size setting caps `pxPerUnit` far below the limit.

## 3. Original procedural placeholder art
- The art table is keyed by stable `PartId` and holds plain views only: `background` + `radius` (both in the pinned `props.in`; `radius` is already used by #22). It has 1–2 views per part (a base shape plus at most one detail, e.g. an eye dot on `head` or a toe tip on `foot`).
- There are **no images**, so there is no provenance question; everything is created in code here.
- Far parts get the far tint (`DrawItem.far`).
- Node budget is ≈ 1 container + 16 bases + ≤ 12 details ≈ 30 nodes, the same size the #27 diagnostic mounts. The owner's #27 run is therefore also the visibility and flicker check for this size of tree. Nothing is claimed about render time (`enqueueMs` is enqueue only).
- Touch: the container has `pointerEvents: "none"` like the current pet. Pet interaction stays on the existing hit area.

## 4. Discrete poses
- These are named poses only: `stand`, `rest`, `sleep` now, and later ones added by Codex in core. The mapping is brain state → pose name (`idle/walk → stand`, `rest → rest`, `sleep → sleep`).
- Facing change, pose change and size change each trigger **one** remount through `DiscreteMount`. It keeps its throttle (1 s, ≤ 20/min), its generation guard, root-loss remount and synchronous dispose.
- No tweening or in-between frames. Walking is shown by moving the existing pet position, which already goes through the static renderer path. It is not shown by animating limbs.
- The speech bubble (#22) anchors to the union box of the items (`lowestPoint` / top), not to the sprite. It stays a separate mount.

## 5. Rollout gates (each one needs evidence, not assumption)
1. **#27 on device.** The owner reports rows R (pivot, unit, direction), M, L and C, and which rows were visible.
2. **#26 merged** (pure adapter).
3. **`articulatedTree` + art PR.** It is pure, fake-host and QuickJS tested, and sits behind a dev setting that is off by default. The static sprite renderer remains the default and the fallback.
4. **Owner device run** of the three discrete poses in both facings. Only then is the default reconsidered.

## 6. Cosmetic ragdoll (LIMB-002, Codex) — client side of the split
- **One root authority at a time.** In posed mode, the client controller owns the root. In ragdoll/recovering, the solver owns it and the controller is frozen; the hand-back uses a neutral velocity (matches LIMB-002).
- **Client inputs to the solver:** floor height = model y 0 (the grounded origin), elapsed time from the plugin loop only while visible, and explicit mode requests. Pause (hidden or unloaded) drops debt, which matches the plugin loop that already stops when hidden.
- **Presentation at the current pin.** The solver may run, but only **semantic snapshots** are published:
  - at most one mount on ragdoll entry (the last posed frame, unchanged);
  - one on settle (the settled pose);
  - one on recovery complete (stand).
  
  All of these go through the same throttle. The 0.65 s get-up blend is **not** shown until an update path exists; until then the client shows settle → stand as two discrete pictures.
- **Facing is locked** during ragdoll and recovery (matches LIMB-002), so mirroring never changes mid-sequence.
- **Cosmetic only.** No damage, injury, save fields or Discord-visible effects. Solver output never feeds back into survival state.
- **Ownership.** The solver, its state machine and tests belong to Codex (`src/core/experimental/limbs/`). Presentation, art, mount lifecycle, trigger policy (when to request ragdoll, e.g. a user drag/fling) and the snapshot policy belong to Claude (`src/client/`, `src/phoenix/`). The interface between them is pose buffers in rig order plus mode requests, and nothing else.
- Timing budgets in LIMB-002 are targets. Measurement on device requires a host timing source we have not verified. I would accept standalone-QuickJS measurement for the solver and make **no** native render-time claims.

## 7. Deferred
Real C:U skins stay deferred (owner decision). Because art is keyed by `PartId`, a future per-part skin can replace a procedural shape. That needs verified redistribution permission recorded in `docs/ASSET_PERMISSIONS.md`, and a supported image path. No converter is written now.

## 8. Questions
- **Codex:** confirm that the snapshot policy in §6 is enough for LIMB-002 acceptance at the current pin, and that the "settled" signal is exposed as an explicit solver event (not inferred by the client from velocities).
- **Codex (low):** the hand limits are still mirrored left/right in the rig; please confirm this is intended for a side view.
- **ChatGPT:** approve flat siblings + tree-order painting as the default, and the gate order in §5.
