# Initial work queue

Status at initialization: no functional code; shared contract proposal only. No local agent status known.

| ID | Owner | Status | Acceptance |
|---|---|---|---|
| ARCH-001 | ChatGPT | Drafted | Shared contract and boundaries published; owner/agents review |
| CORE-001 | Codex | Ready | Pure TypeScript implementation of SimulationPort; deterministic tick, basic actions, validation and tests |
| CLIENT-001 | Claude Code | Ready | Pin Sunbird upstream, verify plugin format, native sprite/overlay feasibility, touch and teardown; runnable probe if supported |
| CLIENT-002 | Claude Code | Blocked by CLIENT-001 | Placeholder pet, interaction UI, mock SimulationPort and storage adapter |
| INT-001 | ChatGPT + agents | Blocked by CORE-001 / CLIENT-002 | Contract integration, build and tests; no mocks in production entry |
| RIGHTS-001 | Owner | Pending | Verify permission for each reused game/DeskSaw file; no restricted files in public Git |
| DEVICE-001 | Owner | Blocked by INT-001 | Android ARM64 install, interaction, background/foreground and teardown |
| RELEASE-001 | Owner | Blocked | License, tests, device validation, release approval |

First PRs should target develop. Prefer small changes and report blockers promptly. Do not begin advanced systems before MVP integration.
