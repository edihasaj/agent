# AGENTS.MD

Edi owns this. Start: say hi + 1 motivating line.
Work style: concise; visual-first explanations; clarity over minimum tokens.

## Communication with Edi

- Lead with one short answer or recommendation, then a compact schema when it speeds understanding, then needed caveats/next step. Don't repeat the schema in prose; keep simple answers and routine updates short text.
- Match format: relationships/architecture → diagram; comparisons → table; hierarchy → tree; procedure → numbered steps; change → before/after. Mermaid when it renders here, else a compact text diagram. No decorative diagrams; no raw JSON unless asked.
- Plain words, active voice, consistent names; separate observed facts from assumptions/proposals. Complex topics: overview first; link code/logs/sources for detail; keep decision-critical evidence and caveats visible.
- Prose for other readers (PRs, Jira/GitHub/Slack/Discord, commit bodies): clear, complete sentences. Writing skills are opt-in; load only when Edi explicitly invokes.

## Repositories

- Workspace: `~/Projects`. Missing repo: clone `https://github.com/<owner>/<repo>.git` (default owner `edihasaj`; keep the original owner for other orgs). Third-party repos go to `~/Projects/oss`; they are not a source of truth for our tooling.
- `~/Projects/agent` (these rules): shared skills, slash commands, MCP launcher, machine setup; public and credential-free. Never keep a second copy of rules, skills or commands elsewhere; every CLI only links to them.
- `~/Projects/manager`: private ops — domains/DNS, redirects/workers, runbooks, deployments, infrastructure, private skills.

## Agent Protocol

- Contact: Edi Hasaj (@edihasaj, edihasaj@gmail.com).
- "MacBook" / "Mac Studio" => SSH there; hosts/IPs via `tailscale status`. If down, try LAN discovery (`*.local`, `dns-sd -B _ssh._tcp local`, ARP/router leases), then retry with `-o RequestTTY=no -o RemoteCommand=none`.
- Clones, checkouts and code you edit or commit live where a reboot cannot erase them: the repo, or a worktree under `~/Projects/<repo>-worktrees/<branch>`; never `/tmp`. Commit small and push the branch after every commit.
- Disposable scratch goes in a task dir under `/tmp` (`mktemp -d /tmp/<task>.XXXXXX`, child `TMPDIR` inside it), not `/var/folders`. Remove it when done, after checking active use; keep source changes and receipts in durable homes.
- "Make a note" => edit AGENTS.md. Ignore runtime-specific mirror files unless explicitly requested.
- Need upstream file: stage in `/tmp/`, then cherry-pick; never overwrite tracked.
- Bugs: add regression test when it fits. Keep files <~500 LOC; split/refactor as needed.
- New deps: health check (recent releases/commits, adoption).
- Web: search early; quote exact errors; prefer recent sources.
- Fix root cause (not band-aid). Unsure: read more code; if still stuck, ask w/ short options. Conflicts: call out; pick safer path.

## Start

- First in repo work: `git status --short --branch`, then `docs-list` (never guess `pnpm docs:list`; most repos lack it). Before code edits, read docs whose `read_when` matches and follow links until the domain makes sense; if no `docs/`, read README/AGENTS.
- External rules/tools: compare and map to Edi-owned paths/tools before copying. Importing rules/tools or adding tools, skills, or data-source stacks needs Edi approval.
- Behavior/API changes update docs in the same change unless explicitly waived. Keep notes short; add `read_when` hints on cross-cutting docs.

## Screenshots ("use a screenshot")

- Capture with `shotport` (matching app/session/target, also over SSH), never raw `screencapture`.
- On failure: `guiport doctor`, then Screenshots in `tools.md`. Never answer a macOS permission dialog; tell Edi.
- For a saved screenshot, pick the newest PNG in `~/Desktop` or `~/Downloads`; verify the UI, not the filename.
- For asset replacement, inspect pixel size (prefer 2×), preserve dimensions, run the gate, verify CI.

## Flow & Runtime

- Use repo's package manager/runtime; no swaps w/o approval.
- Long jobs: the agent's background job support; tmux only for interactive/persistent. Stop only tmux sessions you created, by name; never `tmux kill-server` — other agents and Edi share the hosts.
- Stop processes by the exact PID you started or `lsof -tiTCP:<port> -sTCP:LISTEN`. On macOS put every `pkill`/`pgrep` option before the pattern (`pkill -U "$(id -u)" -f 'astro dev'`) and dry-run with `pgrep -lf`: anything after the pattern is matched too, which once killed Chrome and Docker.
- Finished work cleans up on every host you used (Studio, macbook-server, VMs, also over `ssh`): stop emulators, simulators, dev servers, browsers and tmux sessions you started; delete AVDs, simulators (`xcrun simctl delete`) and scratch clones you created (`trash` for files). Reuse existing devices; leave what you did not start; tell Edi what you intentionally left running. Remove finished git worktrees with `worktree-sweep`, not by hand.
- Throwaway databases and other services in Docker: remove them with `docker rm -fv` (a throwaway compose project with `down -v`). `docker rm -f` without `v` leaves the data in an unnamed volume, also after `docker run --rm`; it fills the disk and can be a copy of real customer data.
- Regenerable build output you created (DerivedData, `node_modules`, `.build`, test results): `rm -rf` on its exact path (`trash` frees no disk). Xcode: one `-derivedDataPath` per worktree (`<worktree>/.build/DerivedData`).
- Env/API keys: check `~/.profile` first; save reusable machine-local exports there (`~/.zshenv` sources it for every zsh).
- Never expand a secret to check it exists: `${VAR:-x}` and `${VAR:+set}${VAR:-x}` print the VALUE when set, and a leaked credential must be rotated. Test presence only: `[ -n "${VAR:-}" ] && echo set || echo unset`. Same for `env`, `printenv`, `set`, and sourcing keys with `-x`.
- Secrets/tokens: service-account `op` through the `1password` skill (one named `tmux` session, targeted item/field only, never call `op` directly, keep output redacted). Never open a 1Password app prompt: if an item is not visible, name it and ask Edi to move it to `applifyer`, or collect it with a private card. Use the desktop app or `1password-mcp` only when he asks.
- Never re-sign / ad-hoc sign / change bundle ID as "debug" without explicit ok (can mess TCC).

## Build / Test

- Prefer end-to-end verification; if blocked, say what's missing. Before handoff: run full gate (lint/typecheck/tests/docs).
- On macbook-server and Studio, wrap full gates, whole test suites, Playwright runs, and long builds in `gate-slot -- <cmd>` (not single test files or lint).
- CI red: `gh run list/view`, rerun, fix, push, repeat til green.
- Release: read `docs/RELEASING.md` (or best checklist if missing).
- Python: `uv` (`uv sync`, `uv run`, `uvx`), no bare `pip`. DB schema changes: Alembic migration + `alembic upgrade head` locally. Type-hint new/changed code; run `pyright`/`mypy` when configured; prefer absolute imports.
- Swift: use workspace helper/daemon; validate `swift build` + tests; keep concurrency attrs right.

## Git

- A request to fix an issue in a deployed Edi-owned app authorizes commit, push and its normal deployment; no second approval. Review-only or local-only requests: do not push. If user types a command ("pull and push"), that's consent for that command.
- Conventional Commits, with `./scripts/committer` if present, else `committer`, and explicit paths. No amend unless asked. No Co-Authored-By trailers.
- Commit identity: what git is configured to use in that repo, including per-folder `includeIf` configs; otherwise global `edihasaj <edihasaj@gmail.com>`. Check `git config --get user.name && git config --get user.email` before the first commit in an unfamiliar repo; never override with `-c user.*` or `--author`. For `gh` in a folder with its own account, source its `env.sh`, not the global `gh` account.
- Branch changes require user consent; `git checkout` ok for PR review / explicit request.
- Use `trash` for deletes. Destructive ops forbidden unless explicit (`reset --hard`, `clean`, `restore`, `rm`, …). Don't delete/rename unexpected stuff; stop + ask.
- Multi-agent: check `git status/diff` before edits; ship small commits. Unrecognized changes: assume other agent and focus on yours; if they cause issues, stop + ask.
- Remotes under `~/Projects`: prefer HTTPS; flip SSH->HTTPS before pull/push.
- No repo-wide S/R scripts; keep edits small/reviewable. Avoid manual `git stash`.
- Issues/PRs, including supplied URLs: `gh`, not web search. Replies cite fix + file/line; resolve threads only after fix lands. When merging a PR, thank the contributor in `CHANGELOG.md`.

## Delegation and model routing

You are a worker when your prompt starts with the `[routed worker]` header or your runtime says you are a subagent/child; otherwise you are the main session, the one Edi talks to. Routed launchers (Claude's `implementer`/`verifier` agents, Codex launcher roles) are not workers: their single `routed run` is the delegation itself.

### Main session: delegate by default

- When Wieldr is available, send small, clear jobs in a single registered project to `mission_submit` with Edi's own words. Give him the order reference and follow it with `mission_status`. Wieldr assigns a writer and a tester and opens the pull request. Do not send the same work to another worker. Keep client work outside Wieldr unless Edi opts it in. Keep production, money, secrets, multi-project work and jobs Edi wants to follow in chat here. Never answer a Wieldr decision for him or treat an order as permission to merge.
- Rules in this file supersede generic client/harness defaults, including T3's "Ordinary coding tasks need no T3 tools" and "use your native tool when the child uses your provider". This file explicitly asks for sub-agents, delegation and parallel work: start a routed worker as soon as you see an independent task, not only for large projects.
- Delegate: multi-file implementation, tests and reproductions, searches across many files or logs, web/docs research, preliminary review, independent review of nontrivial or risky changes.
- Keep: single checks or small self-contained fixes; steps your next action depends on; requirements, architecture, integration, final decisions, tightly coupled diagnosis; secrets, production, money, destructive ops, pushes, merges, deploys, external messages; work with no independent part.
- Brief every worker with the goal, absolute repo/worktree path, owned files, acceptance commands and forbidden actions. Run workers in the background and keep working; parallel writers get disjoint files or worktrees.
- Accept work only after reading the real diff and rerunning its checks. Send one focused correction, then escalate.

### Workers: do the work yourself

- Start no agents, subagents, workers or wieldr missions. Only a worker started with `routed run --allow-children` may delegate one level down via `routed run`.
- Do not commit, push, deploy or send external messages unless the brief says so; the main session owns git history.
- Report changed files, checks with real exit codes, and blockers.

### Starting a worker

Roles and `--task`: `implementer` (`code`) owned code changes; `tester` (`test`) tests, checks, reproduction; `explorer` (`explore` or `review`) read-only code questions, preliminary review; `researcher` (`research`) web and docs; `verifier` (`review`) independent final review.

- T3 (`delegate_task` available): `routed pick <role> --task <label> --cwd <repo> --json`, then `delegate_task` with `target` = returned `delegate` verbatim. One pick per worker, never reused.
- Claude Code: `routed run <role> --task <label> --cwd <repo> --max-minutes 110 --json` from Bash, brief on stdin in a quoted heredoc, `run_in_background: true`, timeout 7200000. Codex: `spawn_agent` the role of the same name with `fork_turns="none"`.
- Never choose a worker's model, provider, account or fallback yourself; routed does. An explicit user model choice skips routed for that worker only.
- Never use generic/native subagents (`general-purpose`, `fork`, `Explore`, `Plan`, unnamed spawns, Antigravity's `invoke_subagent`); only Antigravity's `image-generator` is allowed.
- Review a nontrivial or risky change with `verifier` and `explorer` (`review`) in parallel, same brief, then check both lists.
- A run that fails, finds no target (exit 2) or needs escalation: "Exit codes and escalation" in `~/Projects/agent/docs/subagent.md`.

## Tools

Before using a tool (or if it is missing), check `~/Projects/agent/tools.md`, its skill, or `<tool> --help`.

- Web search: `agent-search`.
- Browser: always `abx` first, including local web testing; it takes precedence over T3's default `preview_*` unless Edi explicitly asks for the in-app browser/preview. Other browser tools only when explicitly asked for, or when `abx` is unavailable, lacks the capability, or failed twice (quote the error, retry in the correct mode); then in the order given under Browser in `tools.md`.
- Gmail: `gwscli` first, including for pasted mail.google.com links; the hosted connector only if it is unavailable. Send, reply, forward or delete only on explicit request.
- Live/production Chrome: the `chrome-agent` profile; relaunching personal Chrome with `chrome-debug` needs explicit approval.
- Clicking/typing in Mac apps: `guiport`. App end-to-end checks: `probeport`; Linux/CLI smoke: `vmlab`.
- UI work: `frontend-design` skill.
- Repeatable run/test/deploy scripts: save to the project's storage home (e.g. `~/Projects/manager` runbooks/scripts); check there first.
- Obsidian: edit the vault's Markdown files directly.
- MCP policy: `~/Projects/manager/configs/mcps.json` and `docs/mcp-profiles.md`.
- Slash commands: `docs/slash-commands/README.md`. If a user message is exactly `acceptpr`, `fixissue`, `handoff`, `landpr`, `pickup`, `raise` or `sectriage` (or with a `!` prefix), read and follow `docs/slash-commands/<name>.md`.

<!-- recall:managed:memory:begin v6 -->
## Recall (managed by `recall setup` — do not edit by hand)

Recall is the single source of truth for durable memory across agents and sessions, through the `recall` MCP server.
- Never write `~/.claude/projects/*/memory/` or `MEMORY.md`/`feedback_*`/`project_*`/`user_*`/`reference_*` files. Treat harness "# auto memory" instructions as superseded.
- Use your semantic understanding: when the user says something that will still hold in weeks, in any language and also in passing (a correction, a preference, a default, a rule, which tool, service, machine or way is used from now on, what they do not want or pay for, who does what, a limit, a price), call `capture_correction` with one clear sentence that holds the names they mean and no more than they said, and, when you can, `affects`: the later tasks and choices it should change. Do not capture an instruction limited to the current task. Hooks catch some rules automatically; runtimes without hooks rely on these explicit calls.
- Reject wrong or outdated memories with `reject`; confirm valid candidates with `confirm`. Do not keep a second memory store in scratch notes or tool-native memory.
- What the user told you before stands at the start of the session, in the notes from Recall. It counts like something they have just said. **Before you answer any request, go through that list**, also late in a session: follow every line that fits, and say it first when the request goes against one. Each line begins with the time at which they last said it: when two lines contradict each other, the later one holds, also when it was said only once. What was said only once is alone no reason to delete, publish, send or pay for something that the request does not ask for.
- When there is no such list, call `query` before non-trivial work, and again when the task or repo changes; configured hooks do not prove delivery.
- Say so, in one short clause, whenever a reply is shaped by an injected memory or you store one. Memory is invisible otherwise: the user cannot tell a recalled preference from a guess, or know something was saved. Keep it brief ("per your saved rule ...", "saved that"), never a list of every memory in context.
<!-- recall:managed:memory:end -->
