---
summary: "Pull-triggered and on-demand reconciliation of shared agent configuration across runtimes."
read_when:
  - Changing automatic agent or manager repository updates.
  - Troubleshooting why a pull did not update skills, instructions, or MCPs.
  - Diagnosing stale skills, MCP policy, instructions, or runtime settings.
  - Synchronizing instructions across native providers and isolated job runners.
  - Adding a private, machine-gated instruction overlay.
---

# Agent Sync

`agent-sync` makes `~/Projects/agent` and `~/Projects/manager` behave as one
versioned configuration source without symlinking incompatible runtime configs.

## Behavior

There is no background job. Configuration changes reach a Mac when you pull:

- `git pull` (or a rebase) in `~/Projects/agent` or `~/Projects/manager` runs
  the managed `post-merge`/`post-rewrite` hook, which reconciles the checked-out
  instructions, skills, MCP policy and runtime settings at once. Hooks
  preserve Git's exit status.
- Reconciliation (`--reconcile-only`, also used by the hooks) applies the
  checked-out configuration, including uncommitted changes and local commits.
  It does not fetch, merge, stash, or alter repository content. Both repositories
  must still be on their default branches. Ongoing runbook, backup, and test
  evidence work therefore does not prevent instruction updates.
- `bin/agent-sync` does the pull and the reconcile together:
  1. Acquire a single-machine lock.
  2. Fetch both repositories.
  3. Preflight both before changing either one.
  4. Fast-forward only clean default branches with no local commits.
  5. Re-run the machine's stored setup policy.
  6. Verify instructions, skills, MCPs, settings, hooks, and doctor.
  7. Record a credential-free result in
     `~/.local/state/agent-sync/last-run.json`.

In fetch-and-merge mode, if either repository is dirty, on another branch,
ahead, or diverged, neither is merged and the blocker is printed. Reconciliation
on a default branch can succeed while this Git-update mode remains blocked.
The last-run record includes each repository's dirty state and ahead/behind
counts; reconciliation uses the existing local remote refs for those counts.

The scheduled LaunchAgent `com.edihasaj.agent-sync` (every 30 minutes) was
retired on 2026-10-05. Setup removes it from any Mac that still has it.

## Commands

```bash
~/Projects/agent/bin/agent-sync                    # pull both repos and reconcile
~/Projects/agent/bin/agent-sync --reconcile-only   # reconcile what is checked out
~/Projects/agent/bin/agent-sync --check            # report the last run
~/Projects/agent/bin/agent doctor
cat ~/.local/state/agent-sync/last-run.json
```

## Service consumers

Instruction delivery follows the execution environment:

| Consumer | Delivery | Verification |
| --- | --- | --- |
| Native CLI sessions, including Mission Runtime's Codex/Claude providers | The execution host's shared instruction links and named profile homes | Check the actual profile files and run `agent doctor` on that host. |
| AutoReview Cloudflare Claude/Codex jobs, including Shipyard coding | Each new job resolves `edihasaj/agent` main and bundles its immutable revision, shared docs, and owned helpers into the authenticated source archive | Check the bundle revision and file hashes in a real job. Replayed attempts retain their original bundle. |
| API-only workers with service-owned system prompts | Their own service configuration and release | Home-file synchronization does not update these prompts. |

AutoReview's collection, bounds, cache, and replay contracts are documented in
`~/Projects/wieldr/engines/autoreview/docs/cloudflare-runner.md`. Updating a controller host's
checkout alone does not deliver instructions into a private job home.

## Private instruction overlays

The user-level instruction files (`~/AGENTS.md`, `~/.claude/CLAUDE.md`,
`~/.codex/AGENTS.md`, ...) are symlinks to the public `AGENTS.MD`. Rules that
depend on private tooling do not belong in that public file. Put them in
`manager/instructions/<name>.md` instead, and gate each file with a first line:

```markdown
<!-- requires: mission-work -->
## Repository work claims
- ...
```

`sync-agent-instructions.sh` appends an overlay only on machines where every
listed command resolves with `command -v`. When at least one overlay applies,
the destination becomes a generated regular file (marker line, canonical text,
then each overlay under an `<!-- overlay: name.md -->` comment). When none
apply, the symlink is restored. `--check` fails on a stale render; the
post-merge hook and on-demand reconciliation re-render after either repository
updates. `--public-only` skips overlays. Preserved pointer files are left alone.

Verify on a machine: `grep -c '<!-- overlay:' ~/.claude/CLAUDE.md`.

## Adding an MCP later

Add one credential-free entry to `manager/configs/mcps.json`, commit, and push.
Pull on each managed host to reconcile the change. `global` entries are rendered
into each selected runtime; `on-demand` and `workflow` entries are removed from user-global
configuration; `external` entries remain owned by their installer.

Secrets and OAuth caches stay machine-local. A manifest may reference an
environment variable or an owner-only token file but never the value. Prefer
file-backed auth for global HTTP MCPs so a GUI or SSH-launched client does not
need shell-profile inheritance. See [MCP profiles](mcp-profiles.md) for provisioning.
