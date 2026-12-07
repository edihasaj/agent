import { existsSync, lstatSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

// Antigravity (used by T3's Google Primary / Google Secondary instances) reads
// global Streamable HTTP / stdio MCP entries from ~/.gemini/config/mcp_config.json,
// not Gemini CLI's ~/.gemini/settings.json. Mirror managed `gemini` entries here
// without touching external or unmanaged servers.
export function syncAntigravityMcp(
  home,
  servers,
  check,
  hostName,
  excluded,
  desiredConfig,
  normalize,
  hasRequires = () => true,
) {
  const dir = join(home, ".gemini", "config");
  if (!existsSync(dir) || !lstatSync(dir).isDirectory()) return 0;
  const path = join(dir, "mcp_config.json");
  let data = {};
  if (existsSync(path)) {
    const raw = readFileSync(path, "utf8").trim();
    if (raw) data = JSON.parse(raw);
  }
  const entries = data.mcpServers && typeof data.mcpServers === "object" ? { ...data.mcpServers } : {};
  const drift = [];

  for (const server of servers) {
    if (server.policy === "external") continue;
    const eligible = server.clis.includes("gemini") && !server.auth;
    const wanted = eligible && server.policy === "global" && !excluded.includes(server.name) &&
      (!server.hosts || server.hosts.some((host) => host.toLowerCase() === hostName));
    if (!eligible && entries[server.name] === undefined) continue;
    if (wanted && !hasRequires(server)) continue;

    let desired;
    if (wanted) {
      const cfg = desiredConfig(server);
      desired = cfg.transport === "http"
        ? { url: cfg.url }
        : { command: cfg.command, args: cfg.args };
    }
    if (isDeepStrictEqual(normalize(entries[server.name]), normalize(desired))) continue;
    drift.push(server.name);
    if (desired === undefined) delete entries[server.name];
    else entries[server.name] = desired;
  }

  if (!drift.length) return 0;
  if (check) {
    process.stderr.write(`mismatch: antigravity/mcp_config.json: ${drift.join(", ")}\n`);
    return drift.length;
  }
  data.mcpServers = entries;
  const staged = `${path}.tmp-agent-mcp-${process.pid}`;
  writeFileSync(staged, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  renameSync(staged, path);
  process.stdout.write(`updated: antigravity/mcp_config.json: ${drift.join(", ")}\n`);
  return drift.length;
}
