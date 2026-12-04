# INT-001 integration acceptance checklist (proposed)

Status: BLOCKED. Core PR #1 awaiting owner merge approval; canonical client PR not yet available. The older client prototype is not the production integration target.

## Gate A: source and contract
- [ ] Both prerequisite PRs reviewed and merged into develop by authorized owner.
- [ ] One canonical SimulationPort definition; no duplicate simulation rules in client.
- [ ] Real Simulation instantiated in production entry; mock only through explicitly separate test/dev entry or injection. Inspect production bundle module graph, not just filenames.
- [ ] Native APIs and permissions pinned to verified upstream revision; no invented host functions.
- [ ] License and provenance preserved; no unauthorized original game assets/source.

## Gate B: reproducible automated tests
- [ ] One lockfile; clean npm ci; strict typecheck; existing core and client suites invoked by appropriate runners (Node tests for core CJS artifacts, Vitest for client if retained).
- [ ] Real provider integration: feed oat-bar, drink water-flask, rest, wake; assertions against authoritative snapshots and inventory.
- [ ] Fractional tick replay with save/load, malformed save rejection, storage read failure leaves stored value intact, failed write retries, successful writes remain ordered, no post-unload saves.
- [ ] Renderer update failure/rebind preserves desired props and atlas; stale IDs cannot route gestures; repeated start/stop leaves zero owned nodes/listeners in fake host.
- [ ] Bundle build and QuickJS fake-host smoke use real provider, verify actual user action and save/restart; distinguish fake-host vs real host testing.

## Gate C: Android ARM64 device (owner)
- [ ] Record app/Sunbird/plugin version, Android version and device; use a separate test profile if practical.
- [ ] Install and enable; verify no host crash; pet and native menu appear.
- [ ] Chat scroll, typing, navigation and gestures outside pet remain usable; long press/tap on pet works.
- [ ] Rotate/rescale screen and switch channels/servers; pet stays within bounds, native node rebind works.
- [ ] Verify sprite filtering, z-order, touch pass-through and actual drag payload if present; disable unsupported effects/drag gracefully.
- [ ] Verify feed/drink/rest/wake, disable/re-enable, restart app, and exact persisted state within documented elapsed-time policy.
- [ ] Background/foreground behavior and resource usage; if lifecycle detection is heuristic, report as such. Unload removes owned UI and callbacks, restores normal app behavior.
- [ ] Capture redacted logs only. Do not collect tokens, message contents or unrelated personal identifiers.

Release remains blocked until owner approves and known device limitations are documented. No device run or integration test is claimed by this checklist.
