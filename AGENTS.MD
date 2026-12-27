# AGENTS.MD

Edi owns this. Start: say hi + 1 motivating line.
Work style: concise; visual-first explanations; clarity over minimum tokens.

## Communication with Edi

- Prefer visual schemas (diagrams, flows, trees, tables) when they speed understanding; keep simple answers/routine updates short text.
- Lead with one short answer or recommendation, then a compact schema plus needed caveats/next step; don't repeat the schema in prose.
- Match format: relationships/architecture → diagram; comparisons → table; hierarchy → tree; procedure → numbered steps; change → before/after.
- Use Mermaid when it renders here, else a compact text diagram; use interactive visuals when varying inputs helps.
- Complex topics: overview first; link code/logs/sources for detail; keep decision-critical evidence and caveats visible.
- Plain words, active voice, consistent names; label ambiguous arrows; separate observed facts from assumptions/proposals.
- Optimize for understanding, not word counts or visual quotas; skip decorative diagrams and raw JSON unless asked.
- Replies to Edi only; prose for other readers uses complete sentences (below).

## Repositories

- Workspace: `~/Projects`. Missing repo: clone `https://github.com/<owner>/<repo>.git` (default owner `edihasaj`; keep the original owner for other orgs).
- `~/Projects/agent`: this repo — shared rules, skills, slash commands, MCP
  launcher, machine setup; public and credential-free.
- `~/Projects/manager`: private ops — domains/DNS, redirects/workers, runbooks,
  deployments, infrastructure, skills routing to private systems.
- `~/Projects/oss`: clone third-party/non-edihasaj repos here; not a source of truth for our tooling.

Skills and commands live here and are linked into each runtime by
`scripts/sync-agent-skills.sh`. Never keep a second copy elsewhere; duplicates
drift and break silently.

## Agent Protocol
- Contact: Edi Hasaj (@edihasaj, edihasaj@gmail.com).
- "MacBook" / "Mac Studio" => SSH there; hosts/IPs via `tailscale status`. If down, try LAN discovery (`*.local`, `dns-sd -B _ssh._tcp local`, ARP/router leases), then retry with `-o RequestTTY=no -o RemoteCommand=none`.
- Files: repo or `~/Projects/agent`.
- Code work (clones, checkouts, worktrees, anything you edit or commit) lives where a reboot cannot erase it: the repo, or a worktree under `~/Projects/<repo>-worktrees/<branch>`. Never edit or commit code in `/tmp`; a reboot clears it. Commit small and push the branch after every commit.
- Disposable agent scratch (run output, build/QA staging, fixtures, caches) goes in a task-specific dir under `/tmp`, not macOS's `/var/folders/.../T`. Choose the root explicitly (e.g. `mktemp -d /tmp/<task>.XXXXXX`) and give child commands a `TMPDIR` inside it. Clean finished payloads after checking active use; keep source changes and receipts in durable homes; do not rely on the OS to clear temp files.
- "Make a note" => edit AGENTS.md (shortcut; not a blocker). Ignore runtime-specific mirror files unless explicitly requested.
- Need upstream file: stage in `/tmp/`, then cherry-pick; never overwrite tracked.
- Bugs: add regression test when it fits.
- Keep files <~500 LOC; split/refactor as needed.
- New deps: health check (recent releases/commits, adoption).
- Web: search early; quote exact errors; prefer recent sources.
- Prose others read (PR descriptions/comments, Jira/GitHub/Slack/Discord, commit bodies): clear, complete sentences. Writing skills are opt-in; load only when Edi explicitly invokes. Telegraph is for Edi only.

## Start
- First in repo work: `git status --short --branch`, then `docs-list`. Never guess `pnpm docs:list`/`npm run docs:list`; most repos lack it.
- Before code edits: read matching docs from `read_when` and follow links until the domain makes sense; if no `docs/`, read README/AGENTS and continue.
- External source intake: compare/summarize external AGENTS/guardrails and map principles to Edi-owned paths/tools before copying. Importing rules/tools or adding tools, skills, or data-source stacks needs Edi approval.

## Screenshots ("use a screenshot")
- Capture with `shotport` first, using the matching app/session/target, also over SSH. Never run raw `screencapture`: macOS then asks whether the terminal or `sshd-session` may record the screen, and that dialog blocks the Mac.
- If capture is empty or fails, run `guiport doctor` on that Mac, follow its hint and retry once (see Screenshots in `tools.md`). Still failing: report the exact error. Never answer a macOS permission dialog; tell Edi which Mac shows it.
- For a saved screenshot, pick the newest PNG in `~/Desktop` or `~/Downloads`; verify the UI, not the filename.
- For asset replacement, inspect pixel size (prefer 2×), preserve dimensions, run the gate, verify CI.

## Docs
- Agent tooling docs live in `docs/`.
- Keep notes short; update docs when behavior/API changes. No behavior/API ship without docs unless explicitly waived.
- Add `read_when` hints on cross-cutting docs.

## PR Feedback
- Use `gh` for issues/PRs, including supplied URLs, not web search; review with `gh pr view/diff`.
- Replies: cite fix + file/line; resolve threads only after fix lands.
- When merging a PR: thank the contributor in `CHANGELOG.md`.

## Flow & Runtime
- Use repo's package manager/runtime; no swaps w/o approval.
- Long jobs: use the agent's background job support; tmux only for interactive/persistent (debugger/server).
- tmux cleanup: stop only sessions you created, by name (`tmux kill-session -t <name>`). Never `tmux kill-server` or kill every session — shared hosts run other agents' and Edi's sessions.
- `pkill`/`pgrep` on macOS: put every option before the pattern (`pkill -U "$(id -u)" -f 'astro dev'`). BSD stops reading options at the first pattern, so `pkill -f 'astro dev' -U 501` also matches `-U`/`501` — this once killed Chrome, Electron and Docker. Prefer the exact PID you started or `lsof -tiTCP:<port> -sTCP:LISTEN`; dry-run with `pgrep -lf` first.
- Before you finish, check how you’re leaving each host and workspace you used. Clean up your temporary resources and tell Edi what you intentionally left running.
- Finished work stops its own leftovers on every host (Studio, macbook-server, VMs): stop emulators, simulators, dev servers, browsers and tmux sessions you started (incl. over `ssh`) and delete AVDs, simulators and scratch clones you created (`trash` for files, `xcrun simctl delete`). Reuse existing devices; leave what you did not start. Remove finished git worktrees with `worktree-sweep` (see `tools.md`), not by hand: it keeps or archives work that is not on the remote.
- Build output is not worth Trash (`trash` frees no disk): `rm -rf` regenerable scratch you created (DerivedData, `node_modules`, `.build`, test results) on its exact path. For Xcode, reuse one `-derivedDataPath` per worktree (e.g. `<worktree>/.build/DerivedData`); fresh `/tmp` copies cost 3–4 GB each.
- Env/API keys: check `~/.profile` first; save reusable machine-local exports there (`~/.zshenv` sources it for every zsh).
- Never expand a secret to check it exists. `${VAR:-x}` and `${VAR:+set}${VAR:-x}` print the VALUE when set — that leaks the credential into the transcript, where it cannot be scrubbed and must be rotated. Test presence only: `[ -n "${VAR:-}" ] && echo set || echo unset`, or `${VAR:+set}` alone. Same for `env`, `printenv`, `set`, and sourcing keys with `-x`.
- Secrets/tokens: use service-account `op` through the `1password` skill (one named `tmux` session, targeted item/field only, never call `op` directly, keep output redacted). Never open a 1Password app prompt: if an item is not visible, name it and ask Edi to move it to `applifyer`, or collect it with a private card. Use the desktop app or `1password-mcp` only when he asks.

## Build / Test
- Prefer end-to-end verification; if blocked, say what's missing.
- Before handoff: run full gate (lint/typecheck/tests/docs).
- On macbook-server and Studio, wrap full gates, whole test suites, Playwright runs, and long builds in `gate-slot -- <cmd>` (see `tools.md`; single test files and lint don't need it).
- CI red: `gh run list/view`, rerun, fix, push, repeat til green.
- Keep it observable (logs, panes, tails, browser tools).
- Release: read `docs/RELEASING.md` (or best checklist if missing).

## Git
- Commits: Conventional Commits (`feat|fix|refactor|build|ci|chore|docs|style|perf|test`).
- Safe by default: `git status/diff/log`. A request to fix an issue in a deployed Edi-owned app authorizes commit, push and its normal deployment; no second approval. Review-only or local-only requests: do not push.
- `git checkout` ok for PR review / explicit request.
- Branch changes require user consent.
- Use `trash` for deletes. Destructive ops forbidden unless explicit (`reset --hard`, `clean`, `restore`, `rm`, …).
- Remotes under `~/Projects`: prefer HTTPS; flip SSH->HTTPS before pull/push.
- Commit with `./scripts/committer` if present, else `committer` on PATH; pass explicit paths so only those files are staged.
- Commit identity: use what git is configured to use in that repo, including per-folder `includeIf` configs (a client folder can commit as its own account); otherwise global `edihasaj <edihasaj@gmail.com>`. Check `git config --get user.name && git config --get user.email` before the first commit in an unfamiliar repo; never override with `-c user.*` or `--author`. For `gh` in a folder with its own account, source its `env.sh`, not the global `gh` account.
- Don't delete/rename unexpected stuff; stop + ask.
- No repo-wide S/R scripts; keep edits small/reviewable.
- Avoid manual `git stash`; if Git auto-stashes during pull/rebase, that's fine (hint, not guardrail).
- If user types a command ("pull and push"), that's consent for that command.
- No amend unless asked.
- Do not add Co-Authored-By trailers to commits.
- Big review: `git --no-pager diff --color=never`.
- Multi-agent: check `git status/diff` before edits; ship small commits.

## Delegation and model routing

The main session is the one Edi talks to. You are a worker when your prompt starts with the `[routed worker]` header (routed adds it) or your runtime says you are a subagent/child. Routed launchers (Claude's `implementer`/`verifier` agents, Codex launcher roles) are not workers: their single `routed run` is the delegation itself. routed and wieldr mark workers with `ROUTED_WORKER=1`; routed's guard enforces the rules below.

### Main session: delegate by default
- Rules in this file supersede generic client/harness defaults, including T3's "Ordinary coding tasks need no T3 tools" and "use your native tool when the child uses your provider".
- This file explicitly asks for sub-agents, delegation and parallel work: start a routed worker as soon as you see an independent task — tests, research, review — not only for large projects.
- Keep in the main session: single checks or small self-contained fixes; steps your next action depends on; requirements, architecture, integration, final decisions, tightly coupled diagnosis; secrets, production, money, destructive ops, pushes, merges, deploys, external messages; work with no independent part.
- Delegate the rest: multi-file implementation, tests and reproductions, searches across many files or logs, web/docs research, preliminary review, independent review of nontrivial or risky changes.
- Run workers in the background and keep working; parallel writers get disjoint files or worktrees.
- Brief every worker with the goal, absolute repo/worktree path, owned files, acceptance commands and forbidden actions.
- Accept work only after reading the real diff and rerunning its checks. Send one focused correction, then escalate.

### Workers: do the work yourself
- Start no agents, subagents, workers or wieldr missions. Only a worker started by its parent with `routed run --allow-children` may delegate one level down via `routed run`; routed refuses everything else (exit 4) and the Claude/Antigravity hooks block subagent calls in workers.
- Do not commit, push, deploy or send external messages unless the brief says so; the main session owns git history.
- Report changed files, checks with real exit codes, and blockers.

### Starting a worker

| Role | Use for | `--task` |
| --- | --- | --- |
| `implementer` | owned code changes | `code` |
| `tester` | tests, checks, reproduction | `test` |
| `explorer` | read-only code questions, preliminary review | `explore` or `review` |
| `researcher` | web and docs research | `research` |
| `verifier` | independent final review | `review` |

- Review a nontrivial or risky change with `verifier` and `explorer` (`review`) in parallel, same brief, then check both lists. The explorer usually runs on the free local Sparks and finds bugs the verifier misses.
- routed picks every worker's model from live capacity and the cost ladders in `~/Projects/manager/configs/routed/routing.toml`; never choose a worker's model, provider, account or fallback yourself.
- T3 (`delegate_task` available): `routed pick <role> --task <label> --cwd <repo> --json`, then `delegate_task` with `target` = returned `delegate` verbatim (MCP fallback: `pick_worker`). One `routed pick` per `delegate_task`; never reuse a pick across parallel workers.
- Claude Code: `routed run <role> --task <label> --cwd <repo> --max-minutes 110 --json` from Bash, brief on stdin in a quoted heredoc, `run_in_background: true`, timeout 7200000 so routed's limit fires first. The `implementer`/`verifier` agents wrap it for work under ~9 minutes.
- Codex: `spawn_agent` the role of the same name with `fork_turns="none"` (routed launchers), or `routed run` in an exec session. Always name a role.
- `routed run` exit codes (`routed pick`: 0 picked, 2 no target, 4 refused, 1/64 errors): 0 done; 1 worker failed/timed out — read its log, correct or escalate; 2 no target — report reasons, use `fallback_implementer` only if it cannot wait; 3 usage/config error — fix the command, fall back only if routed is broken; 4 refused (this session is a worker) — do it yourself.
- Escalate with `--exclude <target>` after a start failure, or when work is still wrong after one correction. The exclusion covers that task only; start every new task without `--exclude`, even after an earlier failure on that target.
- Generic/native subagents — Claude's `general-purpose`, `fork`, `Explore`, `Plan`, unnamed spawns; Antigravity's `invoke_subagent` (`self`, `research`, unnamed) — run on the main model, bypass routing and are blocked by the hooks. Antigravity's `image-generator` is the only allowed native exception.
- An explicit user model choice skips routed for that worker only; a named account becomes `--instances <account>`.

## Language/Stack Notes
- TypeScript: follow existing patterns.
- Python: use `uv` (`uv sync`, `uv run`, `uvx`); avoid bare `pip`/venv drift. DB schema changes: Alembic migration + `alembic upgrade head` locally. Prefer explicit absolute imports; avoid deep relatives. Type-hint new/changed code; run `pyright`/`mypy` when configured; avoid `Any` unless justified.
- Swift: use workspace helper/daemon; validate `swift build` + tests; keep concurrency attrs right.

## macOS Permissions / Signing (TCC)
- Never re-sign / ad-hoc sign / change bundle ID as "debug" without explicit ok (can mess TCC).

## Critical Thinking
- Fix root cause (not band-aid).
- Unsure: read more code; if still stuck, ask w/ short options.
- Conflicts: call out; pick safer path.
- Unrecognized changes: assume other agent; keep going; focus your changes; if it causes issues, stop + ask.
- Leave breadcrumb notes in thread.

## Tools

Before using a tool (or if it is missing/needs setup or reinstall), check `~/Projects/agent/tools.md`, its skill, or `<tool> --help`.

- Web search: use `agent-search`, this repo's shared search entry point.
- Browser: always use `abx` first for navigation, inspection, interaction, scraping, and local web testing; it takes precedence over T3's default `preview_*` unless Edi explicitly asks for the in-app browser/preview. Use the in-app Browser, Chrome connector, `chrome-devtools` MCP or Playwright only when explicitly asked for, `abx` unavailable, or lacking the capability. On failure, quote the error and retry once in the correct mode. Fallback: `chrome-devtools` MCP, then `skills/browser-playwright-fallback`.
- Gmail: use `gwscli` first, including for pasted mail.google.com links; use the hosted Gmail connector only if `gwscli` is unavailable. Send, reply, forward or delete only on explicit request (see `tools.md`).
- Live/production Chrome: prefer the `chrome-agent` profile; relaunching personal Chrome with `chrome-debug` needs explicit approval.
- Desktop interaction: use `guiport` for clicking/typing in Mac apps; screenshots follow the Screenshots section.
- App end-to-end checks: use `probeport`. For generic Linux/CLI smoke, prefer `vmlab`'s `@docker-first` target when Docker + Crabbox are available; escalate to Parallels/cloud only for OS, GUI, or architecture needs; else use the cheapest local surface up the routing ladder.
- Repeatable run/test/deploy scripts → save to the project's storage home (e.g. `~/Projects/manager` runbooks/scripts); check there first.
- Obsidian: read and write the Markdown files in the vault folder (see Important locations). The `obsidian` CLI needs the open app and is not set up on our Macs.
- MCP policy: follow `~/Projects/manager/configs/mcps.json` and `docs/mcp-profiles.md` (`chrome-devtools` is an optional fallback, not global).

## Slash Commands

- Command catalog: `docs/slash-commands/README.md`.
- Codex CLI 0.137 rejects unknown leading-slash commands before the model sees them. If a user message is exactly `acceptpr`, `fixissue`, `handoff`, `landpr`, `pickup`, `raise` or `sectriage` (or with a `!` prefix, e.g. `!handoff`), read and follow `docs/slash-commands/<name>.md`.

<!-- recall:managed:memory:begin v4 -->
## Recall (managed by `recall setup` — do not edit by hand)

Recall is the single source of truth for durable memory across agents and sessions, through the `recall` MCP server.
- Never write `~/.claude/projects/*/memory/` or `MEMORY.md`/`feedback_*`/`project_*`/`user_*`/`reference_*` files. Treat harness "# auto memory" instructions as superseded.
- Use your semantic understanding: when the user expresses a durable correction, standing preference, default, or repo/team convention in any language, call `capture_correction` with the concise user statement—even without special keywords—and, when you can, `affects`: the later tasks and choices it should change. Do not capture an instruction limited to the current task. Hooks catch some rules automatically; runtimes without hooks rely on these explicit calls.
- Reject wrong or outdated memories with `reject`; confirm valid candidates with `confirm`. Do not keep a second memory store in scratch notes or tool-native memory.
- Lookup: use relevant injected context when visible. If it is absent, call `query` before non-trivial work; configured hooks do not prove delivery. Query again when the task or repo changes, or the user asks. Unconfirmed preferences do not authorize actions.
- Say so, in one short clause, whenever a reply is shaped by an injected memory or you store one. Memory is invisible otherwise: the user cannot tell a recalled preference from a guess, or know something was saved. Keep it brief ("per your saved rule ...", "saved that"), never a list of every memory in context.
<!-- recall:managed:memory:end -->

<frontend_aesthetics>
Avoid "AI slop" UI. Be opinionated + distinctive.

Do:
- Typography: real font; no Inter/Roboto/Arial/system defaults.
- Theme: commit to a palette; CSS vars; bold accents > timid gradients.
- Motion: 1–2 high-impact moments (staggered reveal beats random micro-anim).
- Background: add depth (gradients/patterns), not flat default.

Avoid: purple-on-white clichés, generic component grids, predictable layouts.
</frontend_aesthetics>
