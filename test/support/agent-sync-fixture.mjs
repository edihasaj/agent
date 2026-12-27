import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

export const syncScript = resolve("scripts/agent-sync.mjs");

export function git(root, args) {
  const result = spawnSync("git", ["-c", "core.hooksPath=/dev/null", "-C", root, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

export function commitFile(root, path, contents) {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), contents);
  git(root, ["add", path]);
  git(root, ["-c", "commit.gpgsign=false", "commit", "-m", `update ${path}`]);
}

export function fixture(context) {
  const root = mkdtempSync(join(tmpdir(), "agent-sync-auto-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const repos = {};
  mkdirSync(home);
  for (const name of ["agent", "manager"]) {
    const origin = join(root, `${name}.git`);
    const local = join(root, name);
    git(root, ["init", "--bare", "--initial-branch=main", origin]);
    git(root, ["clone", origin, local]);
    git(local, ["config", "user.name", "Test"]);
    git(local, ["config", "user.email", "test@example.com"]);
    writeFileSync(join(local, "README.md"), "initial\n");
    writeFileSync(join(local, "configuration.txt"), `${name} configuration\n`);
    if (name === "agent") {
      mkdirSync(join(local, "scripts"));
      const setup = join(local, "scripts", "setup-linux.sh");
      writeFileSync(setup, `#!/bin/sh
set -eu
if [ -f "$AGENT_SETUP_HOME/fail-setup" ]; then echo "setup broke" >&2; exit 1; fi
if [ -f "$AGENT_SETUP_HOME/hang-setup" ]; then exec sleep 30; fi
printf 'setup\\n' >> "$AGENT_SETUP_HOME/calls.txt"
cat "$AGENT_REPO_ROOT/configuration.txt" "$MANAGER_REPO_ROOT/configuration.txt" > "$AGENT_SETUP_HOME/AGENTS.md"
`);
      chmodSync(setup, 0o755);
      writeFileSync(join(local, "scripts", "agent-cli.mjs"), `import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
if (process.argv.slice(2).join(" ") !== "doctor --quiet") throw new Error("unexpected doctor arguments");
readFileSync(join(process.env.AGENT_SETUP_HOME, "AGENTS.md"));
appendFileSync(join(process.env.AGENT_SETUP_HOME, "calls.txt"), "doctor\\n");
`);
    }
    git(local, ["add", "."]);
    git(local, ["-c", "commit.gpgsign=false", "commit", "-m", "initial"]);
    git(local, ["push", "-u", "origin", "main"]);
    git(local, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
    repos[name] = { local, origin };
  }
  writeFileSync(join(home, "AGENTS.md"), "in place\n"); // what the doctor stub looks for
  const setupState = join(home, "setup.json");
  writeFileSync(setupState, JSON.stringify({ platform: "linux", publicOnly: false, cliMode: "detected" }));
  const environment = {
    ...process.env,
    AGENT_SETUP_HOME: home,
    AGENT_SETUP_STATE: setupState,
    AGENT_REPO_ROOT: repos.agent.local,
    MANAGER_REPO_ROOT: repos.manager.local,
    AGENT_SYNC_STATE: join(home, ".local", "state", "agent-sync", "last-run.json"),
    AGENT_SYNC_LOCK: join(home, ".local", "state", "agent-sync", "lock"),
    AGENT_SYNC_AUTO_INTERVAL_SECONDS: "0",
  };
  delete environment.ROUTED_WORKER;
  delete environment.AGENT_SYNC_AUTO;
  return { root, home, environment, ...repos };
}

export function advanceOrigin(f, name, file, contents) {
  const { local, origin } = f[name];
  const peer = join(f.root, `${name}-peer`);
  if (!existsSync(peer)) {
    git(f.root, ["clone", origin, peer]);
    git(peer, ["config", "user.name", "Test"]);
    git(peer, ["config", "user.email", "test@example.com"]);
  }
  commitFile(peer, file, contents);
  git(peer, ["push", "origin", "main"]);
  assert.notEqual(git(local, ["rev-parse", "HEAD"]), git(peer, ["rev-parse", "HEAD"]));
}

export function files(root) {
  const contents = {};
  function walk(directory, prefix = "") {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const path = join(prefix, entry.name);
      if (entry.isDirectory()) walk(join(directory, entry.name), path);
      else contents[path] = readFileSync(join(directory, entry.name), "base64");
    }
  }
  walk(root);
  return contents;
}

export function snapshot(root) {
  return {
    head: git(root, ["rev-parse", "HEAD"]),
    branch: git(root, ["branch", "--show-current"]),
    index: git(root, ["ls-files", "--stage", "-z"]),
    status: git(root, ["status", "--porcelain", "--untracked-files=all", "-z"]),
    contents: files(root),
  };
}

export function runAuto(f, extraEnv = {}) {
  return spawnSync(process.execPath, [syncScript, "--auto"], {
    env: { ...f.environment, ...extraEnv },
    encoding: "utf8",
  });
}

// Every run ends with a doctor check, so "nothing was set up" is not "no calls".
export function calls(f) {
  const path = join(f.home, "calls.txt");
  return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n") : [];
}

export function readState(f) {
  return JSON.parse(readFileSync(f.environment.AGENT_SYNC_STATE, "utf8"));
}

