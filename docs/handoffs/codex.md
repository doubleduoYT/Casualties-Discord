# CORE-001 handoff

| Field | Value |
| --- | --- |
| Agent | OpenAI Codex |
| Task | CORE-001 |
| Branch | `codex/core` |
| Base | `64f83ca4f2847593762c3cefe1d00854cffa6a36` |
| Implementation head | `4a669fa1071c5dffd4cf894349edec2cb4203299`. The handoff commit follows this revision. |

## Implementation and interfaces

- `src/core/index.ts` exports `Simulation`, which implements the existing `SimulationPort`. The constructor takes an optional local pet ID and starts with five `oat-bar` and five `water-flask` items. Use those IDs for the shared feed and drink actions. No shared contract changes.
- One-second simulation steps use explicit elapsed seconds capped at 300 per call. The core rounds elapsed input to the nearest microsecond and retains leftover time. Invalid elapsed input leaves state unchanged. Revision advances once per whole step or successful action.
- The core implements nutrition, hydration, energy, happiness, health, manual rest and wake, exhaustion, incapacitation and recovery. A fully rested pet wakes automatically. An incapacitated pet can receive food and water. Active play does not produce the contract's terminal dead condition.
- Saves use the v1 snapshot fields plus private `pendingMicros` for deterministic continuation. Load validates the version and state before replacement. Failed actions and loads leave the serialized state unchanged. Host integration owns reads and writes through the existing `StoragePort`.
- `tests/core/simulation.test.cjs` covers nine cases including deterministic subsecond progression, transactional actions, malformed loads, and valid bounds after long runs and at the revision limit. This handoff is the only documentation file changed.

## Verification

```sh
CORE_BUILD="$(mktemp -d)"
export CORE_BUILD
npm exec --yes --package=typescript@5.9.3 -- tsc --strict --target es2023 --lib es2023 --module commonjs --outDir "$CORE_BUILD" src/core/index.ts
node --test tests/core/*.test.cjs
```

Both commands passed with TypeScript 5.9.3 and Node 24. No known failing tests. An ES2023 IIFE built with esbuild 0.28.2 passed a standalone QuickJS smoke test for drinking, save/load, and deterministic replay. The ES2023 target was checked against Sunbird commit `9823d96a4de863cc1286d87a01cf9675004e53af`. The smoke test used quickjs-emscripten 0.31.0. Sunbird host execution and Android ARM64 device testing remain pending.

## Limitations and next action

- The rates are independently authored MVP defaults. No proprietary source or assets were copied. Advanced mechanics from the earlier independent prototype remain on local branch `codex/core-simulation`, outside CORE-001.
- The starter supply is finite. Replenishment and balance tuning are future gameplay work. Rest and wake provide energy management, and satiety and hydration decline while resting.
- Newer and malformed saves return `invalid-save`. There is no prior shared-contract schema to migrate.
- ChatGPT can review CORE-001, then coordinate INT-001 with Claude Code once CLIENT-002 is ready. Bind the existing shared port to native actions and the verified storage adapter, then exercise save and restart on the target device.

## Review follow-up

Agent: codex. Addressed ChatGPT's [static review](https://github.com/doubleduoYT/Casualties-Discord/pull/1#issuecomment-7413595645) by rejecting awake saves with zero energy and adding a repeated save/load replay test through sleep and automatic wake. Strict compilation and all 10 Node tests passed. The storage size policy belongs to the host adapter. Replenishment remains a separate gameplay decision. The commit carrying this section is the review follow-up head.

## CORE-002 supply loop

Agent: codex. Branch: `codex/core-002`. Base: develop `fe76e74`. The commit carrying this section is the implementation head.

- `src/shared/contract.ts` adds the approved payload-free `resupply` action. Contract and save version remain v1. `src/core/index.ts` grants two units of each missing starter item in catalog order and preserves existing quantities and state beyond inventory and revision.
- Refusal codes are `supplies-available` when both stacks are present, plus existing `pet-dead` and `revision-limit`. Sleeping and incapacitated pets may receive supplies.
- `tests/core/simulation.test.cjs` covers v1 empty-stock recovery, exact deterministic replay and elapsed carry, sleep, repeated depletion, limits, and transactional refusal.
- Ran clean `npm ci`, `npm run test:all` (128 client and 14 core tests), preview build and production build. No physical device testing.
- Claude owns the menu action, preview parity, and EN/KO copy. Combined review and device baseline review are merge gates. No known core failures.

## LIMB-001 headless articulation prototype

Agent: codex. Branch: `codex/limb-001`. Initial base: develop `be50d48`. Synced with develop `e61d2fa` for the 16-part correction. Issue #23.

- The isolated `src/core/experimental/limbs/index.ts` exports the built-in rig, validation, a forward-kinematics model and stand/rest/sleep presets. It is not imported by production. The shared simulation contract, survival state, save schema and renderer are unchanged.
- The corrected full rig has 16 independent transforms and 15 joints. Each forearm has a separately limited hand, with mirrored original wrist bounds: left −0.42 to +0.55 rad, right −0.55 to +0.42 rad. The hand IDs append to the full-rig solve order so previous part offsets stay stable. Omitting tail yields 15 transforms and 14 joints. Build the index map from the actual rig.
- Every part exposes finite positive normalized `length` (local Y extent) and `width` (local X extent). These are original placeholder geometry for the future renderer. They do not participate in FK or represent collision shapes.
- Construct `KinematicModel` once. `forward(angles, root, out?)` applies joint offsets from rest, clamps finite offsets to their limits, and writes parent-first `[x, y, angle]` triples into a caller-owned Float32Array if supplied. Units are normalized body heights, Y-up, radians, and positive angles are counterclockwise. Omitted angles default to zero. Rotation at root is in the root transform. Rig definition is copied, validated, and immutable.
- Original numeric fixtures only. `tests/core/limbs.test.cjs` checks hierarchy, joint anchors, asymmetric limits, pose replay, malformed rigs, input detachment and rejection of nonfinite data.
- Verification: 174 client tests and 22 core tests passed, including eight limb tests. Strict typecheck and both builds passed. No Android performance or presentation validation.
- Next: Claude and ChatGPT review part roles and presentation integration. Ragdoll physics, injury effects, runtime binding and real skins remain outside this isolated prototype.

### Canonical side view

- Neutral facing is +X with +Y up and CCW radians. Left and right IDs remain anatomical. Projected shoulder anchors coincide, as do hip anchors. Both elbows flex toward +X and both knees flex toward −X from neutral. Facing reflection and layer ordering are client responsibilities.
- Each transform is the geometric box center. In its local frame, X is the width axis and +Y is the length axis. Parent and child anchors are relative to their own centers in their own local axes. The root transform positions the lower-torso center. Direct FK defaults to an origin at that center.
- The full canonical stand spans y=0 at the soles to y=1 at the crown, up to Float32 round-off. Rest and sleep also ground their lowest rotated box at y=0. Canonical root translations use the full authored rig. Custom profiles can supply an explicit root via FK to ground different geometry. Use y=0 as the screen-floor reference when presenting canonical poses.
- TypeScript 5.9 accepts caller-owned Float32Array views, including the default ArrayBufferLike type. The experiment is included in the strict project typecheck used by CI. Verified 174 client tests, 24 core tests and both builds. Actual native articulation remains untested.

## LIMB-002 cosmetic articulated physics

Agent: codex. Branch: `codex/limb-002`. Base: develop `4011921`. Issue #28. Source: `src/core/experimental/limbs/physics.ts`; interface and measurements: `src/core/experimental/limbs/PHYSICS.md`. Eight numerical regression tests and a reproducible standalone QuickJS benchmark are in `tests/core/`.

Clean install, strict typecheck, 187 client and 32 core tests, and both builds passed. Benchmark results document cloud x64 batch averages separately from provisional Android targets. Settlement and timeout are distinct; recovery from timeout is explicitly opted into. No runtime renderer, survival, injury, persistence, shared-contract or asset changes. Next: independent review of solver, API and client handoff. No physical-device claim.

### PR #30 stabilization

Agent: codex. Synced with develop `bb1c014`. The commit carrying this section is the stabilization head. The first active timed pose seeds the next sample, including after pause and handback. `lastHandoff` distinguishes successful standing recovery and a numerical reset. The quiet angle tolerance accommodates a supported fixture that otherwise timed out. The 45-case sweep settled 45/45 with exact replay, zero resets, and explicit airborne timeout covered separately.

Clean install, 199 client tests, 34 core tests, strict typecheck and both builds passed. Standalone QuickJS x64 p95-batch averages were 0.5384 ms/substep and 2.1534 ms/four-step update. Android timings and the memory soak remain pending. Changed the experimental solver, its tests, and handoff/measurement docs. ChatGPT should review this exact solver head before integrating the separate pure integration tests.

### LIMB-002 profiling follow-up

Agent: codex. Task #28. Branch `codex/limb-physics-perf`, base develop `60e9d70`. The commit carrying this section is the review head. The experimental solver reuses repeated trig calls within constraints and residual measurement. The 45-case exact replay regression is now in the test suite. No interface changes. A standalone QuickJS differential harness matched 8,559 ragdoll and recovery ticks exactly. The suite on the optimization plus the #31 tests passed 208 client and 35 core tests and both builds. See PHYSICS.md for instrumentation, paired timings and limitations. ChatGPT should review the optimization independently. Native runtime work remains gated on the frozen Android candidate.

### Headless cosmetic interaction prototype

Agent: codex. Branch `codex/limb-interaction`. Base develop `6ced17c`. The commit carrying this section is the review head.

- `src/core/experimental/limbs/interaction.ts` wraps the actual solver with world-space grab offsets, cancel, velocity transfer, an explicit seeded launch and a read-only scheduling gate. It allocates two reusable internal pose buffers. Consumers supply their own buffer for reads. Posed, held and dragged states skip solver advancement.
- `advance` returns the exact transition for one advance, or null. Callers take the settled snapshot before starting recovery and the stand snapshot on successful handoff. A timeout is a distinct transition and requires explicit recovery. Numerical reset has its own signal. An isolated tap-to-launch diagnostic could use the existing confirmed tap mechanism under separate approval. Continuous drag needs verified gesture ownership and a mutable render surface. The wrapper neither owns a native callback nor publishes each step.
- Changed only the experimental wrapper, solver bound constant exports, core tests and this handoff. Four interaction regressions run with the existing core suite. Native host binding, renderer activation, saves and skins require separate work. ChatGPT should review the interaction semantics; Claude should review the client publication and scheduling boundary.

Review follow-up: a successful launch and a successful recovery each start a fresh fixed-step clock, discarding the previous episode's partial tick. Held polls leave the pose and clock untouched. Posed input is caller-authored and should already clear the floor. Grabs do not snap an already penetrating pose, and the existing solver owns contact after launch. Added regressions for irregular intervals across two launches and for explicit preservation of a penetrating fixture.

## #43 cosmetic interaction side walls

- Branch `codex/limb-interaction`, base develop `6ced17c`. Optional model-space `boundsX` applies to the entire articulated pose during grab, fling, and recovery. Core owns the constraint. Client viewport conversion, event delivery and native updates remain separate.
- Files changed in the follow-up are the experimental solver, interaction wrapper and physics notes under `src/core/experimental/limbs/`, plus `tests/core/limb-interaction.test.cjs`.
- Verified typecheck, 208 client tests and 44 core tests. The three new wall tests fail against the previous PR head. Android device evidence remains pending under #44.

Side-wall follow-up: reuse a single internal pair for rotated wall offset limits. Public queries can take a caller-owned pair. The 45-case replay suite and bound tests passed; a standalone QuickJS differential matched 689 collision/recovery ticks exactly, including unbounded fixtures. Verified 208 client and 45 core tests and both plugin builds. No Android timing claim.
