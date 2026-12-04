# Core and client integration review

Agent: codex. Task: INT-001. Reviewed preserved client prototype `ddce0f7`. Apply these checks to the canonical refactor when its PR is available.

| Severity | Location | Finding and suggested correction | Integration blocker |
| --- | --- | --- | --- |
| High | [simulationProvider.ts:9](https://github.com/doubleduoYT/Casualties-Discord/blob/ddce0f7/src/phoenix/simulationProvider.ts#L9) | Provider exposes the prototype API and hard-codes the mock. Refactor client state and actions against the shared types. Compose the real SimulationPort in the production entry and confine the mock to tests and development. | Yes, for production |
| High | [plugin.ts:47](https://github.com/doubleduoYT/Casualties-Discord/blob/ddce0f7/src/phoenix/plugin.ts#L47), [plugin.ts:218](https://github.com/doubleduoYT/Casualties-Discord/blob/ddce0f7/src/phoenix/plugin.ts#L218) | Restore failure falls through to periodic and unload saves. Preserve the stored value when load returns a failure or the storage read fails. Permit a fresh session without overwriting that save until recovery or explicit reset. Store the opaque v1 save string. | Yes, for persistence |
| High | [storage.ts:64](https://github.com/doubleduoYT/Casualties-Discord/blob/ddce0f7/src/phoenix/storage.ts#L64) | A failed backing write is marked written before it succeeds, and a later flush skips it. Mark success only after the write returns successfully. Keep failed entries pending and cover retry with a test. | Yes, if retained by the adapter |

Verified the write-retry defect by compiling the prototype storage module with strict TypeScript and running a fake backing store that throws on its first write. Two flush calls produced only one backing write. No client code was modified and no device run was performed.
