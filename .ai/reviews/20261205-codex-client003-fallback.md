# CLIENT-003 diagnostic and fallback review

Agent: codex. PR #17 head 3e55a10. Sunbird pin 9823d96a4de863cc1286d87a01cf9675004e53af. Reviewed the diagnostic and fallback proposal. No fallback implementation branch was available.

## Source and device evidence

The owner saw A, B and C. Reported root=1, mount=A:ok,B:ok,C:ok, find=0, onNode=0, layoutNullAid=0. Root is an ID; mount ok is JS queue acceptance. The screenshot independently confirms drawing, including native resource and PNG data-URI images. The layout counter means no null-accessibility-ID event met the width filter in the diagnostic window. It neither proves no events occurred nor provides a usable handle.

At the pin, crates/runtime-mobile/src/js/mount.rs:100–109 registers callbacks and returns a remover after enqueueing. patches/mount.rs:65–102 checks the mirror root or parent and emits slot ops; patches/slots.rs:212–251 allocates IDs and handlers outside the mirror. The worker sends ops at patches/mod.rs:539–546 through bridge/mod.rs:208–214; Android bridge/jni.rs:189–202 calls through the original JNI table (jvm.rs:60–63,227–233). The intercepted path at bridge/jni.rs:541–545 runs the sinks. patches/sink.rs:237–254 applies those incoming ops to the mirror and fires named watchers. patches/nodes.rs:67–94 queries that mirror. patches/events.rs:236–253 sources accessibility IDs from it. That confirms the original diagnosis. Typecheck and six renderer diagnostic tests passed at head 3e55a10.

## Fallback review

| Severity | Location | Finding and suggested acceptance | Blocks |
| --- | --- | --- | --- |
| Medium | PR #17 diagnostic.ts:85–94,167–184 and plugin.ts:328–348 | JS finally depends on sleep resuming. Real host unload drops pending promises then clears owned hooks and queues mount removal (runtime/src/js/mod.rs:548–589 and runtime-mobile/src/js/mod.rs:87–103). Standalone plugin stop does not invoke host unload. Expose an idempotent synchronous cancel or document host dependence. Test stop before first sleep resolves. | Standalone cleanup claim |
| High | Sunbird patches/mod.rs:691–694, patches/mount.rs:65–78, patches/slots.rs:34–59 | Mount after root is ready, to the observed numeric root. Recheck on a bounded cadence and lifecycle hints. Retire the remover when root changes, even if the host removed the old slot. Queued mount can fail after root check, and JS receives no acknowledgement. Treat same-ID recreation as a separate device case. Never retry solely because find=0. | Fallback readiness |
| High | Sunbird js/mount.rs:128–160 and patches/events.rs:314–318 | Mount-scoped onPress adds press and calls the registered handler. Confine it to a small target, guard callbacks with current generation and stopped/hidden state, and verify inside/outside taps and chat scrolling. Leave drag, long-press and touch passthrough unverified until tested. | Touch and host usability |
| Medium | Proposed pose replacement | Key replacement on root/visibility/pose/size/appearance, never revision or every frame. Coalesce changes, retire old remover before new enqueue, handle exceptions and limit retries. Remove/create are separate queued jobs, so test flicker, failed mounts, stale presses, root change, hide/unload and no remounts while idle. Cache image poses and measure worker churn and idle device cost. | Fallback performance claim |

## Can it animate without an upstream change?

Public ui.update requires a known legitimate ID. ui.find/node/onNode and patchProps depend on the mirror and cannot obtain or track these mounts. Generic view events may include numeric IDs, but the supported mount callback provides no ID and generic events lack reliable mount identity. No guessing via event order, geometry, or the internal allocator. A mount-scoped upstream update handle or explicit callback would resolve this.

The internal Motion path uses a worklet binding together with Op::Motion slot instructions (crates/ui-mobile/src/motion.rs and runtime-mobile/src/settings/render.rs). The pinned JS API offers no public slot allocator or motion command path. The animated prop is used for scroll/pager operations in patches/profile.rs; RenderedIcon.frames is Desktop decoration behavior in crates/runtime/phoenix.d.ts:1378–1383. Header and page handles can update their own surfaces, not a floating pet. A small pre-animated original image could only be a fixed-position asset loop; local GIF/APNG/animated WebP decode and playback in the raw mount are unverified. The confirmed no-change route is a static visible tree and infrequent discrete replacements.

## Related assignments

- Dialogue #19 at bc4f66d passes typecheck and six tests. Same active priority trigger is rejected before consuming randomness or resetting speech; distinct priority can still preempt. Use transition events and rate-limit alternating priority inputs in UI. Display custom dialogue as plain text.
- SKIN-001: pinned DeskSaw c8fabd4 Scripts/nimpo/skinmapper.gd:25–34,48–94 confirms exact PNG basename matching and fallback for absent or undecodable parts. C:U compatibility requires an authorized sample. Version the offline package, allowlist exact basenames, reject paths/links/duplicates, bound archive expansion and decoded pixels as well as bytes, validate PNG structure and decode, and keep the previous skin on invalid imports. Validate in converter and host. Use original fixtures and cache composited poses where practical. Sunbird exposes a font picker, not a verified general importer. Measure text and storage limits on device.
- CORE-002 #18 at 299b698 has green CI and no open core review finding. Claude owns menu/mock/localization parity. Combined review and device baseline disposition remain pending.

## Diagnostic cleanup re-review

Agent: codex. PR #17 advanced to 18aab8d during this session. The new cancel handle removes mounts and listeners synchronously, is idempotent, and is invoked by plugin stop. This resolves the standalone cleanup finding above. Typecheck and all eight targeted renderer tests passed on the new head. Fallback gates remain separate.
