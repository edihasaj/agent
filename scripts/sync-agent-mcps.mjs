#!/usr/bin/env node

import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tokenFileIssue } from "./lib/mcp-auth.mjs";
import { syncAntigravityMcp } from "./lib/mcp-antigravity.mjs";
import { syncClaudeProfiles } from "./lib/mcp-claude-profiles.mjs";

const supportedClis = ["codex", "claude", "opencode", "gemini"];
const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = resolve(dirname(scriptPath), "..");
const userHome = resolve(process.env.AGENT_SETUP_HOME || homedir());
const hostName = (process.env.AGENT_SETUP_HOST || hostname()).toLowerCase().replace(/\.local$/, "");
const platform = process.env.AGENT_SETUP_PLATFORM || (process.platform === "win32" ? "windows" : "posix");

function usage(stream = process.stdout) {
  stream.write(`usage: sync-agent-mcps [--check] [--public-only] [--exclude NAME] [--cli NAME]...\n\n`);
  stream.write(`Register managed private MCPs in installed agent CLIs.\n`);
  stream.write(`Existing unmanaged MCPs are preserved. Re-running is safe.\n\n`);
  stream.write(`Options:\n`);
  stream.write(`  --check          report drift without changing configuration\n`);
  stream.write(`  --public-only    ignore ../manager/configs/mcps.json\n`);
  stream.write(`  --exclude NAME   remove and skip one managed MCP; repeat as needed\n`);
  stream.write(`  --cli NAME       select a CLI; repeat for multiple CLIs\n`);
  stream.write(`  -h, --help       show this help\n\n`);
  stream.write(`Supported CLIs: ${supportedClis.join(", ")}\n`);
}

function parseArgs(argv) {
  const options = { check: false, publicOnly: false, clis: [], excluded: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--check") options.check = true;
    else if (argument === "--public-only") options.publicOnly = true;
    else if (argument === "--exclude") {
      const name = argv[index + 1];
      if (!name) throw new Error("--exclude requires a value");
      if (!options.excluded.includes(name)) options.excluded.push(name);
      index += 1;
    }
    else if (argument === "--cli") {
      const cli = argv[index + 1];
      if (!cli) throw new Error("--cli requires a value");
      if (!supportedClis.includes(cli)) throw new Error(`unsupported CLI: ${cli}`);
      if (!options.clis.includes(cli)) options.clis.push(cli);
      index += 1;
    } else if (argument === "-h" || argument === "--help") {
      usage();
      process.exit(0);
    } else throw new Error(`unknown argument: ${argument}`);
  }
  return options;
}

function executableExists(command) {
  if (command.includes("/") || command.includes("\\")) return existsSync(command);
  if (platform === "windows" && /\.[a-z0-9]+$/i.test(command)) {
    return (process.env.PATH || "").split(delimiter).some((directory) => existsSync(join(directory, command)));
  }
  const extensions = platform === "windows"
    ? (process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";")
    : [""];
  return (process.env.PATH || "").split(delimiter).some((directory) =>
    extensions.some((extension) => existsSync(join(directory, command + extension.toLowerCase())) ||
      existsSync(join(directory, command + extension.toUpperCase()))),
  );
}

function loadManifest(path, required) {
  if (!existsSync(path)) {
    if (required) throw new Error(`MCP manifest not found: ${path}`);
    return [];
  }
  const parsed = JSON.parse(readFileSync(path, "utf8"));
  if (![1, 2].includes(parsed.version) || !Array.isArray(parsed.servers)) {
    throw new Error(`invalid MCP manifest: ${path}`);
  }
  const names = new Set();
  for (const server of parsed.servers) {
    if (!server || typeof server.name !== "string" || !server.name) {
      throw new Error(`MCP manifest entry missing name: ${path}`);
    }
    if (names.has(server.name)) throw new Error(`duplicate MCP name in ${path}: ${server.name}`);
    if (server.replaces && (!Array.isArray(server.replaces) ||
      server.replaces.some((name) => typeof name !== "string" || !name || name === server.name))) {
      throw new Error(`invalid replaces list for ${server.name}: ${path}`);
    }
    server.policy ||= server.enabled === false ? "on-demand" : "global";
    if (!["global", "on-demand", "workflow", "external"].includes(server.policy)) {
      throw new Error(`invalid policy for ${server.name}: ${server.policy}`);
    }
    if (server.hosts && (!Array.isArray(server.hosts) ||
      server.hosts.some((host) => typeof host !== "string" || !host))) {
      throw new Error(`invalid hosts list for ${server.name}: ${path}`);
    }
    if (!Array.isArray(server.clis) || server.clis.some((cli) => !supportedClis.includes(cli))) {
      throw new Error(`invalid clis list for ${server.name}: ${path}`);
    }
    if (server.auth?.type === "bearer-env" && !/^[A-Z][A-Z0-9_]*$/.test(server.auth.env || "")) {
      throw new Error(`invalid bearer env for ${server.name}: ${path}`);
    }
    if (server.auth?.type === "token-file" && !tokenFilePath.test(server.auth.path || "")) {
      throw new Error(`invalid token file for ${server.name}: ${path} (use ~/relative/path)`);
    }
    names.add(server.name);
  }
  return parsed.servers;
}

/** A bearer token read from an owner-only file under the home folder, each time the client connects. */
const tokenFilePath = /^~\/[A-Za-z0-9._/-]+$/;
function tokenHelper(path) {
  return `printf '{"Authorization":"Bearer %s"}' "$(cat "$HOME/${path.slice(2)}")"`;
}
function helperAuth(helper) {
  if (typeof helper !== "string" || !helper) return null;
  const match = /^printf '\{"Authorization":"Bearer %s"\}' "\$\(cat "\$HOME\/([A-Za-z0-9._/-]+)"\)"$/.exec(helper);
  return match ? { type: "token-file", path: `~/${match[1]}` } : { type: "helper" };
}

function expand(value) {
  return value.replaceAll("{repo}", repoRoot).replaceAll("{home}", userHome);
}

function desiredConfig(server) {
  const auth = server.auth?.type === "bearer-env"
    ? { type: "bearer-env", env: server.auth.env }
    : server.auth?.type === "token-file" ? { type: "token-file", path: server.auth.path } : null;
  if (server.transport === "http") {
    if (typeof server.url !== "string") throw new Error(`${server.name}: HTTP server missing url`);
    return { transport: "http", url: expand(server.url), ...(auth ? { auth } : {}) };
  }
  const commandSpec = server.command?.[platform];
  if (!Array.isArray(commandSpec) || commandSpec.length === 0) {
    throw new Error(`${server.name}: missing ${platform} command`);
  }
  const [command, ...args] = commandSpec.map(expand);
  return { transport: "stdio", command, args };
}

function readJson(path) {
  if (!existsSync(path)) return {};
  return JSON.parse(readFileSync(path, "utf8"));
}

function run(command, args, allowFailure = false) {
  const env = { ...process.env };
  if (command === "claude") delete env.CLAUDE_CONFIG_DIR; // Reconcile the native user scope, then its named profiles.
  const result = spawnSync(command, args, { encoding: "utf8", env });
  if (result.error) {
    if (allowFailure) return result;
    throw new Error(`${command}: ${result.error.message}`);
  }
  if (result.status !== 0 && !allowFailure) {
    const detail = (result.stderr || result.stdout || "command failed").trim().split("\n").at(-1);
    throw new Error(`${command} ${args.join(" ")}: ${detail}`);
  }
  return result;
}

function normalize(server) {
  if (!server || typeof server !== "object") return null;
  if (server.transport && typeof server.transport === "object") {
    const transport = server.transport;
    if (transport.type === "stdio") {
      return { transport: "stdio", command: transport.command, args: transport.args || [] };
    }
    const bearer = transport.bearer_token_env_var;
    const helper = helperAuth(transport.http_headers_helper);
    return {
      transport: "http",
      url: transport.url,
      ...(bearer ? { auth: { type: "bearer-env", env: bearer } } : helper ? { auth: helper } : {}),
    };
  }
  const type = server.type || server.transport;
  if (type === "local" || type === "stdio" || server.command) {
    if (Array.isArray(server.command)) {
      return { transport: "stdio", command: server.command[0], args: server.command.slice(1) };
    }
    return { transport: "stdio", command: server.command, args: server.args || [] };
  }
  if (type === "remote" || type === "http" || type === "sse" || server.url) {
    const authorization = server.headers?.Authorization || server.headers?.authorization;
    const match = typeof authorization === "string"
      ? /^Bearer \$\{([A-Z][A-Z0-9_]*)\}$/.exec(authorization)
      : null;
    const bearer = server.bearer_token_env_var;
    const helper = helperAuth(server.headersHelper || server.http_headers_helper);
    return {
      transport: "http",
      url: server.url,
      ...(match ? { auth: { type: "bearer-env", env: match[1] } }
        : bearer ? { auth: { type: "bearer-env", env: bearer } }
          : helper ? { auth: helper }
            : authorization ? { auth: { type: "static" } } : {}),
    };
  }
  return null;
}

function sameConfig(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function currentCliConfig(cli, name) {
  if (cli === "codex") {
    const result = run("codex", ["mcp", "get", name, "--json"], true);
    if (result.status !== 0) return null;
    const config = normalize(JSON.parse(result.stdout));
    // `codex mcp get --json` redacts a headers helper; read it from the table this script writes.
    if (config?.auth?.type === "helper") config.auth = helperAuth(codexHelperFromToml(name)) || config.auth;
    return config;
  }
  if (cli === "claude") {
    return normalize(readJson(join(userHome, ".claude.json")).mcpServers?.[name]);
  }
  if (cli === "gemini") {
    return normalize(readJson(join(userHome, ".gemini", "settings.json")).mcpServers?.[name]);
  }
  if (cli === "opencode") {
    const jsonPath = join(userHome, ".config", "opencode", "opencode.json");
    const jsoncPath = join(userHome, ".config", "opencode", "opencode.jsonc");
    if (existsSync(jsoncPath)) {
      throw new Error(`OpenCode JSONC requires manual merge: ${jsoncPath}`);
    }
    return normalize(readJson(jsonPath).mcp?.[name]);
  }
  throw new Error(`unsupported CLI: ${cli}`);
}

function currentCliEntries(cli) {
  if (cli === "codex") {
    const result = run("codex", ["mcp", "list", "--json"], true);
    if (result.status !== 0) return [];
    return JSON.parse(result.stdout).map((entry) => ({
      name: entry.name,
      enabled: entry.enabled !== false,
      config: normalize(entry),
    }));
  }
  if (cli === "claude") {
    return Object.entries(readJson(join(userHome, ".claude.json")).mcpServers || {})
      .map(([name, entry]) => ({ name, enabled: entry.enabled !== false, config: normalize(entry) }));
  }
  if (cli === "gemini") {
    return Object.entries(readJson(join(userHome, ".gemini", "settings.json")).mcpServers || {})
      .map(([name, entry]) => ({ name, enabled: entry.enabled !== false, config: normalize(entry) }));
  }
  if (cli === "opencode") {
    const jsoncPath = join(userHome, ".config", "opencode", "opencode.jsonc");
    if (existsSync(jsoncPath)) return [];
    return Object.entries(readJson(join(userHome, ".config", "opencode", "opencode.json")).mcp || {})
      .map(([name, entry]) => ({ name, enabled: entry.enabled !== false, config: normalize(entry) }));
  }
  return [];
}

function removeCliConfig(cli, name) {
  if (cli === "codex") run("codex", ["mcp", "remove", name]);
  else if (cli === "claude") run("claude", ["mcp", "remove", "-s", "user", name]);
  else if (cli === "gemini") run("gemini", ["mcp", "remove", "-s", "user", name]);
}

function cliAddArgs(cli, name, desired) {
  let args;
  if (desired.transport === "stdio") {
    if (cli === "codex") args = ["mcp", "add", name, "--", desired.command, ...desired.args];
    else if (cli === "claude") args = ["mcp", "add", "-s", "user", name, "--", desired.command, ...desired.args];
    else if (cli === "gemini") args = ["mcp", "add", "-s", "user", name, desired.command, ...desired.args];
  } else {
    if (cli === "codex") {
      args = ["mcp", "add", name, "--url", desired.url];
      if (desired.auth?.type === "bearer-env") args.push("--bearer-token-env-var", desired.auth.env);
    }
    else if (cli === "claude" && desired.auth?.type === "token-file") {
      args = ["mcp", "add-json", "-s", "user", name, JSON.stringify({ type: "http", url: desired.url, headersHelper: tokenHelper(desired.auth.path) })];
    }
    else if (cli === "claude") {
      args = ["mcp", "add", "-s", "user", "--transport", "http", name, desired.url];
      if (desired.auth?.type === "bearer-env") {
        args.push("--header", `Authorization: Bearer \${${desired.auth.env}}`);
      }
    }
    else if (cli === "gemini") args = ["mcp", "add", "-s", "user", "-t", "http", name, desired.url];
    if (desired.auth && !["codex", "claude"].includes(cli)) {
      throw new Error(`${cli} does not support managed ${desired.auth.type} auth for ${name}`);
    }
  }
  return args;
}

function claudeProfileEntry(server) {
  const desired = desiredConfig(server);
  if (desired.transport === "stdio") return { type: "stdio", command: desired.command, args: desired.args };
  if (desired.auth?.type === "token-file") return { type: "http", url: desired.url, headersHelper: tokenHelper(desired.auth.path) };
  if (desired.auth?.type === "bearer-env") return { type: "http", url: desired.url, headers: { Authorization: `Bearer \${${desired.auth.env}}` } };
  return { type: "http", url: desired.url };
}

function addCliConfig(cli, name, desired, server = {}) {
  // `codex mcp add` cannot set a headers helper, so that one table is written directly.
  if (cli === "codex" && desired.auth?.type === "token-file") return writeCodexHelperConfig(name, desired, server);
  run(cli, cliAddArgs(cli, name, desired));
}

const tomlString = (value) => JSON.stringify(value);
function codexConfigPath() {
  const path = join(resolve(process.env.CODEX_HOME || join(userHome, ".codex")), "config.toml");
  return existsSync(path) ? realpathSync(path) : path; // Named Codex profiles share the native file.
}
/** One single-line TOML string in any of its four forms, or null. */
function tomlStringValue(raw) {
  const unescape = (body) => { try { return JSON.parse(`"${body.replace(/\n/g, "\\n")}"`); } catch { return null; } };
  if (raw.length >= 6 && raw.startsWith('"""') && raw.endsWith('"""')) return unescape(raw.slice(3, -3).replace(/(?<!\\)"/g, '\\"'));
  if (raw.length >= 6 && raw.startsWith("'''") && raw.endsWith("'''")) return raw.slice(3, -3);
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) return unescape(raw.slice(1, -1));
  if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1);
  return null;
}
/** The `http_headers_helper` string in `[mcp_servers.NAME]`, or null. */
function codexHelperFromToml(name) {
  const path = codexConfigPath();
  if (!existsSync(path)) return null;
  let inTable = false;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (/^\[/.test(line)) inTable = line.trim() === `[mcp_servers.${name}]` || line.trim() === `[mcp_servers."${name}"]`;
    const match = inTable && /^http_headers_helper\s*=\s*(.+?)\s*$/.exec(line);
    if (match) return tomlStringValue(match[1]);
  }
  return null;
}
/** Replaces `[mcp_servers.NAME]` (and its sub-tables) in Codex's config.toml with a streamable HTTP entry using a headers helper. */
function writeCodexHelperConfig(name, desired, server) {
  if (!/^[A-Za-z0-9_-]+$/.test(name)) throw new Error(`codex: unsupported MCP name ${name}`);
  const path = codexConfigPath();
  const text = existsSync(path) ? readFileSync(path, "utf8") : "";
  const header = new RegExp(`^\\[mcp_servers\\.(?:"${name}"|${name})(?:\\.[^\\]]+)?\\]\\s*$`);
  const kept = []; let skipping = false;
  for (const line of text.split("\n")) {
    if (/^\[/.test(line)) skipping = header.test(line);
    if (!skipping) kept.push(line);
  }
  const extras = server.codex || {};
  const block = [`[mcp_servers.${name}]`, `url = ${tomlString(desired.url)}`, `http_headers_helper = ${tomlString(tokenHelper(desired.auth.path))}`,
    ...(Array.isArray(extras.enabled_tools) ? [`enabled_tools = [${extras.enabled_tools.map(tomlString).join(", ")}]`] : []),
    ...(Number.isInteger(extras.startup_timeout_sec) ? [`startup_timeout_sec = ${extras.startup_timeout_sec}`] : [])];
  const next = `${kept.join("\n").replace(/\n+$/, "")}\n\n${block.join("\n")}\n`;
  const temporary = `${path}.tmp-agent-mcp`;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(temporary, next, { mode: 0o600 });
  renameSync(temporary, path);
}

/** A global HTTP server on this Mac's loopback needs a local service or a tunnel; say so when nothing answers. */
function loopbackListening(url) {
  let parsed;
  try { parsed = new URL(url); } catch { return true; }
  if (!["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)) return true;
  const port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
  const result = spawnSync("/usr/bin/nc", ["-z", "-G", "2", parsed.hostname.replace(/^\[|\]$/g, ""), port], { encoding: "utf8" });
  return result.error ? true : result.status === 0;
}

function writeOpenCodeConfig(name, desired) {
  const path = join(userHome, ".config", "opencode", "opencode.json");
  const data = readJson(path);
  data.$schema ||= "https://opencode.ai/config.json";
  data.mcp ||= {};
  data.mcp[name] = desired.transport === "stdio"
    ? { type: "local", command: [desired.command, ...desired.args], enabled: true }
    : { type: "remote", url: desired.url, enabled: true };
  const temporary = `${path}.tmp-agent-mcp`;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(temporary, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
}

function removeOpenCodeConfig(name) {
  const path = join(userHome, ".config", "opencode", "opencode.json");
  const data = readJson(path);
  if (!data.mcp?.[name]) return;
  delete data.mcp[name];
  const temporary = `${path}.tmp-agent-mcp`;
  writeFileSync(temporary, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`error: ${error.message}\n`);
    usage(process.stderr);
    process.exit(2);
  }

  const privatePath = process.env.PRIVATE_MCPS_CONFIG || resolve(repoRoot, "..", "manager", "configs", "mcps.json");
  const servers = options.publicOnly ? [] : loadManifest(privatePath, false);
  const managedNames = new Set(servers.map((server) => server.name));
  for (const name of options.excluded) {
    if (!managedNames.has(name)) throw new Error(`cannot exclude unmanaged MCP: ${name}`);
  }
  const cliDetected = (cli) =>
    cli === "gemini"
      ? executableExists("gemini") || executableExists("agy") || executableExists("antigravity")
      : executableExists(cli);
  const selectedClis = options.clis.length > 0
    ? options.clis
    : supportedClis.filter(cliDetected);
  let failures = 0;
  let matched = 0;
  let changed = 0;
  let skipped = 0;
  let warnings = 0;
  const warnedLoopback = new Set();
  const checkedAuth = new Set();

  for (const cli of selectedClis) {
    if (!executableExists(cli)) {
      if (!options.publicOnly && cli === "gemini" && cliDetected("gemini")) {
        const hasRequires = (server) => (server.requires || []).every((command) => executableExists(expand(command)));
        const drift = syncAntigravityMcp(userHome, servers, options.check, hostName, options.excluded, desiredConfig, normalize, hasRequires);
        if (options.check) failures += drift;
        else changed += drift;
      }
      process.stdout.write(`skip: ${cli} executable missing\n`);
      skipped += 1;
      continue;
    }
    for (const server of servers) {
      if (!server.clis.includes(cli) || server.policy === "external") continue;
      const hostAllowed = !server.hosts || server.hosts.some((host) => host.toLowerCase() === hostName);
      const shouldRemove = options.excluded.includes(server.name) || server.policy !== "global" || !hostAllowed;
      if (shouldRemove) {
        try {
          const current = currentCliConfig(cli, server.name);
          if (!current) {
            matched += 1;
            continue;
          }
          if (options.check) {
            process.stderr.write(`unexpected: ${cli}/${server.name} policy=${server.policy}\n`);
            failures += 1;
            continue;
          }
          if (cli === "opencode") removeOpenCodeConfig(server.name);
          else removeCliConfig(cli, server.name);
          process.stdout.write(`removed ${server.policy}: ${cli}/${server.name}\n`);
          changed += 1;
        } catch (error) {
          process.stderr.write(`error: ${cli}/${server.name}: ${error.message}\n`);
          failures += 1;
        }
        continue;
      }
      const missing = (server.requires || []).filter((command) => !executableExists(expand(command)));
      if (missing.length > 0) {
        process.stdout.write(`skip: ${cli}/${server.name} missing ${missing.join(",")}\n`);
        skipped += 1;
        continue;
      }
      try {
        const desired = desiredConfig(server);
        if (desired.auth?.type === "token-file" && !checkedAuth.has(server.name)) {
          checkedAuth.add(server.name);
          const issue = tokenFileIssue(desired.auth.path, userHome);
          if (issue) {
            process.stderr.write(`missing-auth: ${server.name} ${desired.auth.path}: ${issue}\n`);
            if (options.check) failures += 1;
            else warnings += 1;
          }
        }
        const legacyNames = server.replaces || [];
        for (const legacyName of legacyNames) {
          const legacy = currentCliConfig(cli, legacyName);
          if (!legacy) continue;
          if (options.check) {
            process.stderr.write(`legacy: ${cli}/${legacyName} -> ${server.name}\n`);
            failures += 1;
            continue;
          }
          if (cli === "opencode") removeOpenCodeConfig(legacyName);
          else removeCliConfig(cli, legacyName);
          process.stdout.write(`removed legacy: ${cli}/${legacyName}\n`);
          changed += 1;
        }
        if (desired.transport === "http" && !warnedLoopback.has(server.name) && !loopbackListening(desired.url)) {
          warnedLoopback.add(server.name);
          process.stderr.write(`not-listening: ${server.name} ${desired.url}${server.needs ? ` (needs ${server.needs})` : ""}\n`);
          warnings += 1;
        }
        const current = currentCliConfig(cli, server.name);
        if (sameConfig(current, desired)) {
          matched += 1;
          continue;
        }
        if (options.check) {
          process.stderr.write(`mismatch: ${cli}/${server.name}\n`);
          failures += 1;
          continue;
        }
        if (cli === "opencode") writeOpenCodeConfig(server.name, desired);
        else {
          if (current && !(cli === "codex" && desired.auth?.type === "token-file")) removeCliConfig(cli, server.name);
          addCliConfig(cli, server.name, desired, server);
        }
        process.stdout.write(`${current ? "updated" : "added"}: ${cli}/${server.name}\n`);
        changed += 1;
      } catch (error) {
        process.stderr.write(`error: ${cli}/${server.name}: ${error.message}\n`);
        failures += 1;
      }
    }
    if (!options.publicOnly && cli === "claude") {
      const hasRequires = (server) => (server.requires || []).every((command) => executableExists(expand(command)));
      const drift = syncClaudeProfiles(userHome, servers, options.check, hostName, options.excluded, claudeProfileEntry, normalize, hasRequires);
      if (options.check) failures += drift;
      else changed += drift;
    }
    if (!options.publicOnly && cli === "gemini") {
      const hasRequires = (server) => (server.requires || []).every((command) => executableExists(expand(command)));
      const drift = syncAntigravityMcp(userHome, servers, options.check, hostName, options.excluded, desiredConfig, normalize, hasRequires);
      if (options.check) failures += drift;
      else changed += drift;
    }
    if (!options.publicOnly) {
      const known = new Set(servers.filter((server) => server.clis.includes(cli)).map((server) => server.name));
      for (const entry of currentCliEntries(cli).filter((item) => !known.has(item.name))) {
        if (entry.enabled && entry.config?.transport === "stdio") {
          process.stderr.write(`unmanaged-global-stdio: ${cli}/${entry.name}\n`);
          if (options.check) failures += 1;
          else warnings += 1;
        } else {
          process.stdout.write(`unmanaged preserved: ${cli}/${entry.name}\n`);
          warnings += 1;
        }
      }
    }
  }

  const mode = options.check ? "check" : "sync";
  process.stdout.write(`MCP ${mode} complete: matched=${matched} changed=${changed} skipped=${skipped} warnings=${warnings} clis=${selectedClis.join(",") || "none"}\n`);
  if (failures > 0) {
    process.stderr.write(`MCP ${mode} failed: ${failures} issue(s)\n`);
    process.exit(1);
  }
}

export { addCliConfig, tomlStringValue, cliAddArgs, currentCliEntries, desiredConfig, helperAuth, loadManifest, normalize, sameConfig, tokenHelper };

if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`error: ${error.message}\n`);
    process.exit(1);
  }
}
