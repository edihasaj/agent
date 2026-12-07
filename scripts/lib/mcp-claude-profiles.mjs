import { existsSync, lstatSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

// T3 and the named Claude launchers use separate CLAUDE_CONFIG_DIRs. Mirror
// API-key/token-file HTTP registrations and non-OAuth local stdio tools, not
// OAuth registrations, account metadata or history.
export function syncClaudeProfiles(
  home,
  servers,
  check,
  hostName,
  excluded,
  render,
  normalize,
  hasRequires = () => true,
) {
  let changes = 0;
  for (const profile of [".claude", ".claude-primary", ".claude-secondary", ".claude-tertiary"]) {
    const path = join(home, profile, ".claude.json");
    if (!existsSync(path) || !lstatSync(path).isFile()) continue;
    const data = JSON.parse(readFileSync(path, "utf8"));
    const entries = data.mcpServers || {};
    const drift = [];
    for (const server of servers) {
      const loopbackHttp = server.transport === "http" && !server.auth &&
        /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/.test(server.url || "");
      const mirrorable = ["bearer-env", "token-file"].includes(server.auth?.type) ||
        loopbackHttp || (Boolean(server.command) && !server.auth);
      if (!server.clis.includes("claude") || server.policy === "external" || !mirrorable) continue;
      const wanted = server.policy === "global" && !excluded.includes(server.name) &&
        (!server.hosts || server.hosts.some((host) => host.toLowerCase() === hostName));
      if (wanted && !hasRequires(server)) continue;
      const desired = wanted ? render(server) : undefined;
      if (isDeepStrictEqual(normalize(entries[server.name]), normalize(desired))) continue;
      drift.push(server.name);
      if (desired === undefined) delete entries[server.name];
      else entries[server.name] = desired;
    }
    if (!drift.length) continue;
    changes += drift.length;
    if (check) {
      process.stderr.write(`mismatch: claude/${profile}: ${drift.join(", ")}\n`);
      continue;
    }
    data.mcpServers = entries;
    const staged = `${path}.tmp-agent-mcp-${process.pid}`;
    writeFileSync(staged, JSON.stringify(data, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(staged, path);
    process.stdout.write(`updated: claude/${profile}: ${drift.join(", ")}\n`);
  }
  return changes;
}
