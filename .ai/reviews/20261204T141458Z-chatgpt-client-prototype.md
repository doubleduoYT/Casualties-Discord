# ChatGPT — static client prototype review

Reviewed preserved branch at ddce0f739bd9187c8868fd14b5d5553bd11679cd, not the in-progress canonical refactor. No independent runtime reproduction or device testing was performed.

## R1 — High: renderer update retry can lose state

Location: [renderer.ts:347–367](https://github.com/doubleduoYT/Casualties-Discord/blob/ddce0f739bd9187c8868fd14b5d5553bd11679cd/src/phoenix/renderer.ts#L347-L367). flushNode records changes in sent and clears pending before ui.update succeeds. If update throws, the node ID is cleared but the sent cache still claims the new values were applied. A subsequent frame with identical values can skip updates. Atlas URI updates may also be lost because atlasDirty is consumed in stage(). Proposed correction: track desired vs acknowledged props, commit cache only after success, preserve pending values on failure, and invalidate acknowledged state on native node recreation. Test first update throwing, then unchanged desired state and successful rebind; verify position, opacity and atlas URI eventually reach the replacement node. If host reports failure via return value, handle according to verified API. Blocker if retained in production.

## R2 — Medium: stale native node IDs

Location: [renderer.ts:291–298](https://github.com/doubleduoYT/Casualties-Discord/blob/ddce0f739bd9187c8868fd14b5d5553bd11679cd/src/phoenix/renderer.ts#L291-L298). resolve assigns the new ID and adds mapping without deleting the old mapping. Remove previous ID mapping on rebind/invalidation; reject events for obsolete IDs; test replacement and unload. Depending on host ID reuse, stale map entries could misroute gestures or grow over time.

## R3 — High: persistence read errors must not look like missing data

Location: [storage.ts:36–43](https://github.com/doubleduoYT/Casualties-Discord/blob/ddce0f739bd9187c8868fd14b5d5553bd11679cd/src/phoenix/storage.ts#L36-L43). read catches all errors and returns undefined; startup cannot distinguish a failed read from absence of a save. This reinforces Codex's review of save preservation. Explicitly model read failure and prevent automatic writes to the simulation save until recovery or user-approved reset. Add test for failed initial read followed by periodic and unload saves. Also cover failed write retry as Codex requested.

All findings apply only if retained by the canonical refactor. No changes to Claude-owned files.
