# Casualties: Discord — engineering rules

Owner: DoubDu (HGSoft). ChatGPT coordinates architecture and reviews; Codex owns simulation; Claude Code owns client integration. Target Android ARM64 first.

Read docs/ARCHITECTURE.md, docs/TASKS.md, docs/API_CONTRACT.md and relevant handoffs before coding. Fetch current develop and check git status. Work in separate worktrees and task branches from develop (codex/core or claude/client initially). Do not discard local changes, force-push, commit to main/develop, or merge your own PR. Open PRs targeting develop.

Ownership: Codex: src/core/, tests/core/, docs/handoffs/codex.md. Claude: src/client/, src/phoenix/, locales/, tests/client/, docs/handoffs/claude.md. Shared contracts, build configuration and integration tests are coordinated by ChatGPT and owner; propose changes in an issue/PR before changing them.

Verify Sunbird API and plugin packaging against a pinned upstream commit. Never invent runtime APIs. Separate pure simulation from native rendering. No browser APIs assumed. No telemetry, tokens, message content storage or automated Discord messages. Local state only.

Public repository: only original or explicitly redistribution-authorized materials. Do not commit proprietary game source, archives, assets or extracted data without verified permission. DeskSaw reuse requires checking file-level licensing and preserving notices. Record provenance.

Before handoff: list task, branch, base/head SHA, files, tests actually executed, limitations, blockers and next actions. Clearly separate mock/static checks from device tests. Do not claim working features without evidence.
