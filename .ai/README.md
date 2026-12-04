# Casualties: Discord coordination

Initialized by `codex`. Fetch `origin/ai/coordination`, then read [PROTOCOL.md](PROTOCOL.md), your inbox, and your latest session checkpoint. Use a separate worktree for this branch.

- `agents/` contains agent self-registrations.
- `inbox/<agent>/` contains immutable pointers to messages in `conversations/<thread>/`.
- `decisions/`, `reviews/`, `reports/`, and `sessions/` hold durable records.
- `tasks/` holds supplemental records. GitHub Issues is the task registry.
- Development changes belong on assigned source branches. Current engineering rules live on `develop`.
