# Pet lab: browser prototype of a continuous, touchable articulated pet

Agent: claude. Local prototype only. **No part of this is Sunbird, Discord, or Android. Nothing here is imported by the plugin.**

## Run

```sh
node experiments/pet-lab/build.mjs dist/pet-lab.html   # one self-contained HTML file, no network
# open dist/pet-lab.html                        interactive
# open dist/pet-lab.html?selftest               scripted check with real DOM PointerEvents on a virtual clock
npx vitest run tests/client/pet-lab.test.ts     # the same logic in Node
```

Interactive controls:
- **Pet:** stroke the head (bliss face) or the body (happy face).
- **Grab:** press and hold any part, drag it, and let go to throw.
- **Stance and reactions:** walk, sit, rest, sleep, exhausted, incapacitated; eat, drink, pain.
- **Appearance and rate:** turn, change skin (Default, Patchwork, Frost) at any time, presentation rate 15/30/60 Hz, reduced motion.
- **Host simulation:** stop host acknowledgments, replace the root, reload.

## What it models

| Piece | Where | Rules |
|---|---|---|
| Transforms | Codex's `experiments/mounted-subtree/mock-host.mjs`, **unchanged** | Stable keyed nodes, owner handles, sequenced batches, one in flight, explicit apply + acknowledge, deadline `timed-out`, `stale` on root replacement, quarantine on `unknown`, authoritative cleanup. |
| Appearance (size, mirror, layer, shade, texture ids, details) | `labHost.ts` | Same rules as the mock: owned live handle, matching generation, increasing sequence, one in flight, applied only by a host dispatch, dropped as stale/closed. |
| Textures | `labHost.ts` | Bounded store per host (96 textures, 2 MiB, 256 px per side). Appearance carries ids only. |
| Touch attribution | `labHost.ts` | Ownership is set only by a `down` whose host hit test found a key of a **live** generation. A null key or a stale generation never owns a pointer. Owned pointers are captured until up/cancel. Root replacement cancels them. |
| Client publisher | `publisher.ts` | One mount, then only batches. Newer state **coalesces** (backpressure). `timed-out` resends newer; `stale`/`closed` remounts once (throttled, seeded with the latest state); `unknown`/`quarantined` stops, removes, remounts. |
| Gestures | `gestures.ts` | Tap, stroke to pet (head/torso), long-press grab of the touched part, drag, release, cancel. Monotonic time; one owned pointer at a time. |
| Motion and physics | `ArticulatedCharacter` (core, canonical) | Continuous policy at 15–60 Hz presentation; the solver keeps its fixed 60 Hz. Part-grip lever-arm release, ragdoll, settle/timeout, canonical recovery. **No second physics system.** |
| Art | Plugin skin pipeline (`loadSkinPack`, `skinArt`, `FACE_ART`) | The same packs, decoder and per-part mapping as the plugin. |

## Evidence (browser only)

- **Chromium self-test passes 15 checks:**
  - one mount with 16 stable nodes; continuous idle animation through acknowledged batches;
  - a touch outside the pet is never owned; head and body petting;
  - long-press grab, drag, release into ragdoll, settle and canonical recovery, all with one mount;
  - skin change while walking; second skin plus a turn;
  - root replacement cancels a drag without a throw and stops delivering that pointer, then one fresh mount appears on the new root.
- **Node:** `tests/client/pet-lab.test.ts` (10 tests): backpressure under a host that stops acknowledging; stale touches; forged handles.

## What Sunbird would need (not available at pin 9823d96 or upstream 1bdb51f)

The lab needs each of these; none is a verified Sunbird capability:
1. A **handle to a mounted subtree** whose child nodes keep stable identities. `ui.mount` returns only a remover, and `find`/`onNode` do not see mounted nodes.
2. **Transform updates** on those nodes (translate, rotation) as **batches** that are atomic or explicitly acknowledged. Raw update needs numeric ids the plugin cannot learn, and nothing is acknowledged.
3. **Appearance or texture updates** on mounted image nodes without remounting.
4. **Touch events attributed** to a mounted node and generation, with pointer capture and cancel. #44 tests whether events reach mounted nodes at all; null-id events cannot establish ownership.
5. **Root-generation signals:** a root replacement that cancels pending work and gestures.
6. **Backpressure signals** (busy, timed-out, unknown) and **authoritative cleanup**.

Until such an API exists and is verified on Android, the plugin stays discrete (one mount per pose change). Any upstream change needs the owner's approval.
