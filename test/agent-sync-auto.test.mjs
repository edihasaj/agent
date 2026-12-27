import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import {
  advanceOrigin,
  calls,
  commitFile,
  fixture,
  git,
  runAuto,
  readState,
  snapshot,
  syncScript,
} from "./support/agent-sync-fixture.mjs";

const wrapperScript = resolve("scripts/hooks/session-start-sync");

test("--auto fast-forwards a clean checkout that is behind and reconciles silently", (context) => {
  const f = fixture(context);
  advanceOrigin(f, "agent", "configuration.txt", "agent v2\n");

  const result = runAuto(f);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(readFileSync(join(f.agent.local, "configuration.txt"), "utf8"), "agent v2\n");
  assert.equal(readFileSync(join(f.home, "calls.txt"), "utf8"), "setup\ndoctor\n");
  const recorded = readState(f);
  assert.equal(recorded.trigger, "auto");
  assert.equal(recorded.status, "ok");
  assert.equal(recorded.repos[0].status, "updated");
  assert.equal(recorded.repos[1].status, "up-to-date");
});

test("--auto fast-forwards when dirty on an untouched file and preserves local changes", (context) => {
  const f = fixture(context);
  advanceOrigin(f, "manager", "remote.txt", "incoming remote change\n");
  writeFileSync(join(f.manager.local, "local-note.txt"), "keep me\n");
  writeFileSync(join(f.manager.local, "configuration.txt"), "local dirty configuration\n");

  const result = runAuto(f);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(readFileSync(join(f.manager.local, "remote.txt"), "utf8"), "incoming remote change\n");
  assert.equal(readFileSync(join(f.manager.local, "local-note.txt"), "utf8"), "keep me\n");
  assert.equal(readFileSync(join(f.manager.local, "configuration.txt"), "utf8"), "local dirty configuration\n");
  assert.equal(readFileSync(join(f.home, "calls.txt"), "utf8"), "setup\ndoctor\n");
  assert.equal(readState(f).status, "ok");
});

test("--auto reports blocked, prints one line, exits 0, and leaves tree unchanged on conflicting local edit", (context) => {
  const f = fixture(context);
  advanceOrigin(f, "manager", "README.md", "incoming readme\n");
  writeFileSync(join(f.manager.local, "README.md"), "local conflicting edit\n");
  const beforeManager = snapshot(f.manager.local);

  const result = runAuto(f);

  assert.equal(result.status, 0);
  const lines = result.stdout.trim().split("\n");
  assert.equal(lines.length, 1);
  assert.match(lines[0], /cannot fast-forward: local changes to README\.md/);
  assert.deepEqual(snapshot(f.manager.local), beforeManager);
  assert.deepEqual(calls(f), ["doctor"], "checked, not set up");
  const recorded = readState(f);
  assert.equal(recorded.status, "blocked");
  assert.equal(recorded.repos[1].status, "blocked");
  assert.match(recorded.repos[1].reason, /local changes to README\.md/);
});

test("--auto updates the other repository even when one repository is blocked", (context) => {
  const f = fixture(context);
  advanceOrigin(f, "agent", "configuration.txt", "agent updated\n");
  advanceOrigin(f, "manager", "README.md", "incoming conflict\n");
  writeFileSync(join(f.manager.local, "README.md"), "local conflict\n");
  const beforeManager = snapshot(f.manager.local);

  const result = runAuto(f);

  assert.equal(result.status, 0);
  assert.equal(readFileSync(join(f.agent.local, "configuration.txt"), "utf8"), "agent updated\n");
  assert.deepEqual(snapshot(f.manager.local), beforeManager);
  assert.equal(readFileSync(join(f.home, "calls.txt"), "utf8"), "setup\ndoctor\n");
  const lines = result.stdout.trim().split("\n");
  assert.equal(lines.length, 1);
  assert.match(lines[0], /manager.*cannot fast-forward/);
});

test("--auto respects throttle interval, ROUTED_WORKER=1, and AGENT_SYNC_AUTO=0", (context) => {
  const f = fixture(context);
  advanceOrigin(f, "agent", "remote.txt", "v1\n");

  const throttledEnv = { AGENT_SYNC_AUTO_INTERVAL_SECONDS: "1800" };
  const first = runAuto(f, throttledEnv);
  assert.equal(first.status, 0);
  assert.equal(readFileSync(join(f.agent.local, "remote.txt"), "utf8"), "v1\n");

  advanceOrigin(f, "agent", "remote.txt", "v2\n");
  const second = runAuto(f, throttledEnv);
  assert.equal(second.status, 0);
  assert.equal(second.stdout, "");
  assert.equal(readFileSync(join(f.agent.local, "remote.txt"), "utf8"), "v1\n");

  const worker = runAuto(f, { AGENT_SYNC_AUTO_INTERVAL_SECONDS: "0", ROUTED_WORKER: "1" });
  assert.equal(worker.status, 0);
  assert.equal(worker.stdout, "");
  assert.equal(readFileSync(join(f.agent.local, "remote.txt"), "utf8"), "v1\n");

  const disabled = runAuto(f, { AGENT_SYNC_AUTO_INTERVAL_SECONDS: "0", AGENT_SYNC_AUTO: "0" });
  assert.equal(disabled.status, 0);
  assert.equal(disabled.stdout, "");
  assert.equal(readFileSync(join(f.agent.local, "remote.txt"), "utf8"), "v1\n");
});

test("--auto leaves ahead and wrong-branch repositories untouched and reports one line each", (context) => {
  const f = fixture(context);
  commitFile(f.agent.local, "local-ahead.txt", "ahead\n");
  git(f.manager.local, ["switch", "-c", "feature"]);
  const beforeAgent = snapshot(f.agent.local);
  const beforeManager = snapshot(f.manager.local);

  const result = runAuto(f);

  assert.equal(result.status, 0);
  const lines = result.stdout.trim().split("\n");
  assert.equal(lines.length, 2);
  assert.match(lines[0], /unpushed commit/);
  assert.match(lines[1], /on branch feature \(expected main\)/);
  assert.deepEqual(snapshot(f.agent.local), beforeAgent);
  assert.deepEqual(snapshot(f.manager.local), beforeManager);
});

test("session-start-sync prints previous problems and exits 0 quickly even when bin/agent-sync sleeps", (context) => {
  const root = mkdtempSync(join(tmpdir(), "agent-sync-wrapper-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const fakeAgent = join(root, "agent");
  const statePath = join(home, ".local", "state", "agent-sync", "last-run.json");
  mkdirSync(join(fakeAgent, "bin"), { recursive: true });
  mkdirSync(join(home, ".local", "state", "agent-sync"), { recursive: true });

  writeFileSync(
    join(fakeAgent, "bin", "agent-sync"),
    "#!/usr/bin/env bash\nsleep 5\n",
  );
  chmodSync(join(fakeAgent, "bin", "agent-sync"), 0o755);

  writeFileSync(
    statePath,
    JSON.stringify({
      version: 1,
      status: "blocked",
      trigger: "auto",
      problems: ["agent sync: /tmp/manager is 2 commits behind and cannot fast-forward: local changes to docs/a.md"],
    }),
  );

  const start = Date.now();
  const result = spawnSync("bash", [wrapperScript], {
    encoding: "utf8",
    env: {
      ...process.env,
      AGENT_SETUP_HOME: home,
      AGENT_REPO_ROOT: fakeAgent,
      AGENT_SYNC_STATE: statePath,
    },
  });
  const elapsedMs = Date.now() - start;

  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout,
    "agent sync: /tmp/manager is 2 commits behind and cannot fast-forward: local changes to docs/a.md\n",
  );
  // The stub sleeps five seconds; anything under that proves the wrapper did not wait for it.
  assert.ok(elapsedMs < 4000, `wrapper took ${elapsedMs}ms, expected it not to wait for agent-sync`);

  const disabled = spawnSync("bash", [wrapperScript], {
    encoding: "utf8",
    env: {
      ...process.env,
      AGENT_SETUP_HOME: home,
      AGENT_REPO_ROOT: fakeAgent,
      AGENT_SYNC_STATE: statePath,
      AGENT_SYNC_AUTO: "0",
    },
  });
  assert.equal(disabled.status, 0);
  assert.equal(disabled.stdout, "");
});
