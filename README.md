# agent

## Set up with your AI agent

Give this to your AI agent: [agent-ready.md](https://raw.githubusercontent.com/edihasaj/agent/main/agent-ready.md)

```
Set me up on agent: https://raw.githubusercontent.com/edihasaj/agent/main/agent-ready.md
```

Portable setup for Edi's coding-agent command line tools. This repository is
public and contains only reusable instructions, installers, optional MCP
launchers, and broadly useful skills. Private operations stay in the sibling
`manager` repository.

## Quick start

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

Setup detects installed agent CLIs, links `AGENTS.MD`, registers public skills,
and reconciles private MCP entries when the manager repository is present. The
macOS and Linux entry points also install `abx` when needed and link
`bin/committer` into `~/.local/bin/committer`. Re-running setup is safe; use
`--check` to report drift without changing machine state.

For signed-in Chrome work, add `--chrome-devtools` to the macOS or Linux
setup command to prepare the optional MCP. The [Chrome setup guide](docs/mcp-profiles.md#signed-in-chrome) covers browser approval and session-scoped use.

## Layout

- `AGENTS.MD` — shared working rules
- `bin/` — stable command entry points
- `docs/` — focused setup and runtime notes
- `scripts/` — setup, synchronization, and maintenance
- `skills/` — public, owned skills
- `test/` — setup regression tests

Local Git backup bundles belong in `.state/archives/`. Git ignores this
directory so preserved development work stays out of the public repository
and does not block synchronization.

Private skills, instruction overlays, and MCP configuration may be loaded
from `../manager/skills`, `../manager/instructions`, and
`../manager/configs/mcps.json`. Use `--public-only` to exclude them. Overlays
are gated per machine by a `<!-- requires: <command> -->` first line; see
`docs/agent-sync.md`.

## Checks

```bash
./scripts/test-agent-setup.sh
./scripts/setup-macos.sh --check
./bin/agent doctor
```

See `docs/mcp-profiles.md` for MCP behavior and `docs/windows.md` for Windows
setup details.
