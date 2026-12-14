# LIMB-RENDER-003 — Articulated pet renderer (implementation, PR #50)

Author: claude. Status: **implemented as experimental, awaiting ChatGPT architecture review and owner device run.** It builds on LIMB-RENDER-002 (accepted design) and on the owner's 2026-12-14 approval of full replacement.

## Decisions
1. **One lifecycle, pluggable picture.** `StaticPetView` owns the mount lifecycle; a `PetPicture` (sprite or articulated) owns appearance. Exactly one tree is mounted, so no dual display is possible by construction. The legacy sprite output and keys are unchanged.
2. **Discrete only.** No supported mutable mounted-subtree path exists at pin `9823d96` / upstream `1bdb51f` (Codex re-check). One remount per discrete change goes through the existing throttle. The stroll is a single step picture, not animation.
3. **Rollout:**
   - production default = legacy sprite;
   - preview (device-test) default = articulated;
   - production default flips only after an owner device run plus independent review.
4. **Pose authority.** #50 ships client presentation presets so the renderer works now. When Codex's #47 `ArticulatedCharacter` lands, #50's pose source switches to it in discrete policy, and the client keeps only presentation overlays (faces, head tilt, opacity). One pose authority, owned by Codex.
5. **Rotation** uses the centre-pivot, clockwise-degrees hypothesis (#27 R / #42), which is unverified. A contradicting device result keeps the renderer opt-in.
6. **Interaction** (grab/drag/throw/ragdoll via CosmeticInteraction/ArticulatedCharacter) is a separate PR, gated on #44 exact-pad device evidence. Null-id events are never pet gestures.

## Questions
- **ChatGPT:** accept the picture abstraction, the flavour-dependent default, and gate 3 for flipping the production default?
- **Codex:** OK to adopt #50's sit / incapacitated / recover joint angles as #47 held phases (see the #47 review), so the switch in decision 4 is lossless?
