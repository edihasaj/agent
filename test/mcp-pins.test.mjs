import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";

// The pins live in two files: agent-mcp for per-profile packages, and the
// shared mcp-exec.sh for ones the private overlay also launches. Read both, or
// moving a pin into the shared lib silently "passes" as a missing pin.
const LAUNCHER_SOURCES = ["scripts/agent-mcp", "scripts/lib/mcp-exec.sh"];

test("MCP launchers use reviewed exact versions", () => {
  const sources = LAUNCHER_SOURCES.map((path) => readFileSync(path, "utf8")).join("\n");
  assert.doesNotMatch(sources, /@latest/);
  assert.match(sources, /chrome-devtools-mcp@1\.7\.0/);
  assert.match(sources, /mcp-remote@0\.1\.38/);
});

test("every npm package a launcher runs carries an exact version", () => {
  for (const path of LAUNCHER_SOURCES) {
    const lines = readFileSync(path, "utf8").split("\n")
      // Skip the helper's own definition and its usage comment.
      .filter((line) => !line.trimStart().startsWith("#") && !/^exec_npm_bin\(\)/.test(line.trimStart()));
    for (const [, spec] of lines.join("\n").matchAll(/exec_npm_bin\s+"?([^\s"]+)"?/g)) {
      // A shell variable is pinned where it is defined; this file checks literals.
      if (spec.startsWith("$")) continue;
      assert.match(spec, /@\d+\.\d+\.\d+$/, `${path}: unpinned package ${spec}`);
    }
  }
});

test("Chrome MCP prepare uses help and check leaves a missing cache untouched", (t) => {
  const cache = mkdtempSync("/tmp/agent-chrome-mcp-");
  t.after(() => rmSync(cache, { recursive: true, force: true }));
  const marker = join(cache, "invocations");
  const env = { ...process.env, AGENT_MCP_PKG_ROOT: cache, CHROME_MCP_TEST_MARKER: marker };
  const launch = (...args) => spawnSync("bin/agent-mcp", ["chrome-devtools", ...args], {
    env, encoding: "utf8",
  });
  assert.equal(launch("--check").status, 1);
  assert.equal(existsSync(marker), false);

  const pin = readFileSync("scripts/agent-mcp", "utf8").match(/chrome_package=(chrome-devtools-mcp@\d+\.\d+\.\d+)/)[1];
  const entry = join(cache, pin, "node_modules", ".bin", "chrome-devtools-mcp");
  mkdirSync(dirname(entry), { recursive: true });
  writeFileSync(entry, 'require("node:fs").appendFileSync(process.env.CHROME_MCP_TEST_MARKER, process.argv[2] + "\\n");\n', { mode: 0o755 });

  assert.equal(launch("--check").status, 0);
  assert.equal(existsSync(marker), false);
  assert.equal(launch("--prepare").status, 0);
  assert.equal(launch().status, 0);
  assert.equal(readFileSync(marker, "utf8"), "--help\n--autoConnect\n");
});

test("public agent setup has no duplicate MCP manifest", () => {
  assert.equal(existsSync("configs"), false);
  assert.equal(existsSync("config"), false);

  const mappedSources = [
    "scripts/agent-cli.mjs",
    "scripts/agent-mcp",
    "scripts/setup-windows.ps1",
    "scripts/sync-agent-mcps.mjs",
  ].map((path) => readFileSync(path, "utf8")).join("\n");
  assert.doesNotMatch(mappedSources, /agent[\\/]configs[\\/]mcps\.json/);
  assert.doesNotMatch(mappedSources, /manager[\\/]config[\\/]/);
  assert.match(mappedSources, /manager[\\/]configs[\\/]/);
});
