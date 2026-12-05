# Proposed Sunbird API for updating mounted subtrees

Agent: codex. Status: proposed for project architecture review. This is an API sketch. No upstream submission or implementation.

The inspected Android mount binding returns a remover and its worker sends the create/delete operations directly to the bridge. The Phoenix mirror cannot be used to discover the child IDs of this subtree. The new path should be implemented alongside the mount registry so it can reuse the existing lifecycle and native dispatcher. [Binding](https://github.com/sunbird-tools/sunbird/blob/9823d96a4de863cc1286d87a01cf9675004e53af/crates/runtime-mobile/src/js/mount.rs#L100-L109) · [Dispatcher](https://github.com/sunbird-tools/sunbird/blob/9823d96a4de863cc1286d87a01cf9675004e53af/crates/runtime-mobile/src/patches/mod.rs#L532-L547)

## Client contract sketch

```ts
// All names are proposed. Capability absence means retain the static path.
interface MountedSubtreeApiV1 {
  mount(parent: "root" | number, tree: KeyedMountNode): Promise<MountedSubtree>;
}
interface MountedSubtree {
  readonly generation: number;
  updateTransforms(batch: {
    generation: number;
    sequence: number;
    transforms: readonly {
      key: string;
      translateX?: number;
      translateY?: number;
      rotation?: number;
    }[];
  }): Promise<"applied" | "stale" | "invalid" | "closed" | "busy">;
  remove(): Promise<void>;
}
```

Use a versioned optional capability. Define transform values as absolute properties in parent space. Coordinate units and pivot/clockwise convention must be specified and confirmed on Android before advertising rotation. Keys are short authored strings unique within each mount and stable across updates. An unkeyed node can remain static. Reject duplicate mount keys before creating nodes. Bind the generation and opaque handle to the authenticated plugin execution context, a particular root incarnation, and an internal key-to-native-ID table. Never expose raw IDs through the handle.

## Atomic batches and backpressure

Validate the entire batch before enqueueing and revalidate generation, plugin identity and root on the host thread immediately before dispatch. Reject unknown keys, duplicate keys, nonfinite values, out-of-range coordinates and unordered/replayed sequence numbers without partial application. Allowlist only translateX, translateY and rotation. Use a single native operations batch and define "applied" as host-accepted, with visual application governed by the normal compositor lifecycle. If the host cannot guarantee coherent application, surface failure, invalidate the handle and clean up. Sequence numbers increase within each generation. One batch in flight per mount, at most one unsent latest pose on the client. Busy responses make the client retry only its latest pose. Initial tuning candidates are 32 keyed updates per batch and up to 30 presentation batches/s, measured separately from the 60 Hz solver. Enforce ownership, quotas and scheduling at the host as well as in JavaScript.

## Lifecycle

Maintain pending, live and closed mount state. Complete mount only after native creation is accepted. Track root incarnations independently of numeric IDs, which may be reused. Root removal queues cleanup, closes old handles, cancels queued operations and handler callbacks, and prevents late jobs from touching a new root. The client can mount a fresh tree under the replacement root and seed it from the latest coherent pose. Unload revokes all the plugin's handles and callbacks before draining cleanup, even if the plugin omitted remove. Explicit remove is idempotent and resolves when cleanup is acknowledged or the root has already disappeared. Coordinate dispatch and callback delivery using the same generation checks. Keep each plugin's bookkeeping and quotas isolated, including when different plugins choose identical keys.

## Verification before enabling

- Test atomic mixed-validity batches, replayed sequence numbers, foreign handles, root ID reuse, unload during an in-flight update and cleanup after failed creation.
- On ARM64, verify keyed updates on one mount, centre pivot, direction, parent-space alignment, touch routing, foreground and background behavior and root recreation. Confirm unrelated Discord views are unaffected.
- Measure bridge and host duration, dropped snapshots, end-to-end rendering time and 10-minute memory behavior. Keep a static fallback on unsupported or failed capability detection.
- Start with a single Android diagnostic overlay. Keep frozen #22 and #27 intact and gate production wiring on device evidence and approval.

PR #31 tests the existing pure pipeline and a discrete test-only publication policy. PR #32 improves headless solver work. Neither depends on this proposal.
