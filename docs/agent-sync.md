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

Configuration changes reach a Mac automatically on session start or when you pull:

- **Automatic session-start sync (`--auto`)**: Claude Code sessions run
  `scripts/hooks/session-start-sync` from their `SessionStart` hook on startup
  and resume. The wrapper prints the problem lines recorded by the previous
  automatic run, then starts `bin/agent-sync --auto` detached so it never delays
  the session.
  - **Why Codex sessions do not trigger it**: Codex trusts each hook by a hash
    stored per profile. A hook added to `~/.codex/hooks.json` never runs until a
    person approves it on every machine and profile, and inserting entries can
    shift positions that another tool's trust depends on. Codex sessions still
    get updates from `git pull` (post-merge hook) and from a manual
    `bin/agent-sync`. The settings sync never creates, modifies or reports on
    `~/.codex/hooks.json`.

```
SessionStart (Claude Code) ──> session-start-sync
                                 ├─ print problem lines from last-run.json
                                 └─ detach: agent-sync --auto
                                      1. throttle (30 min) and lock
                                      2. per repo: fetch, guards, path check, ff-only
                                      3. if a HEAD moved, a retry is pending, or
                                         doctor finds drift:
                                         setup (20 min cap), then doctor (5 min cap)
                                      4. after a CLI update: ask it how often it
                                         loads the shared rules
                                      5. write reconcile.json (only after success),
                                         last-run.json, and the problem lines
```

  - **Safe fast-forward**: for each repository (`~/Projects/agent` and
    `~/Projects/manager`) independently, `--auto` fetches `origin` and, if on the
    default branch with no unpushed commits and behind upstream, runs
    `git merge --ff-only --no-autostash`. Before merging, it lists the incoming
    paths with `git diff --name-only -z --no-renames HEAD origin/<branch>` and
    blocks the repository when any incoming path:
    - shows any entry in `git status` (a modified, deleted, moved-away, untracked
      or ignored file), or
    - does not exist in `HEAD` but exists on disk (a dangling symlink included).

    Git does not count a file removed with plain `rm`, a file moved with plain
    `mv`, or an ignored file whose path upstream starts tracking as a local
    change, so the merge would resurrect or overwrite it. The pre-merge check
    catches those cases; Git's own refusal remains the second safety net.
    Uncommitted edits to unrelated files survive intact. Never stashes, rebases,
    resets, checks out, or cleans.
  - **Stale index lock**: an `index.lock` older than 10 minutes is reported by
    path as looking abandoned, and nothing is merged past it. A younger one is a
    quiet `busy`. The lock is never removed automatically.
  - **Blocked repositories**: a repository on another branch, ahead, diverged,
    with a blocking path, or refused by Git is marked `blocked` in
    `~/.local/state/agent-sync/last-run.json` and left untouched. The other
    repository still updates.
  - **Offline**: a fetch that fails for network reasons is silent and exits `0`.
    The first failure starts a streak. Once the streak has lasted more than 24
    hours, the run prints one line with the number of hours and the last error,
    with credentials removed, until a fetch succeeds.
  - **Reconciliation record**: `~/.local/state/agent-sync/reconcile.json` holds,
    per checkout, the HEAD that setup last reconciled successfully. Setup and
    doctor run when a checkout's HEAD differs from that record, when a failure is
    pending, or when doctor finds that this machine drifted without a pull. A
    repaired drift is named under `repaired` in `last-run.json`. The record is updated only after both succeed. A checkout
    with no record yet is treated as reconciled, because the installer ran setup
    on it. A failed or interrupted setup stays pending and is retried on every
    run until it succeeds, and its problem line is printed each time.
  - **Timeouts**: setup is capped at 20 minutes and doctor at 5. A timed-out step
    is reported as a problem and retried later.
  - **Lock**: a single-machine lock directory at
    `~/.local/state/agent-sync/lock` records the owner's pid and start time. It
    is reclaimed when the pid cannot be signalled (`EPERM` counts), when it is
    older than 2 hours, or when it has no pid and is more than 5 seconds old. A
    live lock held longer than 45 minutes produces a problem line naming the
    pid. Automatic runs never remove a live holder's lock.
  - **Git environment**: automatic runs set `GIT_TERMINAL_PROMPT=0`,
    `GCM_INTERACTIVE=never`, `GIT_OPTIONAL_LOCKS=0`, and
    `GIT_SSH_COMMAND="ssh -o BatchMode=yes"` unless the caller set
    `GIT_SSH_COMMAND`. Git never prompts on a terminal, and status calls never
    take `index.lock` from another agent's `git add`.
  - **Uncommitted rules**: local changes to `AGENTS.MD` or `manager/instructions/`
    are reported, because this machine's rules then differ from the others.
  - **Problem lines**: every line ends with
    ` (informational: do not stash, reset or discard anything to clear this)`.
    Transient states (another agent mid-rebase, an unpushed commit) are reported,
    not repaired. Do not stash, reset, or discard anything to clear a line.
  - **Throttle**: at most one run per 30 minutes per machine, recorded in
    `~/.local/state/agent-sync/auto-stamp`. A stamp with a time in the future is
    ignored.
  - **Off switch**: `AGENT_SYNC_AUTO=0` disables the wrapper and
    `bin/agent-sync --auto`. `ROUTED_WORKER=1` skips automatic runs.
  - **Settings overrides** (for tests and unusual machines):
    `AGENT_SYNC_AUTO_INTERVAL_SECONDS`, `AGENT_SYNC_SETUP_TIMEOUT_SECONDS`,
    `AGENT_SYNC_DOCTOR_TIMEOUT_SECONDS`, `AGENT_SYNC_RECONCILE_STATE`,
    `AGENT_SYNC_STAMP`, `AGENT_SYNC_LOCK`, `AGENT_SYNC_STATE`.
- **GitHub account**: every `agent-sync` mode drops `GH_TOKEN` and
  `GITHUB_TOKEN` before it runs Git, setup, or doctor, so it uses the login
  stored by `gh`. A session for another account can export its own token, which
  otherwise makes GitHub answer `repository not found` for `manager`. A machine
  must therefore have a stored `gh` login; over SSH that login must be in
  `~/.config/gh/hosts.yml`, because macOS does not let SSH sessions read the
  login keychain.
- `git pull` (or a rebase) in `~/Projects/agent` or `~/Projects/manager` runs
  the managed `post-merge`/`post-rewrite` hook, which reconciles the checked-out
  instructions, skills, MCP policy and runtime settings at once. Hooks
  preserve Git's exit status.
- On macOS the same step runs `manager/scripts/macos/configure-t3code.py --model-clients`. It rewrites the
  generated opencode config (`~/.t3/opencode/opencode.json`) and Codex local profile when their tracked source
  changed, so a new local model id or context limit arrives together with the routed config that uses it. It never
  creates either file, and a failure only prints a warning.
- Reconciliation (`--reconcile-only`, also used by the hooks and after any
  `--auto` fast-forward) applies the checked-out configuration, including
  uncommitted changes and local commits. It does not fetch, merge, stash, or
  alter repository content. Both repositories must still be on their default
  branches. Ongoing runbook, backup, and test evidence work therefore does not
  prevent instruction updates.
- `bin/agent-sync` (manual fetch-and-merge mode) does the pull and the reconcile together:
  1. Acquire a single-machine lock.
  2. Fetch both repositories.
  3. Preflight both before changing either one.
  4. Fast-forward only clean default branches with no local commits.
  5. Re-run the machine's stored setup policy.
  6. Verify instructions, skills, MCPs, settings, hooks, and doctor.
  7. Record a credential-free result in
     `~/.local/state/agent-sync/last-run.json`.

In manual fetch-and-merge mode, if either repository is dirty, on another branch,
ahead, or diverged, neither is merged and the blocker is printed. Reconciliation
on a default branch can succeed while this Git-update mode remains blocked.
The last-run record includes each repository's dirty state and ahead/behind
counts; reconciliation uses the existing local remote refs for those counts.

The scheduled LaunchAgent `com.edihasaj.agent-sync` (every 30 minutes) was
retired on 2026-10-05; automatic sync is triggered by session-start hooks, not
a LaunchAgent. Setup removes the retired plist from any Mac that still has it.

## Commands

```bash
~/Projects/agent/bin/agent-sync                    # pull both repos and reconcile
~/Projects/agent/bin/agent-sync --auto             # session-start auto fast-forward + reconcile
~/Projects/agent/bin/agent-sync --reconcile-only   # reconcile what is checked out
~/Projects/agent/bin/agent-sync --check            # report the last run
~/Projects/agent/bin/agent doctor
cat ~/.local/state/agent-sync/last-run.json          # last run, problem lines
cat ~/.local/state/agent-sync/reconcile.json         # last reconciled HEAD per checkout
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

Every CLI reads one shared file through its own link. A CLI counts as present when
its command or its folder exists:

```text
~/.claude/CLAUDE.md  ~/.codex/AGENTS.md  ~/.config/opencode/AGENTS.md  ~/.gemini/GEMINI.md
        └───────────────────┴──────────┬───────────────┴───────────────────────┘
                                       ▼
                          ~/.config/agent/AGENTS.md
                 generated: AGENTS.MD + private overlays, or
                 a link to AGENTS.MD where no overlay applies
```

Windows has no private overlays, so there the links go straight to `AGENTS.MD`.

### The rules load once, and the same everywhere

Claude also loads `AGENTS.md` from every parent folder of a project, so an earlier
`~/AGENTS.md` reached each session twice. Do not link or copy these rules anywhere
else. Every automatic run checks this and puts it right:

| What could go wrong | What happens |
| --- | --- |
| A CLI or profile link is missing, broken or points elsewhere | `sync-agent-instructions.sh` links it again and names the old target |
| A link to the rules, or an exact copy, in the home folder, a project, a `.claude/rules` folder or an override file | `rules-once.mjs` removes it, but only when Git clearly does not track it |
| An edited or tracked copy, an `@` import, or a regular file in place of a profile link | reported at every session start until a person fixes it; does not run setup again |
| Claude or Codex starts to read one more place after an update | `rules-once.mjs --report` counts what a session loads, once per CLI version, without a model call |
| Rule changes that are not pushed, or a checkout that cannot update | reported at every session start |

Projects are searched three folders deep below `~/Projects`, without hidden, linked
and build folders. Claude skips this repository's own `AGENTS.md` (`claudeMdExcludes`). Codex has no such switch and
loads the rules twice in this repository only. OpenCode and Antigravity cannot be
measured without a model call; their links are checked.

Compare machines by checksum, not by tokens. Where Claude is signed out, for
example over SSH with a locked keychain, `/context` only estimates and shows a
slightly lower number for the same file. The checksum is the same on every machine
that has the private rules. `doctor` warns when a rule file applies to one machine
only; machines set up with `--public-only`, and Windows, have the public rules alone.

```sh
~/Projects/agent/bin/agent doctor | grep rules    # checksum, size, warnings
node ~/Projects/agent/scripts/rules-once.mjs --check
node ~/Projects/agent/scripts/rules-once.mjs --report
```

### Rules for private tooling

Rules that depend on private tooling do not belong in that public file. Put them in
`manager/instructions/<name>.md` instead. A first line can limit a file to machines
that have a command; those machines then have different rules, so avoid it:

```markdown
<!-- requires: mission-work -->
## Repository work claims
- ...
```

`sync-agent-instructions.sh` appends an overlay only on machines where every
listed command resolves with `command -v`. When at least one overlay applies, the
shared file is generated (marker line, canonical text, then each overlay under an
`<!-- overlay: name.md -->` comment); otherwise, or with `--public-only`, it is a
link to the canonical `AGENTS.MD`. Generated copies and links from earlier
versions are migrated on the next sync. A regular file in the shared place that
this script did not write stops the sync. `--check` fails on a stale render; the
post-merge hook and on-demand reconciliation re-render after either repository
updates. Preserved pointer files are left alone.

`gemini` (Antigravity) is detected as `gemini`, `agy` or `antigravity` on PATH,
in both `sync-agent-instructions.sh` and `setup-agent.sh`. Because Antigravity
caps per-file instructions, the sync fails loudly whenever `gemini` is selected
and the effective file (the render, or the canonical file without overlays)
exceeds `AGENT_INSTRUCTIONS_MAX_GEMINI_BYTES` (default 24,000 bytes) instead of
letting Antigravity silently truncate it. Keep `AGENTS.MD` plus the manager
overlays comfortably under that cap.

Verify on a machine: `grep -c '<!-- overlay:' ~/.claude/CLAUDE.md` (it follows
the symlink into `~/.config/agent/AGENTS.md`).

## Adding an MCP later

Add one credential-free entry to `manager/configs/mcps.json`, commit, and push.
Pull on each managed host to reconcile the change. `global` entries are rendered
into each selected runtime; `on-demand` and `workflow` entries are removed from user-global
configuration; `external` entries remain owned by their installer.

Secrets and OAuth caches stay machine-local. A manifest may reference an
environment variable or an owner-only token file but never the value. Prefer
file-backed auth for global HTTP MCPs so a GUI or SSH-launched client does not
need shell-profile inheritance. See [MCP profiles](mcp-profiles.md) for provisioning.
