# Agent-ready setup: agent

Instructions for an AI agent. Do the setup; do not just explain it back. Do not
collect, print, or commit secrets. Setup links `AGENTS.MD`, registers public
skills, and reconciles private MCP entries only when the sibling `manager`
repository is present; use `--public-only` / `-PublicOnly` to exclude private
skills and instruction overlays.

This repo configures several coding-agent CLIs (detected by command name:
`codex`, `claude`, `opencode`, `gemini` — `agy`/`antigravity` also count for
`gemini`). It does not install the CLIs themselves.

## Decide which path

| Situation | Path |
| --- | --- |
| macOS | `./scripts/setup-macos.sh` (§1) |
| Linux | `./scripts/setup-linux.sh` (§1) |
| Windows PowerShell | `.\scripts\setup-windows.ps1` (§1) |
| No sibling `../manager`, or want public config only | Add `--public-only` (macOS/Linux) or `-PublicOnly` (Windows) |
| Want to check drift without changing machine state | Add `--check` (macOS/Linux) or `-Check` (Windows) |
| Want only specific CLIs | Repeat `--cli NAME` (macOS/Linux) or pass `-Cli` (Windows); or use `--all-clis` / `-AllClis` |
| Signed-in Chrome work on macOS/Linux | Add `--chrome-devtools` (§2) |

## 1. Clone and run setup

Requires Node.js and Git; Windows also needs PowerShell 5.1+. The macOS/Linux
entry points install `abx` when needed and link `bin/committer` into
`~/.local/bin/committer`.

```bash
git clone https://github.com/edihasaj/agent.git
cd agent
```

macOS:

```bash
./scripts/setup-macos.sh
```

Linux:

```bash
./scripts/setup-linux.sh
```

Windows PowerShell:

```powershell
.\scripts\setup-windows.ps1
```

Re-running setup is safe. Do not use `sudo`; if a step fails because of
permissions, stop and report it rather than escalating.

## 2. Optional: Chrome DevTools MCP (macOS/Linux only)

```bash
./scripts/setup-macos.sh --chrome-devtools   # or ./scripts/setup-linux.sh --chrome-devtools
```

This only prepares the optional launcher. Signed-in Chrome still requires the
human to enable remote debugging in Chrome itself — see
`docs/mcp-profiles.md#signed-in-chrome`.

## 3. Verify

```bash
./scripts/test-agent-setup.sh
./scripts/setup-macos.sh --check   # or ./scripts/setup-linux.sh --check
./bin/agent doctor
```

Windows:

```powershell
.\scripts\setup-windows.ps1 -Check
```

Expected: `test-agent-setup.sh` exits 0 (Node syntax checks, `bash -n` checks,
and `node --test test/*.test.mjs`); `--check` reports no drift; and
`./bin/agent doctor` reports `ok`. If `doctor` fails, report its output —
do not edit MCP config by hand.

## Read next

- [MCP profiles](https://github.com/edihasaj/agent/blob/main/docs/mcp-profiles.md)
- [Windows setup](https://github.com/edihasaj/agent/blob/main/docs/windows.md)
- [Agent sync](https://github.com/edihasaj/agent/blob/main/docs/agent-sync.md)
