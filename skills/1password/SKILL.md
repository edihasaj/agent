---
name: 1password
description: Use 1Password with agents. Read, inject or run targeted secrets with service-account op, without opening an app prompt. Use when a task needs a login, token or key, when an item is missing or in the Personal vault, or when installing the CLI, choosing an authentication mode, or maintaining a persistent tmux session.
metadata: {"emoji":"🔐","requires":{"bins":["op"]},"install":[{"id":"brew","kind":"brew","formula":"1password-cli","bins":["op"],"label":"Install 1Password CLI (brew)"}]}
---

# 1Password

## Never open an app prompt

Edi's Macs run headless: `~/.profile` exports `OP_BIOMETRIC_UNLOCK_ENABLED=false`, so `op`
uses the service account and never opens a prompt on screen. Do not undo that to reach an
item. Check the token first: without one, `op` either errors or, on a Mac with no account
configured, waits on a question in the terminal.

1. Read the item with service-account `op`. It covers `applifyer` and the other shared vaults.
2. If the item is not there, it is probably in `Personal`, which a service account can never
   read. Name the item and ask Edi to move it to `applifyer` in the 1Password app, or collect
   the value with a private card (T3 `request_secret`). Do not retry through the app.
3. Use the desktop app or the Environments MCP only when Edi asks for it in the current task.

Save new device, app and developer logins in `applifyer`. Main email, banking, Apple and Google
accounts, recovery codes and items with two-factor codes stay in `Personal`.

Do not run `op item move` on an item with a one-time password or passkey: `op` does not expose
passkeys, and a user reported lost one-time passwords. Ask Edi to move those in the app. After
any other move, compare the new item's fields with the original.

## Environments MCP (interactive, only when Edi asks)

Secret values never enter agent context. Needs the desktop app running and unlocked; for
unattended jobs or plain vault items, use the CLI workflow below.

1. One-time app setup: Settings → Developer → Integrate with MCP clients (1Password 8.12+;
   no Labs toggle needed).
2. Server: `1password-mcp` (stdio; macOS path
   `/Applications/1Password.app/Contents/MacOS/1password-mcp`, sometimes also linked in
   `/usr/local/bin`). Register it as an MCP server in the agent runtime.
3. Flow: `authenticate` → `list_environments` / `list_variables` (names only) →
   `create_local_env_file` mounts a `.env` as a 0600 named pipe served on read (nothing on disk).
4. Consume by reading the mount inside a command (`set -a; . <mount>; set +a; tool`, or pipe one
   value to stdin). Never print values.
5. `append_variables` requires `concealed` (true for secrets). Secret values are entered by the
   owner in the app or piped by a command, never passed through the agent. Environments are
   deleted in the app (no MCP tool).

## CLI (unattended or vault items)

Follow the official CLI get-started steps. Don't guess install commands.

## References

- `references/get-started.md` (install + app integration + sign-in flow)
- `references/cli-examples.md` (real `op` examples)

## Workflow

1. Check OS + shell.
2. Verify CLI present without invoking it: `command -v op`.
3. Select one authentication mode without printing credentials:
   - If `OP_SERVICE_ACCOUNT_TOKEN` is already set and scoped to the required vault, use
     service-account mode. It works independently of the desktop app lock.
   - If the token is missing, stop and say so. Use desktop-app mode only when Edi asked for it;
     then confirm integration is enabled and the app unlocked.
4. REQUIRED: create a dedicated tmux session for every `op` command. Never call `op`
   directly, including diagnostics.
5. In service-account mode, preserve `OP_SERVICE_ACCOUNT_TOKEN`, do not run `op signin`,
   and verify access inside tmux with redacted output before reading an exact item.
6. In desktop-app mode, unset `OP_SERVICE_ACCOUNT_TOKEN`, `OP_CONNECT_HOST`, and
   `OP_CONNECT_TOKEN` inside tmux before the first `op` command. Sign in and verify the
   same explicit account inside that pane.
7. If multiple desktop accounts exist, use the same explicit `--account` or `OP_ACCOUNT`
   for every read.
8. Prefer an exact item UUID for targeted reads. Do not assume a vault is named `Personal`;
   vault display names vary by account.

## REQUIRED tmux session (T-Max)

The shell tool uses a fresh TTY per command. Always run `op` inside one dedicated tmux
session. Keep custom sockets directly under `/tmp`; macOS Unix-domain sockets have a
short path limit.

### Lock-independent service-account session

Use this only when a scoped token is already configured. Never place the token in a command
argument, tmux command buffer, log, or generated file. A new tmux server inherits it from the
calling shell environment. Reuse the named session when the user explicitly requests
persistent access.

```bash
test -n "${OP_SERVICE_ACCOUNT_TOKEN:-}" || {
  echo "Scoped 1Password service-account token is not configured" >&2
  exit 1
}

umask 077
SOCKET="/tmp/codex-op-service-${UID}.sock"
SESSION="op-service"

if ! tmux -S "$SOCKET" has-session -t "$SESSION" 2>/dev/null; then
  tmux -S "$SOCKET" new -d -s "$SESSION" -n shell
fi

# Never fall back to desktop-app auth here: without the token, `op` would wait
# for an unlock prompt on the host's screen, which looks like a hang on a
# headless machine. Fail fast instead.
tmux -S "$SOCKET" send-keys -t "$SESSION" -- \
  'export OP_BIOMETRIC_UNLOCK_ENABLED=false; [ -n "${OP_SERVICE_ACCOUNT_TOKEN:-}" ] || echo "token missing in pane"' Enter
tmux -S "$SOCKET" send-keys -t "$SESSION" -- \
  'op whoami >/dev/null && echo "1Password service account ready"' Enter
```

`~/.profile` is read by bash only. A zsh pane gets the token only by inheriting it from
the tmux server, so start the server from a shell that already has it.

Verify only the required item before use:

```bash
VAULT='<exact-vault>'
ITEM_ID='<exact-item-uuid>'
tmux -S "$SOCKET" send-keys -t "$SESSION" -- \
  "op item get '$ITEM_ID' --vault '$VAULT' --format json >/dev/null && echo 'Target item ready'" Enter
```

### Desktop-app session (only when Edi asks)

This opens a prompt on the Mac's screen that only Edi can approve.

Use a fresh socket and session so inherited service credentials cannot select the wrong auth
mode:

```bash
SOCKET="/tmp/codex-op-${UID}-$$.sock"
SESSION="op-auth-$(date +%Y%m%d-%H%M%S)"
ACCOUNT="my.1password.com"

env -u OP_SERVICE_ACCOUNT_TOKEN -u OP_CONNECT_HOST -u OP_CONNECT_TOKEN \
  -u OP_BIOMETRIC_UNLOCK_ENABLED \
  tmux -S "$SOCKET" new -d -s "$SESSION" -n shell
tmux -S "$SOCKET" send-keys -t "$SESSION" -- \
  "unset OP_SERVICE_ACCOUNT_TOKEN OP_CONNECT_HOST OP_CONNECT_TOKEN OP_BIOMETRIC_UNLOCK_ENABLED; export OP_ACCOUNT='$ACCOUNT'" Enter
tmux -S "$SOCKET" send-keys -t "$SESSION" -- "op signin --account '$ACCOUNT'" Enter
tmux -S "$SOCKET" send-keys -t "$SESSION" -- "op whoami --account '$ACCOUNT'" Enter
tmux -S "$SOCKET" capture-pane -p -J -t "$SESSION" -S -200
tmux -S "$SOCKET" kill-session -t "$SESSION"
```

## Guardrails

- Never paste secrets into logs, chat, or code.
- Prefer `op run` / `op inject` over writing secrets to disk.
- Treat "always available" as scoped service-account access, not an unlocked desktop app.
  Desktop lock state does not affect it, but token revocation or permission changes do.
- Do not persist a new service-account token unless the user explicitly authorizes always-on
  machine access. Keep any approved machine-local secret source mode `0600`.
- A persistent tmux server does not survive a reboot. Recreate the session from the approved
  machine-local environment after startup.
- Never mix desktop-app and service-account authentication in one tmux session. For a
  service-account workflow, keep `OP_SERVICE_ACCOUNT_TOKEN` and do not run `op signin`.
- A successful `op signin` does not override an inherited `OP_SERVICE_ACCOUNT_TOKEN`.
- If sign-in without app integration is needed, use `op account add`.
- "You are not currently signed in" means the service-account token is missing from the pane.
  Fix the token; do not run `op signin` unless Edi asked for a desktop-app session.
- Do not run `op` outside tmux; stop and ask if tmux is unavailable.
- `op` taking minutes is not a reason for a 60-90 s watchdog: every killed call leaves an
  `op daemon` behind and spends another service-account request. A service-account call
  that stays slow with the network healthy is usually rate limiting; check it once with
  `op service-account ratelimit` inside the same tmux session.

## Troubleshooting

- `op` reporting `no account found`, or `1password-mcp` reporting `Failed to
  start logger`, means the responsible app (Harness Gateway) lacks Full Disk
  Access. Grant it Full Disk Access; never bypass this through launchd or by
  re-signing.
