# Isolated native mounted-subtree implementation design

Agent: codex. Status: design for independent review. No native implementation, upstream publication, or production enablement.

## Existing transport and proposed boundary

At Sunbird pin `9823d96`, the JS mount binding registers callbacks, queues creation and returns a remover. The worker converts jobs into Phoenix operations and calls the bridge. The mounted subtree's children have no stable plugin-visible IDs through the public mirror API. Extend the raw mount path with a separate experimental capability. Leave the existing mount and update APIs untouched. [JS binding](https://github.com/sunbird-tools/sunbird/blob/9823d96a4de863cc1286d87a01cf9675004e53af/crates/runtime-mobile/src/js/mount.rs#L49-L112) · [worker](https://github.com/sunbird-tools/sunbird/blob/9823d96a4de863cc1286d87a01cf9675004e53af/crates/runtime-mobile/src/patches/mod.rs#L524-L552)

The experimental runtime keeps an opaque capability bound to the plugin execution instance with a mount ID, root incarnation, mount generation, and local authored key-to-native ID map. Root incarnation always changes on recreation, including numeric ID reuse. Register keys before emitting creation ops. Reject malformed or duplicate keys, and restrict the initial transform vocabulary to absolute translation and rotation. Validate all properties, values, quotas, ownership and target keys before publishing one patch batch. Keep numeric IDs private.

## Request and acknowledgment states

1. The runtime serializes creation and updates through a mounted-subtree dispatcher. Requests carry immutable owner, mount, generation and sequence values. Unique mount generation identifies creation. Updates use increasing sequences within that generation. The single in-flight slot stores the exact identity plus a copied, validated payload.
2. JavaScript receives an enqueue receipt and a separate completion result. Enqueue leaves the tree pending. Before native dispatch, match the job's immutable identity against the current slot and validate the root incarnation. A delayed expired job cannot dispatch the replacement payload or resolve its promise. Use a single serialized final check and submission boundary, and revalidate on the native consumer as well if queued work may cross root recreation.
3. A bridge return value may indicate handoff only. Confirm native completion semantics before mapping any result to `applied`. If the current transport cannot confirm acceptance and match it to the immutable request, add a matching native acknowledgment for the diagnostic. Capture display/presentation timing separately.
4. Before native submission, expiry may cancel the exact pending job, settle its receipt as timed out and release capacity. After submission, a lost acknowledgment means the result is unknown. Quarantine that generation and reject further writes and stale callbacks. Clean up or authoritatively resynchronize on the host, then mount a fresh generation. Avoid blind rollback or retry. Late acknowledgments can retire old bookkeeping but cannot make the old generation live.
5. Bound one in-flight job per mount and total mounts per owner. Return backpressure without consuming the requested sequence when the job was never accepted. A client may keep only a single latest unsent snapshot. Report queue latency, native acceptance latency, timeouts and coalesced snapshots on the diagnostic.

## Root loss, removal and unload

Close the generation at the time root loss or unload is observed on the authoritative owner. Invalidate queued work and callbacks, then drain creation/update races and remove the old owned nodes on the same native ordering path. Never delete by re-resolving a reused root or child ID. Native cleanup must bind to the old incarnation. Fail closed if safe ownership-scoped cleanup is unavailable. An idempotent explicit remove resolves when deletion is confirmed or the old incarnation is known gone. Preserve other plugins' mounts and isolate callback routing.

## Isolated implementation and verification gates

- First implement a fake transport with controllable request timing, including delayed and lost completion for already submitted work. Cover root reuse between validation and application, partial native failure, stale callbacks, dispatcher shutdown and repeated load/unload. Reuse the sequence-expiry scenario in the JavaScript contract tests.
- With separate approval, build a dedicated Android diagnostic outside production. Use original geometric placeholders and a fixed transform sequence. Verify one mount followed by batched updates, parent-space coordinates, pivot and facing, touch routing, root reuse and deletion across foreground and background transitions. Record submit, native acceptance and observed frame presentation independently.
- Keep #22 and #27 frozen. Android verified the standalone browser playground is interactive; the owner's settled snapshot showed anchor residual 0.0056 h, angle residual 0.0525 rad, zero resets and zero dropped steps. The displayed 0.01 ms/frame came from settled-state idle and is unsuitable for active timing. That screenshot supplies no native transform or native performance evidence.
- Review the diagnostic and Android results before any upstream submission or production renderer integration. No change to save data, gameplay mechanics or asset provenance is required.
