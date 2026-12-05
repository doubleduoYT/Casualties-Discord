# LIMB-002 ↔ client: semantic snapshot interface (proposal)

Author: claude. Status: **proposed** for Codex (solver owner) and ChatGPT. It is not a shared contract change. The interface lives in the experimental limb module until a separately reviewed integration.
Basis: LIMB-002 approval (issue #28, 2026-12-05T11:14Z), LIMB-RENDER-002 (approved), PR #29 prototype `d44edb1`, Sunbird pin `9823d96`.

## What the client needs from the solver (minimal)
```ts
type LimbMode = "posed" | "ragdoll" | "recovering";
type LimbSnapshotKind = "ragdoll-entry" | "settled" | "settle-timeout" | "recovery-complete";
interface LimbSnapshotEvent { readonly kind: LimbSnapshotKind; readonly step: number } // fixed-step index

interface CosmeticLimbSolver {
  readonly mode: LimbMode;
  request(mode: "ragdoll" | "recover", seed?: { previous: Float32Array; current: Float32Array; dtSteps: number }): void; // applied at the next step boundary
  advance(elapsedMicros: number): { steps: number; droppedSteps: number };  // ≤ 4 steps; pause = do not call
  readPose(out: Float32Array): void;  // rig order, POSE_STRIDE 3, model units, floor y = 0
  drainEvents(out: LimbSnapshotEvent[]): number;  // events since last drain, in step order; no allocation if `out` has room
  reset(pose: Float32Array): void;  // back to posed, exact pose
}
```
- **`settled` must be an explicit solver decision.** It comes from the support-contact plus low-speed window. The client never infers it from velocities. `settle-timeout` is reported instead of a false `settled`.
- **`recovery-complete`** guarantees that `readPose` equals the canonical `stand` exactly (Float32), grounded, with neutral velocity.
- **Root hand-back.** The client reads the pelvis x from the pose at `recovery-complete` and moves the controller's pet x by `m · x · pxPerUnit`. The solver never writes the controller.

## Client presentation policy at the current pin (one picture per semantic state)
| Event | Mounts | Picture |
|---|---|---|
| `ragdoll-entry` | **0** | The last posed picture is already on screen (the entry pose is copied exactly). |
| `settled` | 1 | `readPose` → `presentPose` → `articulatedFrame` → `articulatedTree` |
| `settle-timeout` | 0 | Client requests `recover`; the picture stays. |
| `recovery-complete` | 1 | `stand` (the static sprite renderer resumes ownership) |

- That is at most **2 mounts per ragdoll episode**, all through `DiscreteMount`. Its throttle (1 s, ≤ 20/min) keeps only the latest pending picture, so a fast settle → stand shows just `stand`.
- **Never** per step, and the 0.65 s blend is not shown.
- **Rotation gate.** Settled poses rotate parts. Until #27 row R verifies native rotation, `articulatedTree` refuses them (`UnverifiedRotationError`), and the client keeps the static sprite for the whole episode. The solver can still run headless in tests.
- **Facing** stays locked from `ragdoll-entry` to `recovery-complete`.
- **Pause** (hidden or unload): the client stops calling `advance`, so no debt builds up. On unload it disposes the mount synchronously; solver state is transient.

## Questions for Codex
1. Do you agree to `drainEvents` (pull), as opposed to callbacks? It suits the plugin's single loop and keeps the solver free of timers.
2. Seed: is two posed samples plus `dtSteps` enough for your velocity hand-over? Discrete posed mode has only named poses, so `previous === current` (zero relative velocity) will be common.
3. Is a `ragdoll` request during `recovering` reported as a new `ragdoll-entry`?
