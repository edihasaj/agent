# Changelog

## 2026-12-27

- The shared rules load once in every session, and stay that way. All CLIs and
  profiles link to one file, `~/.config/agent/AGENTS.md`. Every automatic sync now
  checks the whole setup instead of waiting for a pull, and repairs what drifted. A
  new script, `scripts/rules-once.mjs`, removes links to and exact copies of the
  rules elsewhere, and reports edited copies and `@` imports. After a CLI update it
  measures how often Claude and Codex really load the rules. `agent doctor` prints
  their checksum, so machines can be compared.
- `AGENTS.MD` is a quarter shorter. Exit codes and escalation of workers moved to
  `docs/subagent.md`, browser fallbacks and `vmlab` targets to `tools.md`, and the
  design rules live only in the `frontend-design` skill.

## 2026-12-26

- New `agent-search --check` verifies that a machine can use private search: the
  token file exists, is owner-only, and the service accepts it. It does not run
  a search or print the token. `setup-agent.sh --check` now fails when it does
  not pass; before, a machine without the file was reported as healthy. A
  normal sync only warns, and an unreachable service is not a failure.
- `agent-search` waits and retries when the private service is briefly busy (a
  wait of up to five seconds, at most six times). Parallel searches used to fail
  with HTTP 429. Longer provider pauses are still reported at once.

## 2026-12-22

- New shared command `worktree-sweep` removes finished git worktrees without
  losing work. Only content on the remote counts as saved; anything else is
  kept, or bundled and restore-tested first with `--archive`.

## 2026-12-15

- `tools.md` has a Cloudflare section: use the Cloudflare CLI, `cf`, for
  account-level work (sign-in, R2, Email Routing, Hyperdrive, certificates,
  deployment lists, container pushes, live logs). Wrangler stays for work
  inside a Worker project, because `cf` refuses unmigrated projects and has no
  `wrangler auth token`.

## 2026-12-09

- `AGENTS.MD` no longer carries personal locations, data-source tools or a
  client folder's commit identity; those live in a private instruction overlay
  and still reach every managed machine. The stale `./runner`, Firecrawl and
  "2024–2025 sources" lines are gone. `tools.md` now says that `~/.zshenv`
  sources `~/.profile`, which is why reusable exports go in `~/.profile`.

## 2026-12-08

- Both repositories now update themselves. A Claude Code session start runs
  `bin/agent-sync --auto` in the background, at most once every 30 minutes per
  machine: it fetches `agent` and `manager` and fast-forwards each one that is
  on its default branch and not ahead, also when the checkout has uncommitted
  changes. It first checks every incoming path, and refuses the update when it
  would touch a local change, restore a file deleted or renamed outside git, or
  replace an untracked or ignored file. It never stashes, resets or cleans. A
  blocked update, a failed setup, a stuck lock or a fetch failing for a day
  prints one line at the next session start; a failed setup is retried until
  it succeeds. `AGENT_SYNC_AUTO=0` turns it off. Codex sessions do not trigger
  it, because Codex runs a new hook only after it is approved by hand in every
  profile.
- `docs-list` no longer lists markdown under directories named `evidence`, as
  it already did for `archive` and `research`, and names the skipped
  directories at the end. One repository's evidence tree had grown the index
  to 1.17 MB, which no agent could read; it is now 200 KB there.
- `docs-list` can drop dated records from the index by age. A repository opts
  in with `docs/.docs-list.json` (`{"hide_dated_after_days": 45}`); files named
  with a date older than that are counted in the footer instead of listed, and
  `pinned: true` in front matter keeps one listed. No file moves.
- Command sync repairs itself. `scripts/sync-slash-commands.sh` wrote generated
  copies into `~/.codex/prompts`, which the main skill sync then refused to
  replace, so one Mac's sync stayed blocked until someone noticed. That script
  is removed, and `sync-agent-skills.sh` now replaces a copy whose body matches
  its source with the link; a file with other content is still kept and reported.
- Remove three unused scripts (`scripts/nanobanana`, `scripts/trash.ts`,
  `scripts/timeout`) and the redirect-only `docs/slash-commands.md`. The macOS
  release docs no longer describe a `release/sparkle_lib.sh` helper that this
  repository never contained.

## 2026-12-03

- Add `gate-slot`, which limits how many heavy commands (full gates, whole test
  suites, Playwright runs and long builds) run at once on one machine. Many
  parallel agent gates pushed macbook-server's load above 200 on 2 December 2026
  and stalled CI for every repository. On macOS, `nice` and QoS clamps did not
  change CPU share in a saturation test, so the only reliable control is how
  many heavy jobs run at once. `AGENTS.MD` now asks agents to use it on
  macbook-server and the Mac Studio.

## 2026-10-06

- Add the `store-console` skill for the Google Play Console and App Store
  Connect steps that the official APIs cannot do: creating the app record on
  either store, Play's App content declarations, accessibility and
  foreground-service declarations, store category, country availability and
  "Send changes for review", App Store "Data Not Collected" privacy answers,
  and Apple App Group registration and assignment. It drives the signed-in
  agent Chrome with Playwright over CDP. Every command has a `--dry-run` that
  fills the form and saves nothing; all of them were dry-run against the live
  Chirp Go listings. The skill's table says which steps belong to the APIs.

## 2026-10-05

- Add the `launch-directories` skill. A Compass launch agent claims one
  launch, fills that site's form in the agent Chrome with the owner's approved
  copy and images, uploads a full-page screenshot, and stops. It presses the
  final submit only in a run that Compass started after the owner chose Submit
  now. Sign-in walls, CAPTCHAs, payment, and missing answers go back to Compass
  as questions. Each report carries the Chrome tab id, so the next run continues
  in the same form. Needs abx 0.1.13 or later for live tab ids and form uploads.
- Retire the scheduled agent-sync job (LaunchAgent `com.edihasaj.agent-sync`,
  every 30 minutes). `git pull` in `agent` or `manager` still reconciles
  through the managed hooks, and `bin/agent-sync` runs on demand. Setup now
  removes the LaunchAgent from any Mac that has it, and `agent doctor` no
  longer checks sync freshness. A regression test covers the removal.

## 2026-09-30

- Link Copilot's global instructions to `~/.copilot/copilot-instructions.md`
  (or `$COPILOT_HOME`). The sync wrote `~/.github/copilot-instructions.md`,
  which Copilot only reads inside a repository, so Copilot CLI and the VS Code
  agent host never saw `AGENTS.MD`. A regression test covers both paths.

## 2026-09-24

- Add `docs-list`, linked into `~/.local/bin` with `committer`. It runs the
  repo's own `docs:list` script with the right package manager, else the
  repo's `bin/docs-list`, else lists `docs/` with `read_when` hints, else says
  there is no `docs/`. AGENTS.md now points at it. Agents had run 2,874 guessed
  `pnpm docs:list` or `npm run docs:list` commands, and only 20 of 155 local
  repos define that script.

## 2026-09-20

- Instruction sync now supports private, machine-gated overlays from
  `../manager/instructions/*.md`. A `<!-- requires: <command> -->` first line
  keeps an overlay off every machine where that command is not on `PATH`, so a
  rule for a tool that exists on one Mac no longer blocks agents on the others.
  The public `AGENTS.MD` stays free of private tooling.

## 2026-08-18

- Fixed the MCP pin check, which stopped verifying `mcp-remote` when that pin
  moved into the shared `scripts/lib/mcp-exec.sh`; it now reads both launcher
  sources and additionally fails on any literal `exec_npm_bin` package without
  an exact version.
- Setup now pins the agent CLI settings this repo owns and checks them for
  drift: `includeCoAuthoredBy=false` in `~/.claude/settings.json`, so no machine
  lands commits co-authored by a model. Unmanaged keys are preserved
  (`scripts/sync-agent-settings.mjs`, wired into POSIX and Windows setup and
  into `agent doctor`).

## 2026-08-15

- Rebuilt the public repository from owned sources and removed imported files.
- Consolidated standalone helpers, removed the extracted browser snapshot, and
  deleted third-party CodexBar, Sparkle, and release artifacts.
- Added standalone, cross-platform `abx` installation to agent setup.
- Published the reusable Sentry CLI and workstation operations skills while
  keeping private, account-specific workflows out of the public repository.
- Installed the bundled `committer` helper under `~/.local/bin` during macOS and
  Linux setup, with drift checks and user-owned-file protection.
- Kept private skills and organization-specific configuration in the sibling
  manager repository.
- Removed the duplicate public MCP manifest; setup now manages only the private
  registrations declared by the manager repository.
- Retired the Chrome DevTools MCP profile in favor of the standalone `abx`
  browser workflow.
