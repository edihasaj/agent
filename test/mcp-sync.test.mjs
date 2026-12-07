import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { cliAddArgs, desiredConfig, loadManifest, normalize, sameConfig } from "../scripts/sync-agent-mcps.mjs";

const script = resolve("scripts/sync-agent-mcps.mjs");

test("manifest v2 normalizes policy and bearer environment auth", (context) => {
  const root = mkdtempSync(join(tmpdir(), "agent-mcp-manifest-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "mcps.json");
  writeFileSync(path, JSON.stringify({
    version: 2,
    servers: [
      {
        name: "zapfeed",
        policy: "global",
        clis: ["codex", "claude"],
        transport: "http",
        url: "https://zapfeed.io/api/mcp",
        auth: { type: "bearer-env", env: "ZAPFEED_API_KEY" },
      },
      { name: "miro", policy: "on-demand", clis: ["claude"], transport: "http", url: "https://mcp.miro.com/" },
    ],
  }));

  const servers = loadManifest(path, true);
  assert.equal(servers[0].policy, "global");
  assert.deepEqual(desiredConfig(servers[0]), {
    transport: "http",
    url: "https://zapfeed.io/api/mcp",
    auth: { type: "bearer-env", env: "ZAPFEED_API_KEY" },
  });
  assert.equal(servers[1].policy, "on-demand");
});

test("normalization distinguishes environment auth from embedded secrets", () => {
  const desired = {
    transport: "http",
    url: "https://zapfeed.io/api/mcp",
    auth: { type: "bearer-env", env: "ZAPFEED_API_KEY" },
  };
  assert.equal(sameConfig(normalize({
    type: "http",
    url: "https://zapfeed.io/api/mcp",
    headers: { Authorization: "Bearer ${ZAPFEED_API_KEY}" },
  }), desired), true);
  assert.equal(sameConfig(normalize({
    type: "http",
    url: "https://zapfeed.io/api/mcp",
    headers: { Authorization: "Bearer secret-value" },
  }), desired), false);
});

test("Claude bearer header follows positional server arguments", () => {
  const args = cliAddArgs("claude", "zapfeed", {
    transport: "http",
    url: "https://zapfeed.io/api/mcp",
    auth: { type: "bearer-env", env: "ZAPFEED_API_KEY" },
  });
  assert.deepEqual(args.slice(0, 8), [
    "mcp", "add", "-s", "user", "--transport", "http", "zapfeed", "https://zapfeed.io/api/mcp",
  ]);
  assert.deepEqual(args.slice(8), ["--header", "Authorization: Bearer ${ZAPFEED_API_KEY}"]);
});

test("check rejects a user-global on-demand MCP without launching it", (context) => {
  const root = mkdtempSync(join(tmpdir(), "agent-mcp-check-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  mkdirSync(home, { recursive: true });
  const claude = join(bin, "claude");
  writeFileSync(claude, "#!/usr/bin/env bash\nexit 99\n");
  chmodSync(claude, 0o755);
  writeFileSync(join(home, ".claude.json"), JSON.stringify({
    mcpServers: { miro: { type: "http", url: "https://mcp.miro.com/" } },
  }));
  const manifest = join(root, "mcps.json");
  writeFileSync(manifest, JSON.stringify({
    version: 2,
    servers: [{ name: "miro", policy: "on-demand", clis: ["claude"], transport: "http", url: "https://mcp.miro.com/" }],
  }));

  const result = spawnSync(process.execPath, [script, "--check", "--cli", "claude"], {
    encoding: "utf8",
    env: {
      ...process.env,
      AGENT_SETUP_HOME: home,
      PRIVATE_MCPS_CONFIG: manifest,
      PATH: `${bin}:${process.env.PATH || ""}`,
    },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unexpected: claude\/miro policy=on-demand/);
  assert.deepEqual(JSON.parse(readFileSync(join(home, ".claude.json"), "utf8")).mcpServers, {
    miro: { type: "http", url: "https://mcp.miro.com/" },
  });
});

test("check flags unknown enabled global stdio without deleting it", (context) => {
  const root = mkdtempSync(join(tmpdir(), "agent-mcp-unmanaged-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  mkdirSync(home, { recursive: true });
  const claude = join(bin, "claude");
  writeFileSync(claude, "#!/usr/bin/env bash\nexit 99\n");
  chmodSync(claude, 0o755);
  writeFileSync(join(home, ".claude.json"), JSON.stringify({
    mcpServers: { surprise: { type: "stdio", command: "/tmp/surprise", args: [] } },
  }));
  const manifest = join(root, "mcps.json");
  writeFileSync(manifest, JSON.stringify({ version: 2, servers: [] }));

  const result = spawnSync(process.execPath, [script, "--check", "--cli", "claude"], {
    encoding: "utf8",
    env: {
      ...process.env,
      AGENT_SETUP_HOME: home,
      PRIVATE_MCPS_CONFIG: manifest,
      PATH: `${bin}:${process.env.PATH || ""}`,
    },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unmanaged-global-stdio: claude\/surprise/);
  assert.match(readFileSync(join(home, ".claude.json"), "utf8"), /surprise/);
});

test("token-file auth renders a headers helper that reads the file and round-trips through both clients", async (context) => {
  const { tokenHelper, helperAuth, addCliConfig, tomlStringValue } = await import("../scripts/sync-agent-mcps.mjs");
  const root = mkdtempSync(join(tmpdir(), "agent-mcp-token-file-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "mcps.json");
  writeFileSync(path, JSON.stringify({ version: 2, servers: [
    { name: "mission-runtime", policy: "global", clis: ["codex", "claude"], transport: "http", url: "http://127.0.0.1:4317/mcp", auth: { type: "token-file", path: "~/.config/mission-runtime/control-token" } },
  ] }));
  const [server] = loadManifest(path, true);
  const desired = desiredConfig(server);
  assert.deepEqual(desired.auth, { type: "token-file", path: "~/.config/mission-runtime/control-token" });
  const helper = tokenHelper(desired.auth.path);
  assert.equal(helper, `printf '{"Authorization":"Bearer %s"}' "$(cat "$HOME/.config/mission-runtime/control-token")"`);
  assert.deepEqual(helperAuth(helper), desired.auth);
  assert.deepEqual(helperAuth("cat /etc/secret"), { type: "helper" }, "a foreign helper is never taken for a managed one");
  for (const form of [JSON.stringify(helper), `"""${helper}"""`]) assert.equal(tomlStringValue(form), helper);

  const claude = cliAddArgs("claude", "mission-runtime", desired);
  assert.deepEqual(claude.slice(0, 5), ["mcp", "add-json", "-s", "user", "mission-runtime"]);
  assert.ok(sameConfig(normalize(JSON.parse(claude[5])), desired), "the Claude entry reads back as the same token file");

  const codexHome = join(root, "codex");
  mkdirSync(codexHome);
  writeFileSync(join(codexHome, "config.toml"), 'model = "x"\n\n[mcp_servers.mission-runtime]\ncommand = "/usr/bin/ssh"\n\n[mcp_servers.mission-runtime.env]\nA = "b"\n\n[mcp_servers.recall]\nurl = "http://127.0.0.1:7890/mcp"\n');
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = codexHome;
  try { addCliConfig("codex", "mission-runtime", desired, { codex: { startup_timeout_sec: 60 } }); }
  finally { if (previous === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previous; }
  const written = readFileSync(join(codexHome, "config.toml"), "utf8");
  assert.ok(!written.includes("/usr/bin/ssh") && !written.includes('A = "b"'), "the old table and its sub-table are gone");
  assert.ok(written.includes('[mcp_servers.recall]\nurl = "http://127.0.0.1:7890/mcp"'), "other servers are kept");
  assert.ok(written.includes(`http_headers_helper = ${JSON.stringify(helper)}`) && written.includes("startup_timeout_sec = 60"));
});

test("a token file outside the home folder is refused", (context) => {
  const root = mkdtempSync(join(tmpdir(), "agent-mcp-token-file-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "mcps.json");
  writeFileSync(path, JSON.stringify({ version: 2, servers: [
    { name: "x", policy: "global", clis: ["claude"], transport: "http", url: "http://127.0.0.1:1/mcp", auth: { type: "token-file", path: "/etc/token\"; rm" } },
  ] }));
  assert.throws(() => loadManifest(path, true), /invalid token file/);
});

test("token-file readiness rejects missing, empty and insecure credentials without disclosing them", async (context) => {
  const { tokenFileIssue } = await import("../scripts/lib/mcp-auth.mjs");
  const root = mkdtempSync(join(tmpdir(), "agent-mcp-auth-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "token");
  assert.equal(tokenFileIssue("~/token", root), "not provisioned");
  writeFileSync(file, "", { mode: 0o600 });
  assert.equal(tokenFileIssue("~/token", root), "empty or invalid bearer token");
  writeFileSync(file, "fixture-token\n");
  assert.equal(tokenFileIssue("~/token", root), null);
  if (process.platform !== "win32") {
    chmodSync(file, 0o644);
    assert.match(tokenFileIssue("~/token", root), /permissions/);
  }
});

test("managed HTTP auth reconciles existing Claude account profiles, preserving unrelated state", async (context) => {
  const { syncClaudeProfiles } = await import("../scripts/lib/mcp-claude-profiles.mjs");
  const { tokenHelper } = await import("../scripts/sync-agent-mcps.mjs");
  const root = mkdtempSync(join(tmpdir(), "agent-mcp-profiles-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const profile = join(root, ".claude-primary");
  mkdirSync(profile);
  const path = join(profile, ".claude.json");
  const original = { oauthAccount: { fixture: true }, mcpServers: {
    zapfeed: { type: "http", url: "https://zapfeed.io/api/mcp", headers: { Authorization: "Bearer ${ZAPFEED_API_KEY}" } },
    miro: { type: "http", url: "https://mcp.miro.com" },
    legacy: { type: "http", url: "https://example.org/legacy" },
    external: { type: "http", url: "https://example.org" },
  } };
  writeFileSync(path, JSON.stringify(original));
  const servers = [
    { name: "zapfeed", policy: "global", clis: ["claude"], transport: "http", url: "https://zapfeed.io/api/mcp", auth: { type: "token-file", path: "~/.config/zapfeed/mcp-token" } },
    { name: "routed", policy: "global", clis: ["claude"], transport: "http", url: "http://127.0.0.1:8737/mcp" },
    { name: "miro", policy: "on-demand", clis: ["claude"] },
    { name: "legacy", policy: "on-demand", clis: ["claude"], auth: { type: "bearer-env", env: "LEGACY_KEY" } },
    { name: "external", policy: "external", clis: ["claude"] },
  ];
  const render = (server) => server.auth?.type === "token-file"
    ? { type: "http", url: server.url, headersHelper: tokenHelper(server.auth.path) }
    : { type: "http", url: server.url };
  assert.equal(syncClaudeProfiles(root, servers, true, "host", [], render, normalize), 3);
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), original);
  assert.equal(syncClaudeProfiles(root, servers, false, "host", [], render, normalize), 3);
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { oauthAccount: original.oauthAccount, mcpServers: {
    zapfeed: render(servers[0]), routed: render(servers[1]), miro: original.mcpServers.miro, external: original.mcpServers.external,
  } });
  assert.equal(syncClaudeProfiles(root, servers, true, "host", [], render, normalize), 0);
});

test("Codex helper is written to the shared config target without replacing the account symlink", async (context) => {
  if (process.platform === "win32") return;
  const { symlinkSync, lstatSync } = await import("node:fs");
  const { addCliConfig } = await import("../scripts/sync-agent-mcps.mjs");
  const root = mkdtempSync(join(tmpdir(), "agent-mcp-codex-link-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, "config.toml");
  const account = join(root, "account");
  mkdirSync(account);
  writeFileSync(source, '[mcp_servers.zapfeed]\nurl = "https://zapfeed.io/api/mcp"\nbearer_token_env_var = "ZAPFEED_API_KEY"\n');
  const link = join(account, "config.toml");
  symlinkSync(source, link);
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = account;
  try {
    addCliConfig("codex", "zapfeed", { transport: "http", url: "https://zapfeed.io/api/mcp", auth: { type: "token-file", path: "~/.config/zapfeed/mcp-token" } });
  } finally {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
  }
  assert.ok(lstatSync(link).isSymbolicLink());
  const result = readFileSync(source, "utf8");
  assert.match(result, /http_headers_helper/);
  assert.doesNotMatch(result, /bearer_token_env_var/);
});

test("managed global HTTP MCP reconciles Antigravity ~/.gemini/config/mcp_config.json", async (context) => {
  const { syncAntigravityMcp } = await import("../scripts/lib/mcp-antigravity.mjs");
  const root = mkdtempSync(join(tmpdir(), "agent-mcp-antigravity-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, ".gemini", "config");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "mcp_config.json");
  // Empty 0-byte file (default initial state on disk) must be handled cleanly.
  writeFileSync(path, "");
  const servers = [
    { name: "routed", policy: "global", clis: ["gemini"], hosts: ["studio"], transport: "http", url: "http://127.0.0.1:8737/mcp" },
    { name: "miro", policy: "on-demand", clis: ["gemini"], transport: "http", url: "https://mcp.miro.com/" },
    { name: "recall", policy: "external", clis: ["gemini"] },
  ];
  assert.equal(syncAntigravityMcp(root, servers, true, "studio", [], desiredConfig, normalize), 1);
  assert.equal(syncAntigravityMcp(root, servers, false, "studio", [], desiredConfig, normalize), 1);
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), {
    mcpServers: { routed: { url: "http://127.0.0.1:8737/mcp" } },
  });
  assert.equal(syncAntigravityMcp(root, servers, true, "studio", [], desiredConfig, normalize), 0);
  // On another host not in `hosts`, routed is removed cleanly.
  assert.equal(syncAntigravityMcp(root, servers, false, "laptop", [], desiredConfig, normalize), 1);
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { mcpServers: {} });
});
