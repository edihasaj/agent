---
summary: "Shared MCP launcher profiles for Claude, Codex, and other agent clients."
read_when:
  - Updating global Claude or Codex MCP settings.
  - Adding or debugging an MCP server profile.
---

# MCP Profiles

Use `~/Projects/manager/configs/mcps.json` as the one declarative policy source.
The synchronizer renders native runtime configuration and uses
`~/Projects/agent/bin/agent-mcp <profile>` only for stdio servers that need the
owned launcher. Keep secrets in machine-local environment files, never Git.

## Profiles

- `mission-runtime` connects Codex and Claude on Studio to Wieldr. Both Wieldr and Routed use that server name to prevent Claude workers from starting another job. The Manager manifest limits Codex to overview, memory, submission, status and cancellation. Keep `mcp__mission-runtime__mission_attention` in Claude's permission deny list across profiles. Edi makes those decisions. Clients read the operator token through the existing token-file helper.
- `chrome-devtools` -> `chrome-devtools-mcp@1.7.0 --autoConnect`
- `recall` -> local Recall app MCP runtime (installer-owned; `recall setup --mcp-transport http` points clients at the daemon's shared `http://127.0.0.1:7890/mcp`)
- `routed` -> native HTTP to the `routed-ops` Cloudflare Worker (URL in `manager/configs/mcps.json`, token-file auth via `~/.config/routed/worker-token`, zero local server overhead), host-scoped in `manager/configs/mcps.json`; CLI `routed pick --json` is primary and this shared HTTP MCP is the fallback
- `zapfeed` -> native HTTP to `https://zapfeed.io/api/mcp`, with an owner-only token file at `~/.config/zapfeed/mcp-token`; the stdio launcher remains an optional fallback
- `notion` -> native HTTP to `https://mcp.notion.com/mcp` (global but host-scoped to `macbook-server`; OAuth with dynamic client registration, no API key; log in once per CLI there, e.g. `claude mcp login notion` / `codex mcp login notion`)
- `miro` -> `mcp-remote@0.1.38` to `https://mcp.miro.com/` (OAuth 2.1 browser login; tokens cached in `~/.mcp-auth`)
- `slack` -> NOT via mcp-remote. Workspace Slack MCP apps commonly enforce a fixed redirect-URI allowlist and reject dynamic client registration, so mcp-remote's random-port `/oauth/callback` never matches (login loops). Use a client with native remote-MCP OAuth (Claude Code / VS Code / GitHub Copilot CLI): pin a fixed callback port + `/callback` path and have the Slack-app admin allowlist it. Workspace-specific client ids live in the private overlay.
- `atlassian` -> `mcp-remote@0.1.38` to `https://mcp.atlassian.com/v1/mcp/authv2` using Streamable HTTP only (Jira + Confluence; OAuth browser login; endpoint-specific DCR/token state cached in `~/.mcp-auth`, so migrating from `/v1/sse` requires one fresh login and leaves the old cache entry unused)
- `stripe` -> `mcp-remote@0.1.38` to `https://mcp.stripe.com` (Stripe hosted remote MCP with OAuth 2.1 browser login and tokens cached in `~/.mcp-auth`; no API key). Stripe's OAuth server only supports the `mcp` scope, so the profile passes `--static-oauth-client-metadata '{"scope":"mcp"}'` — without it mcp-remote's default `openid/email/profile` scopes are rejected and login fails.
- `guiport` -> `guiport serve --mcp`
- `1password` -> the macOS 1Password `1password-mcp` binary (on-demand; interactive Environments fallback)

### Signed-in Chrome

Prepare the pinned launcher with `./scripts/setup-macos.sh --chrome-devtools`
or `./scripts/setup-linux.sh --chrome-devtools`. Add `--check` to verify the
cache. The installer also leaves the launcher available under `bin/` for
on-demand use.

1. In Chrome 144 or newer, open `chrome://inspect/#remote-debugging` and enable
   **Allow remote debugging for this browser instance**. Approve Chrome's
   connection prompt when it appears. This works in the running browser.
2. Start Codex with the MCP for one session when you need the signed-in browser:

   ```bash
   codex -c "mcp_servers.chrome-devtools.command=\"$HOME/Projects/agent/bin/agent-mcp\"" \
     -c 'mcp_servers.chrome-devtools.args=["chrome-devtools"]'
   ```

3. List pages once, select the relevant tab with `bringToFront: false`, and
   reuse the same MCP connection. Open new tabs with `background: true` to keep
   the user's current tab in focus.

If `abx live` reports `Cannot reach Chrome` and `DevToolsActivePort` exists,
Chrome may be exposing only its consent-based debugging WebSocket. Use the
`--autoConnect` launcher above for that session. The dedicated `chrome-agent`
profile exposes the HTTP discovery endpoint used by `abx live`.

## Never launch a stdio server through `npx`

Node profiles install a pinned version once into `~/.cache/agent-mcp/pkgs/`
(override with `AGENT_MCP_PKG_ROOT`) and then `exec node` the entry point
directly. `npx -y <pkg>` looks equivalent but is not: it runs the server under
an `npm exec` parent that lives for the whole session, which means

- **two node processes per client session instead of one**, and
- the client's SIGTERM lands on the `npm exec` wrapper, not the server. The
  server is reparented to launchd and keeps running. An OAuth profile orphaned
  this way retries its browser login forever.

Both failure modes were real on 2026-08-17: 92 stray `mcp-remote` procs
(3.8 GB) from a globally-registered Sentry profile, 69 stray
`chrome-devtools-mcp` procs (2.7 GB), and an orphaned Miro profile reopening
the Miro login page indefinitely against a half-registered OAuth client.

Two rules follow:

1. Add node profiles with `exec_npm_bin <pkg@version> <bin> [args...]`, never
   `npx`. Pin the version — the cache key is the full spec.
2. Register OAuth-heavy or occasional profiles per-project, not globally. Every
   client starts *all* configured stdio servers at session start, whether or
   not a tool is ever called, so a global registration is a per-session process
   whether you use it or not.

## On-demand by default

There is no lazy start in the MCP stdio transport: a client boots every
configured server when the session opens and holds it for the session's whole
life. Long-lived Zed/Codex sessions therefore accumulate servers nobody called.
So the default is **not user-global**, and you turn one on for the stretch of
work that needs it:

```bash
# Claude Code — native HTTP, scoped to one repository
cd ~/Projects/<repo>
claude mcp add --transport http --scope project miro https://mcp.miro.com/
claude mcp login miro

# Codex — flip the flag in ~/.codex/config.toml
[mcp_servers.glitchtip]
enabled = true
```

Servers that stay registered globally are only the ones every session genuinely
uses: `recall` / `recall-cloud` (memory, needed at session start) and remote
HTTP entries such as `zapfeed` and `notion`, which cost no local process at all. Prefer an
`http`/`url` registration over stdio wherever the vendor offers one — it has no
process to strand.

Manifest policy is explicit:

- `global`: reconcile the user-global entry. Use only HTTP services (remote or
  shared local loopback) that do not start a per-chat local process.
  An optional `hosts` list (hostnames, case-insensitive, `.local` ignored)
  limits that to named machines; every other machine removes the entry.
  `AGENT_SETUP_HOST` overrides the detected hostname for testing.
- `on-demand`: actively remove the user-global entry; register it only in a
  project or an isolated manual session.
- `workflow`: actively remove the user-global entry; an automation such as
  Autoreview injects the exact server for that run.
- `external`: preserve an entry owned by its runtime or installer, such as
  Recall or Codex app MCPs.

HTTP auth has two managed forms. `bearer-env` names an environment variable
(inherited by the client). Prefer `token-file` for global API-key services: it names an owner-only file under the home folder
(`~/.config/routed/worker-token`); the sync renders Codex
`http_headers_helper` and Claude `headersHelper` commands that read it on every
connection, so no token enters client configuration and rotation needs no
resync. Sync reports `missing-auth` for a missing, invalid or insecure token file;
`--check` fails until it is provisioned. This works for GUI, SSH and launchd
clients without shell-profile inheritance. `codex mcp add` cannot set a helper, so the sync writes that one
`[mcp_servers.NAME]` table itself; an optional `codex` object adds
`enabled_tools` and `startup_timeout_sec` to it.

A global HTTP server on loopback (`127.0.0.1`, `localhost`) depends on a local
service or a tunnel. Sync and `--check` print `not-listening: NAME URL` with the
entry's `needs` text when nothing answers on that port. It is a warning, not a
failure: the registration is still correct.

Legacy `enabled: false` entries migrate to `on-demand`. Unlike the old behavior,
they are removed from global configuration instead of silently skipped.

`load_machine_env` sources `~/.profile` and `~/.zprofile` with `set +eu`. Those
files are written for interactive zsh and commonly pull in snippets that are
not `set -eu` clean (google-cloud-sdk's `path.zsh.inc` dies on an unbound `$1`),
which otherwise kills the launcher before the server starts.

Private/org-specific profiles (and their setup notes) live in the private overlay `~/Projects/manager/scripts/mcp/agent-mcp-private`; the launcher delegates to it automatically when the profile is defined there.

### 1Password

`1password` is on-demand and reads **1Password Environments only**; it cannot
read vault items. The 1Password app must be unlocked, and the responsible
agent host (Harness Gateway) needs macOS Full Disk Access on every Mac that
runs it. Use the `op` workflow for vault items. Start this MCP only when Edi asks for
it, because it opens an app prompt.

## Managed registrations

The public repository does not keep a second MCP manifest. Runtime-owned MCPs,
hosted connectors, and plugins remain visible through each client's MCP list.
Agent setup changes only names declared in `~/Projects/manager/configs/mcps.json`.
Unknown enabled global stdio entries fail `--check` so a newly installed process
cannot start silently in every session; they are never deleted automatically.

`chrome-devtools` remains an optional launcher profile for explicit fallback
use, but setup does not register it globally. Recall owns its own registration
through `recall setup`. OAuth-heavy and project-specific profiles remain opt-in
to avoid loading unused tools in every session.

```bash
~/Projects/agent/bin/sync-agent-mcps
~/Projects/agent/bin/sync-agent-mcps --check
~/Projects/agent/bin/sync-agent-mcps --public-only --cli codex
```

The synchronizer supports Codex, Claude, Gemini, and OpenCode. Named Codex
profiles share the native config symlink; existing named Claude profiles also
reconcile manifest-owned API-key registrations (never their OAuth sign-ins,
account metadata or history).
It owns only names present in the private manifest. Other user entries, Codex app MCPs,
hosted connectors/plugins, and repository `.mcp.json` files are preserved.
OpenCode JSONC configs are reported for manual merge instead of being rewritten
without their comments.

Manifest command arrays use `{repo}` and `{home}` placeholders and provide
`posix` and `windows` variants. `requires` lists executable prerequisites; a
missing prerequisite skips that registration without breaking instruction or
skill setup. `replaces` lists old registration names for automatic migrations.
`--exclude NAME` removes a managed registration instead of merely skipping it.
HTTP bearer authentication uses `{ "type": "bearer-env", "env": "NAME" }`;
the renderer writes the environment-variable reference appropriate to each
runtime. Never put credentials in the manifest.

Runtime npm packages use reviewed exact versions rather than floating tags.
Check upstream releases deliberately, update the launcher and platform command
together, then run the setup regression suite before rollout.

### Miro item mutations

The hosted Miro MCP does not move or delete items. Use the
`miro-board-ops` skill for those REST operations; it bundles the CLI, auth
requirements, target-resolution workflow, and destructive-action guardrails.

## Secrets

For existing environment-backed keys, migrate to the machine-local file through
the private repository's manifest-aware stdin provisioner:

```bash
/bin/zsh -lc 'printf "%s" "$ZAPFEED_API_KEY"' |
  python3 ~/Projects/manager/scripts/mcp/provision-token-file.py zapfeed
~/Projects/agent/bin/sync-agent-mcps
```

The token is never passed as a command argument or written to the manifest.
Provision each authorized host before syncing, and reconnect the client normally
so it reads the new configuration. For legacy env-backed profiles, reusable
machine-local exports can remain in `~/.profile` or `~/.zprofile`, for example:

```bash
export ZAPFEED_API_KEY="..."
```

The explicit stdio launcher sources those files at MCP startup. Native HTTP
registrations do not, which is why global bearer authentication uses token files.

Do not commit API keys, bearer tokens, 1Password item IDs, or generated MCP auth caches. If a secret is only in 1Password, pull it into the machine-local profile manually or with a targeted tmux-backed `op` flow, then restart the MCP client.

The public launcher and private GlitchTip overlay load NVM's `nvm.sh` when
`npx` is absent from a GUI or non-login shell `PATH`.

## Global Config Snippets

Claude-style JSON:

```json
{
  "mcpServers": {
    "zapfeed": {
      "command": "/Users/edi/Projects/agent/bin/agent-mcp",
      "args": ["zapfeed"]
    }
  }
}
```

Codex TOML:

```toml
[mcp_servers.zapfeed]
command = "/Users/edi/Projects/agent/bin/agent-mcp"
args = ["zapfeed"]
```

## Checks

```bash
~/Projects/agent/bin/agent-mcp --help
~/Projects/agent/bin/sync-agent-mcps --check
~/Projects/agent/bin/agent doctor
~/Projects/agent/bin/agent doctor --json
ssh -o BatchMode=yes -o RequestTTY=no -o RemoteCommand=none studio 'hostname'
obsidian vaults
```

The platform setup records its public/private, headless, and CLI-selection
policy in `~/.config/agent/setup.json`. Managed Git hooks reconcile all
runtimes immediately after a pull or rebase of `agent` or `manager`;
`bin/agent-sync` does the same on demand, fast-forwarding only clean default
branches. There is no scheduled job (retired 2026-10-05). See
`docs/agent-sync.md`.
