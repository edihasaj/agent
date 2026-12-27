#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

node --check scripts/agent-cli.mjs
node --check scripts/agent-sync.mjs
node --check scripts/rules-once.mjs
node --check scripts/lib/agent-sync-auto.mjs
node --check scripts/lib/agent-sync-git.mjs
node --check scripts/lib/agent-sync-lock.mjs
node --check scripts/lib/agent-sync-repo.mjs
node --check scripts/lib/agent-sync-state.mjs
node --check scripts/sync-agent-maintenance.mjs
node --check scripts/sync-agent-settings.mjs
bash -n bin/agent bin/agent-sync bin/agent-search scripts/agent-mcp scripts/setup-agent.sh scripts/sync-agent-helpers.sh scripts/sync-agent-instructions.sh bin/docs-list scripts/install/abx.sh scripts/git-hooks/post-sync-check scripts/hooks/session-start-sync
node --test test/*.test.mjs
