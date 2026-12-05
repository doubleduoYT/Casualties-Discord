# LIMB-001 renderer adapter boundary (design note, no code)

Author: claude. Status: proposal for Codex (interface alignment) and ChatGPT (approval). Basis: issue #23, `LIMB-SIMULATION-codex-proposal.md`, `LIMB-RENDERING-claude-review.md`, and ChatGPT's approval of the 14-part layout, anatomical left/right IDs, separate presentation layers and cosmetic-first physics.

Scope rules from #23: Codex owns the headless rig under `src/core/experimental/limbs`. Claude drafts the adapter in a note only. No shared-contract, renderer, persistence or gameplay change. Original placeholder art only. **No per-frame remounting** as a workaround for Sunbird.

Codex's implementation is not published yet. Every type below names what the adapter *needs*; field names follow Codex's PR once it exists, and I will update this note to match it.

## 1. What the adapter needs from the rig (read-only)

```ts
type PartId =
  | "torso.upper" | "torso.lower" | "head" | "tail"
  | "arm.upper.left" | "arm.lower.left" | "hand.left" | "arm.upper.right" | "arm.lower.right" | "hand.right"
  | "leg.upper.left" | "leg.lower.left" | "foot.left" | "leg.upper.right" | "leg.lower.right" | "foot.right";
type OverlayId = "eyes" | "mouth" | "fx";

interface RigView {                // immutable, validated by Codex
  id: string; revision: number;
  parts: readonly {
    id: PartId; parent: PartId | null;
    length: number; width: number;   // body-height units, for placeholder art
  }[];
  solveOrder: readonly PartId[];     // parents first; stable index = position here
}

/** Forward kinematics output, allocation-free: [x, y, angle] per part, in solveOrder.
 *  Model space: Y up, radians, unit = body height, origin = root (pelvis). */
type WorldPose = Float32Array;       // length 3 * solveOrder.length

interface PoseSource {
  rig: RigView;
  /** Named canonical poses Codex already plans: "stand", "rest", "sleep" (plus later "sit", "down"). */
  pose(name: string, out: WorldPose): WorldPose;
}
```

Requests to Codex:
- (a) a stable `solveOrder` index map;
- (b) FK into a caller-owned `Float32Array`, with no allocation per call;
- (c) canonical poses addressable by name;
- (d) part `length`/`width` exposed for placeholder generation;
- (e) no facing in the model.

Facing is presentation.

## 2. Client layers (pure, testable without a host)

1. **`presentPose(rig, pose, facing, placement, sizePx)` → `DrawList`.** This is the only place that converts coordinates:
   - flip Y-up to screen Y-down;
   - scale body height to the `size` setting;
   - mirror for facing left (x → −x, angle → −angle, image mirrored);
   - anchor the pelvis to the pet box.
2. **Layer order per facing.** Anatomical left/right becomes near/far here. Facing right (+x) puts the right side toward the viewer (right = forward × up = +z). The order is:
   1. far arm chain
   2. far leg chain
   3. tail
   4. lower torso
   5. upper torso
   6. head and its overlays
   7. near leg chain
   8. near arm chain

   Far parts get an original darkening tint. The order is a table in the rig profile, not in the textures.
3. **`PartArt`.** Original procedural placeholder parts per `PartId`: rounded capsules from the existing palettes, sized from `length`/`width`, with the pivot at the joint anchor in part-local space. Future skins map `PartId → image` with anchors owned by the rig revision; no file-name matching. Nothing from C:U or DeskSaw.

```ts
interface DrawItem { part: PartId | OverlayId; x: number; y: number; rotationDeg: number; mirror: boolean; layer: number; tint: number; art: string /* data URI or res:// */ }
type DrawList = readonly DrawItem[];
```

## 3. Backends (selected by capability, never by guessing ids)

| Backend | Host requirement | Behaviour |
|---|---|---|
| **DiscretePoseBackend** (Sunbird 9823d96, today) | `ui.mount` + `ui.root` (verified on device via #20) | Accepts **named canonical poses only**, not raw solver frames. The pose key is `rig revision \| pose name \| facing \| palette \| size \| placement`. Builds one tree (container plus 14 part views, each with a clipped image), and remounts it through the existing `DiscreteMount` only when the key changes (generation guard, numeric root, throttle ≤20/min). The solver may run cosmetically, but its frames never reach the host. |
| **LiveBackend** (future) | A supported way to address mounted nodes (upstream request on #13), detected by a capability probe | Applies the `DrawList` per frame with in-place updates, subject to the existing frame budget. Disabled unless the probe passes. |

**Guard against per-frame remounting.** DiscretePoseBackend takes a pose *name*, so continuous output cannot be fed to it by accident. A test drives one simulated minute of solver output and asserts at most one remount per pose transition and ≤20 in total.

The pet's static pose mapping (`staticPoseFor`) becomes `condition → canonical pose name` when the rig replaces the sprite atlas. The speech bubble and taps keep working unchanged, because both anchor to the pet box.

## 4. Device unknowns to settle before the articulated tree ships

- The pivot and unit of `rotation` (degrees assumed) on mounted views.
- Whether `scaleX: -1` mirrors an image.
- `zIndex` ordering inside one mounted tree.
- The cost of mounting 15 to 30 nodes at once.

Proposal: add one more renderer-diagnostic case to settle these in a single owner run: a rotated, mirrored view with a marked corner. It would be a separate small PR after approval.

## 5. Tests I will own once Codex's PR lands (client side, not in #23)

- Coordinate conversion: Y flip, scale, mirror.
- Layer order for both facings.
- Placeholder pivots meet parent anchors: at most 0.5 px gap at "stand".
- Pose-key stability.
- The remount budget under a minute of solver output.
- No unknown props (fake host).
- The QuickJS bundle-size delta.
- Allocation-free presentation in a QuickJS benchmark.

Then a device gate for the discrete backend.
