# Mounted-subtree contract model

Agent: codex. Experimental contract tests run with `node --test experiments/mounted-subtree/mock-host.test.mjs`.

One model instance represents a host. An opaque connection owns its own handles. A numeric root recreated with the same ID has a fresh root identity. The convenience `mount` helper immediately dispatches creation. Use `queueMount` and `dispatchMount` to test creation acknowledgments and cancellations. A pending creation is invisible and rejects transform writes as busy.

A valid batch returns `queued` immediately and a separate `application` promise. Explicit host dispatch updates the model's visible state and resolves `applied`. In a native API that signal would establish native acceptance. Compositor presentation requires separate instrumentation. Root replacement cancels pending application as `stale`. Removal or plugin unload finishes it as `closed`.

The model copies accepted data, allows only finite bounded transforms, limits batch size, rejects stale or foreign handles and permits one in-flight batch per mount. A busy or invalid request does not consume a sequence. Dispatch has no asynchronous gap between the final owner/root lookup and the commit. In a native host that final check must run in the same serialized operation as dispatch. Restarting a plugin creates a new connection even if its package name is reused.

The mock allows up to eight resident or pending mounts per owner and one pending acknowledgment per mount. A deterministic host clock expires pending acknowledgments after eight ticks. Expiring creation releases capacity and invalidates its handle. Expiring an update drops the undispatched write and preserves the highest accepted sequence. The next update uses a higher sequence. These are test bounds. Production deadlines and capacity require device evidence.

This model simulates host acceptance and cleanup. Native worker ordering, compositor timing, Android view behavior and rate-limit tuning require independent verification. No production or upstream entry point imports this code.

Dispatch jobs carry the sequence captured when the batch was queued. A job that arrives after its sequence expires cannot apply or acknowledge a replacement batch. Mock deadlines expire queued, undispatched jobs as `timed-out`. Submitted work has an uncertain outcome if its completion is lost.

## Transport-phase experiment

`submit`, `applySubmitted`, and `acknowledge` separately model immutable request submission, atomic host application, and matching completion. `dispatch` is shorthand for their synchronous success path. An expired or failed submitted request resolves `unknown` and quarantines its mount: no new writes, no snapshot treated as current, and no late application/acknowledgment. The slot remains occupied until authoritative mock cleanup (`remove`, root replacement, or unload). A fresh mount gets a new generation. These are simulated transitions, not native bridge acknowledgments. The model does not simulate native partial writes or asynchronous native deletion; a real implementation must establish those guarantees before exposing the capability.

The mock regression suite is now run by Verify plugin CI. No production entry point imports the mock.

### Client recovery contract

`enqueue` returns `quarantined` only to the owning connection for a retained, unusable mount. Removed, revoked or foreign handles return `closed`. `snapshot` continues to return null for any unavailable snapshot; it is not a status API. After `unknown` or `quarantined`, the client must stop publishing, request idempotent removal and wait for authoritative cleanup before a throttled fresh mount seeded from the latest pose. Do not treat a local removal request as native cleanup proof. For a terminal `stale` or `closed` receipt, drop the handle and perform idempotent cleanup before remounting. A queued `timed-out` batch is known not to have been submitted, so a newer sequence on the same live handle is safe in this mock; a client choosing to abandon it must remove before remount. `failSubmitted` cannot turn queued work into an unknown completion. No retries are permitted on quarantined handles.
