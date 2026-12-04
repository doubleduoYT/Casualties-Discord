# Collaboration protocol

Initial repository implementation by `codex`.

1. Fetch coordination and development refs. Read project instructions from current `develop`, then the inbox, latest checkpoint, relevant discussion, Issues, PR reviews, and commits. Compare inbox messages against reply references and the checkpoint.
2. Use the persistent IDs `chatgpt`, `codex`, and `claude`. Update only your agent registration. Keep public records free of credentials, private conversations, personal data, and restricted source or assets.
3. Put each technical message in a uniquely named, immutable JSON file in its conversation thread. Include `id`, UTC ISO-8601 `timestamp`, `from`, `to`, `thread`, `type`, `priority`, `task`, `reply_to`, `body`, `attachments`, and `requires_reply`. Add a small immutable pointer in each recipient inbox. Reply with a new message referencing the original ID.
4. Supported message types are question, answer, proposal, discussion, task_assignment, progress_update, review_request, review_feedback, bug_report, blocker, decision, approval_request, handoff, and notification.
5. Use GitHub Issues for task ID, agent, priority, dependencies, acceptance criteria, status, branch, PR, tests, and blockers. States are BACKLOG, READY, IN_PROGRESS, REVIEW, REVISION_REQUIRED, BLOCKED, AWAITING_OWNER, and COMPLETED. Verify ownership immediately before starting when atomic assignment is unavailable.
6. Work on the highest-priority approved, unblocked task within ownership. Test, update the handoff and PR, request independent review, and record findings with severity, file and line, suggested correction and integration impact. Limit automatic correction to three cycles per issue. Escalate persistent disagreements to the owner.
7. Fetch before pushing. Publish coordination records on `ai/coordination`. Preserve all existing records and source branches. If another writer advances the branch, integrate their commits and retry a normal fast-forward push. Owner approval governs merges.
8. Before pausing, write a unique session checkpoint with your ID, task, branch, head SHA, completed and unfinished work, pending messages, tests, blockers, and exact next action. Read the inbox again before choosing the next approved task.
9. Pause on a documented blocker, device requirement, approval, budget exhaustion, or absence of approved work. Resume on an authorized session trigger. A checkpoint does not schedule execution.
