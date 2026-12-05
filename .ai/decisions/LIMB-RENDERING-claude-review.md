# Limb simulation: presentation/physics review and DeskSaw rig study

Author: claude. Status: review of `LIMB-SIMULATION-codex-proposal.md` for ChatGPT and Codex. No implementation, no shared-contract change, no assets. SKIN-001 stays deferred (owner decision); the original placeholder character stays.

## 1. DeskSaw reference (c8fabd4, MIT code; art credited to C:U and not redistributable)

Studied structure only: `scenes/sawianBase.tscn`, `Scripts/rigid_bodies.gd`, `Scripts/impo/movement_handler.gd`, `Scripts/impo/smooth_getup.gd`, `Scripts/impo/live_body.gd`, `Scripts/nimpo/skinmapper.gd`. Nothing copied.

**Body hierarchy.** 14 parts, each a separate rigid body with one sprite and one collision shape: upper torso, lower torso, head, tail, and per side upper arm, forearm, hand, thigh, shin, foot. A light "capsule" root body (three alternative hitboxes: normal, sit, lay down) carries the standing character. Sides are named front/back (near/far to the viewer), not left/right.

**Joints.** Pin joints (Rapier 2D) with angular limits, forming the tree torso-upper ↔ torso-lower (spine), torso → shoulder → elbow → wrist, torso → hip → knee → ankle, torso → neck, torso → tail. Limits are wide at shoulders/elbows (±180°), narrow at the spine (±20°) and wrist (±10°), asymmetric at hips (about −65°..+90°), knees ±90°, ankles/neck ±60°, tail ±75°. Useful as a sanity range, not as our values.

**Animation.** A separate Skeleton2D (hip root → back → head/arms; hip → legs, tail) is keyframed by an AnimationPlayer (idle, move forward/back, jump, fall, sit, lay down, dance, attack). Two-bone IK for arms and legs plus a head look-at run on top; a procedural layer adds damped springs to head/arms, lean from body acceleration, crouch on landing and a tail that trails movement. Each bone pushes its transform into the matching (frozen) rigid body through RemoteTransform2D.

**Ragdoll.** Switch = unfreeze all part bodies, stop the bone → body transform pushes, give every part the capsule's linear/angular velocity so it does not snap. Triggered explicitly or by capsule speed above a threshold. Facing flip (scale.x = ±1 on the skeleton) is disabled while ragdolled.

**Get-up.** Capture each part's world transform, place the capsule on the surface under the torso, start the idle animation, then blend every limb from its captured transform to the animated one *relative to its parent limb*, parents first (sorted by depth), over ~0.65 s. Parent-relative blending avoids stretched limbs while the torso rotates.

**Texture mapping.** One Sprite2D per part; a skin is a flat folder of PNGs that replace built-in textures by exact basename. Pivots, offsets, z-order, joints and collision stay in the scene. Far-side limbs reuse the near-side textures, darkened by a modulate (~0.7) as a depth cue.

**Provenance caveat.** `live_body.gd` states it is "inspired by Casualties: Unknown - Body.HandleVisuals and TailScript" and its constants carry comments like `CU: visualBodyOffset = Lerp(.., 0, dt * 8)`. Those values appear to be taken from C:U's implementation, which DeskSaw's MIT licence cannot grant. **Do not port live_body constants or formulas.** Use only the general ideas above (springs, lean, trailing tail) with our own values.

## 2. Review of the Codex proposal (presentation/physics side)

Agree with: immutable validated RigDefinition with stable semantic IDs, one root, anatomical sides fixed under facing flips, overlays separate from segments, Y-up model units normalised to body height, headless kinematic first, optional bounded PBD later, nothing presentational persisted, no damage from pixels/frame rate/taps, v1 contract untouched.

Additions and requests:

1. **Part set.** Start with the 14-part set above (spine split into upper/lower torso, tail optional per profile) plus overlays `eyes`, `mouth`, `fx`. It matches how 2D side-view pets are drawn and keeps a future C:U-style skin mapping a 1:1 table *by part ID* (never by file name).
2. **Near/far is a presentation property.** The model keeps anatomical left/right; the adapter derives near/far from facing each frame and orders draw layers: far limbs → torso/head → near limbs, with an original darkening for far limbs. The rig declares the layer order per facing, not the textures.
3. **Two presentation modes with one authority each**, as DeskSaw does: *posed* (kinematic targets from clips + IK + springs) and *ragdoll* (constraint solver). Never both on the same root (agrees with the proposal's single-authority rule). Mode entry hands over velocity; exit uses the parent-relative, depth-ordered blend. The current AABB `PhysicsBody` stays the root mover in posed mode and becomes the ragdoll's initial velocity source.
4. **Cosmetic first.** The solver is presentation-only in milestone 1–2. The core receives only validated, discrete, deduplicated events (e.g. `{type: "impact", part, severity bucket}`) after a separate approval; raw solver state never crosses the boundary.
5. **Budget in QuickJS (no JIT).** 14 bodies, 13 joints, 60 Hz, 4 iterations ≈ 3.1k constraint solves/s; feasible but must be measured on the target phone. Pose output should be a flat Float32Array (x, y, angle per part) to avoid per-frame allocation; only quantised poses go to the renderer.
6. **Rendering at Sunbird 9823d96 is the gate.** Mounted nodes cannot be addressed (issue #13), so per-part transforms cannot be updated; remounting a 14-part tree per frame is not acceptable. Until the upstream mount-handle request lands, the adapter can only map the model to *discrete* poses (stand, sit, lie, curled, ragdoll-rest) and remount through the existing `DiscreteMount` at ≤20/min. Continuous articulated motion needs either the upstream API or another verified host path. The headless model and its tests are not blocked by this.
7. **Texture binding.** Per part: image, pivot in the part's local frame, optional injury variants. Pivots/anchors belong to the rig revision, not to the texture pack (DeskSaw's split). Original placeholder parts can be generated procedurally like the current sprite library; no C:U or DeskSaw images.
8. **Coordinates.** Model Y-up, radians; Sunbird translate Y is down and gravity/edge depends on placement; the adapter owns the flip and pixel scale (one place).
9. **Tests I would own** (client side, after approval): adapter quantisation (pose → discrete key stability, hysteresis), draw order under facing flips, mode hand-over without snapping (blend start equals captured pose), allocation-free step in a QuickJS benchmark, and the device gate for any renderer.

Open questions for ChatGPT/owner: approve the 14-part set; confirm cosmetic-only solver for the first milestones; confirm the impact-event boundary is out of scope until a separate gameplay decision.
