---
summary: 'Index of slash commands (prompts) and where they live.'
read_when:
  - Auditing or updating slash command docs.
---
# Slash Commands

Source of truth: this directory.

Sync targets:
- Every runtime's command directory links `<name>.md` -> `docs/slash-commands/<name>.md`: `~/.claude/commands`, `~/.codex/prompts` and Antigravity's `workflows`.

`scripts/sync-agent-skills.sh` creates the links, and it runs on every pull through `agent-sync`, so adding or removing a command needs no extra step. Do not hand-edit runtime-specific command files. A leftover generated copy is replaced by the link automatically; a file with your own content is kept and reported.

Codex loads custom prompts from `~/.codex/prompts`; restart Codex or open a new Codex chat after syncing prompt changes.

Codex CLI 0.137 does not expose these custom prompts as native slash-menu commands, and rejects unknown leading-slash commands before the model sees them. `AGENTS.MD` carries a fallback rule: in Codex, send `handoff` or `!handoff` instead of `/handoff`; send `pickup` or `!pickup` instead of `/pickup`; same pattern for the other command names.

## Available commands
- `/acceptpr` — Land one PR end-to-end (changelog + thanks, lint, merge, back to main).
- `/fixissue` — Fix an issue end-to-end (tests, changelog, commit, push, comment, close).
- `/handoff` — Capture current state for the next agent (running sessions, tmux targets, blockers, next steps).
- `/landpr` — Land PR via temp-branch rebase + full gate (`pnpm lint && pnpm build && pnpm test`) before commit; merge via `gh pr merge` (rebase/squash) and verify GitHub state = `MERGED` (never `CLOSED`).
- `/pickup` — Rehydrate context when starting work (status, tmux sessions, CI/PR state).
- `/qa` — Run a project's Probeport QA playbook from any chat, follow it, fix-loop or report, and record operator corrections as playbook changes.
- `/raise` — If changelog is released, open next patch `Unreleased` section (commit + push `CHANGELOG.md`).
- `/sectriage` — Finish GHSA triage end-to-end (land fix, run gates, patch advisory via `gh api`, ready to publish later).

See the individual files in this directory for details.
