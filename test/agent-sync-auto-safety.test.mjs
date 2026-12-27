import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { acquireLock, readLockHolder, releaseLock } from "../scripts/lib/agent-sync-lock.mjs";
import { advanceOrigin, calls, commitFile, fixture, git, readState, runAuto, snapshot } from "./support/agent-sync-fixture.mjs";

const SUFFIX = " (informational: do not stash, reset or discard anything to clear this)";
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

function lines(stdout) {
  return stdout.trim() === "" ? [] : stdout.trim().split("\n");
}

function stateDir(f) {
  return join(f.home, ".local", "state", "agent-sync");
}

function reconcileState(f) {
  return JSON.parse(readFileSync(join(stateDir(f), "reconcile.json"), "utf8"));
}

function setAge(path, ageMs) {
  const when = new Date(Date.now() - ageMs);
  utimesSync(path, when, when);
}

function holdLock(f, pid, startedAgoMs) {
  const lock = join(stateDir(f), "lock");
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, "pid"), `${pid}\n${new Date(Date.now() - startedAgoMs).toISOString()}\n`);
  return lock;
}

function tempLock(context) {
  const dir = mkdtempSync(join(tmpdir(), "agent-sync-lock-"));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "lock");
}

// Plain rm, plain mv and an ignored path are invisible to git's fast-forward
// check. Each must block the merge and leave every byte where it was.
test("--auto refuses a fast-forward that would resurrect a file removed with plain rm", (context) => {
  const f = fixture(context);
  advanceOrigin(f, "manager", "configuration.txt", "upstream edit\n");
  rmSync(join(f.manager.local, "configuration.txt"));
  const before = snapshot(f.manager.local);
  const stashes = git(f.manager.local, ["stash", "list"]);

  const result = runAuto(f);

  assert.equal(result.status, 0, result.stderr);
  const printed = lines(result.stdout);
  assert.equal(printed.length, 1);
  assert.match(printed[0], /cannot fast-forward: local changes to configuration\.txt/);
  assert.ok(printed[0].endsWith(SUFFIX));
  assert.deepEqual(snapshot(f.manager.local), before);
  assert.equal(git(f.manager.local, ["stash", "list"]), stashes);
  assert.equal(existsSync(join(f.manager.local, "configuration.txt")), false);
  assert.equal(readState(f).repos[1].status, "blocked");
  assert.deepEqual(calls(f), ["doctor"], "checked, not set up");
});

test("--auto refuses a fast-forward that would undo a file renamed with plain mv", (context) => {
  const f = fixture(context);
  advanceOrigin(f, "manager", "configuration.txt", "upstream edit\n");
  renameSync(join(f.manager.local, "configuration.txt"), join(f.manager.local, "renamed.txt"));
  const before = snapshot(f.manager.local);
  const stashes = git(f.manager.local, ["stash", "list"]);

  const result = runAuto(f);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /cannot fast-forward: local changes to configuration\.txt/);
  assert.deepEqual(snapshot(f.manager.local), before);
  assert.equal(git(f.manager.local, ["stash", "list"]), stashes);
  assert.equal(readFileSync(join(f.manager.local, "renamed.txt"), "utf8"), "manager configuration\n");
});

test("--auto refuses to overwrite an ignored local file whose path upstream starts tracking", (context) => {
  const f = fixture(context);
  writeFileSync(join(f.manager.local, ".git", "info", "exclude"), "ignored.txt\n");
  writeFileSync(join(f.manager.local, "ignored.txt"), "local secret\n");
  advanceOrigin(f, "manager", "ignored.txt", "tracked upstream\n");
  const before = snapshot(f.manager.local);

  const result = runAuto(f);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /untracked or ignored files ignored\.txt/);
  assert.deepEqual(snapshot(f.manager.local), before);
  assert.equal(readFileSync(join(f.manager.local, "ignored.txt"), "utf8"), "local secret\n");
});

test("--auto refuses a fast-forward that needs a directory where an ignored local file sits", (context) => {
  const f = fixture(context);
  writeFileSync(join(f.manager.local, ".git", "info", "exclude"), "state\n");
  writeFileSync(join(f.manager.local, "state"), "precious\n");
  advanceOrigin(f, "manager", "state/config.json", "{}\n");
  const before = snapshot(f.manager.local);

  const result = runAuto(f);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /untracked or ignored files state \(informational/);
  assert.deepEqual(snapshot(f.manager.local), before);
  assert.equal(readFileSync(join(f.manager.local, "state"), "utf8"), "precious\n");
});

test("--auto never lets merge.autoStash leave conflict markers or a stash behind", (context) => {
  const f = fixture(context);
  git(f.manager.local, ["config", "merge.autoStash", "true"]);
  advanceOrigin(f, "manager", "README.md", "incoming readme\n");
  writeFileSync(join(f.manager.local, "README.md"), "local dirty edit\n");
  const before = snapshot(f.manager.local);
  const stashes = git(f.manager.local, ["stash", "list"]);

  const result = runAuto(f);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /cannot fast-forward: local changes to README\.md/);
  assert.deepEqual(snapshot(f.manager.local), before);
  assert.equal(readFileSync(join(f.manager.local, "README.md"), "utf8"), "local dirty edit\n");
  assert.equal(git(f.manager.local, ["stash", "list"]), stashes);
});

test("--auto runs every git call without prompts, with optional locks off and batch SSH", (context) => {
  const f = fixture(context);
  const realGit = spawnSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  const binDir = join(f.root, "bin");
  const log = join(f.root, "git-env.log");
  mkdirSync(binDir);
  writeFileSync(
    join(binDir, "git"),
    `#!/bin/sh
printf '%s|%s|%s|%s\\n' "$GIT_TERMINAL_PROMPT" "$GCM_INTERACTIVE" "$GIT_SSH_COMMAND" "$GIT_OPTIONAL_LOCKS" >> "$GIT_ENV_LOG"
exec "$REAL_GIT" "$@"
`,
  );
  spawnSync("chmod", ["+x", join(binDir, "git")]);
  delete f.environment.GIT_SSH_COMMAND;
  const wrapped = { PATH: `${binDir}:${f.environment.PATH}`, GIT_ENV_LOG: log, REAL_GIT: realGit };
  advanceOrigin(f, "agent", "configuration.txt", "agent v2\n");

  const first = runAuto(f, wrapped);
  assert.equal(first.status, 0, first.stderr);
  const seen = readFileSync(log, "utf8").trim().split("\n");
  assert.ok(seen.length > 3);
  for (const entry of seen) assert.equal(entry, "0|never|ssh -o BatchMode=yes|0");

  rmSync(log);
  const second = runAuto(f, { ...wrapped, GIT_SSH_COMMAND: "custom-ssh -o Foo=1" });
  assert.equal(second.status, 0, second.stderr);
  for (const entry of readFileSync(log, "utf8").trim().split("\n")) {
    assert.equal(entry, "0|never|custom-ssh -o Foo=1|0");
  }
});

// Setup must be retried until it succeeds, and its problem line must keep
// showing up in the meantime.
test("a failed setup is retried on the next run and reported until it succeeds", (context) => {
  const f = fixture(context);
  advanceOrigin(f, "agent", "configuration.txt", "agent v2\n");
  writeFileSync(join(f.home, "fail-setup"), "");

  const first = runAuto(f);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(lines(first.stdout).length, 1);
  assert.match(first.stdout, /reconciliation failed: .*setup broke/);
  assert.ok(first.stdout.trim().endsWith(SUFFIX));
  assert.ok(reconcileState(f).pending);
  assert.equal(existsSync(join(f.home, "calls.txt")), false);

  const second = runAuto(f);
  assert.match(second.stdout, /reconciliation failed: .*setup broke/);
  assert.equal(existsSync(join(f.home, "calls.txt")), false);

  rmSync(join(f.home, "fail-setup"));
  const third = runAuto(f);
  assert.equal(third.status, 0, third.stderr);
  assert.equal(third.stdout, "");
  assert.equal(readFileSync(join(f.home, "calls.txt"), "utf8"), "setup\ndoctor\n");
  const record = reconcileState(f);
  assert.equal(record.pending, null);
  assert.equal(record.repos[f.agent.local].commit, git(f.agent.local, ["rev-parse", "HEAD"]).trim());

  const fourth = runAuto(f);
  assert.equal(fourth.stdout, "");
  assert.deepEqual(calls(f), ["setup", "doctor", "doctor"], "unchanged HEAD is checked, not set up again");
});

test("a setup that outlives its timeout is reported as timed out", (context) => {
  const f = fixture(context);
  advanceOrigin(f, "agent", "configuration.txt", "agent v2\n");
  writeFileSync(join(f.home, "hang-setup"), "");

  const started = Date.now();
  const result = runAuto(f, { AGENT_SYNC_SETUP_TIMEOUT_SECONDS: "1" });

  assert.equal(result.status, 0, result.stderr);
  assert.ok(Date.now() - started < 15000, "a hung setup must not hold the run open");
  assert.match(result.stdout, /reconciliation failed: setup timed out after 1 second/);
  assert.ok(result.stdout.trim().endsWith(SUFFIX));
  assert.equal(readState(f).status, "blocked");
  assert.ok(reconcileState(f).pending);
});

// Offline runs stay quiet, but a machine that cannot fetch for a whole day must
// say so, with the last error and no credentials.
test("a fetch that fails for network reasons is reported once it has lasted 24 hours", (context) => {
  const f = fixture(context);
  const stub = join(f.root, "ssh-unreachable");
  writeFileSync(stub, "#!/bin/sh\necho 'ssh: connect to host unreachable.invalid port 22: Name or service not known' >&2\nexit 255\n");
  spawnSync("chmod", ["+x", stub]);
  git(f.manager.local, ["remote", "set-url", "origin", "ssh://unreachable.invalid/manager.git"]);
  const env = { GIT_SSH_COMMAND: stub };

  const first = runAuto(f, env);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stdout, "", "a fresh network failure is silent");
  assert.equal(readState(f).status, "offline");
  assert.ok(reconcileState(f).fetchFailures[f.manager.local].since);

  const record = reconcileState(f);
  record.fetchFailures[f.manager.local].since = new Date(Date.now() - 25 * HOUR).toISOString();
  writeFileSync(join(stateDir(f), "reconcile.json"), `${JSON.stringify(record)}\n`);

  const later = runAuto(f, env);
  assert.equal(later.status, 0, later.stderr);
  const printed = lines(later.stdout);
  assert.equal(printed.length, 1);
  assert.match(printed[0], /failed to fetch origin for 25 hours; last error: ssh: connect to host unreachable\.invalid/);
  assert.ok(printed[0].endsWith(SUFFIX));
});

test("a stale index.lock is reported by name as abandoned, while a young one stays a quiet busy", (context) => {
  const f = fixture(context);
  advanceOrigin(f, "manager", "remote.txt", "incoming\n");
  const lock = join(f.manager.local, ".git", "index.lock");
  writeFileSync(lock, "");
  setAge(lock, 11 * MINUTE);

  const stale = runAuto(f);
  assert.equal(stale.status, 0, stale.stderr);
  const printed = lines(stale.stdout);
  assert.equal(printed.length, 1);
  assert.match(printed[0], /stale index\.lock at .*index\.lock \(looks abandoned/);
  assert.ok(printed[0].endsWith(SUFFIX));
  assert.equal(existsSync(join(f.manager.local, "remote.txt")), false, "nothing is merged past a stale lock");
  assert.equal(readState(f).status, "blocked");
  assert.equal(existsSync(lock), true, "the lock is reported, never removed");

  rmSync(lock);
  writeFileSync(lock, "");
  setAge(lock, 0);
  const young = runAuto(f);
  assert.equal(young.status, 0, young.stderr);
  assert.equal(young.stdout, "");
  assert.equal(readState(f).status, "ok");
  assert.equal(readState(f).repos[1].status, "busy");
  rmSync(lock);
});

test("a throttle stamp written in the future does not disable automatic sync", (context) => {
  const f = fixture(context);
  advanceOrigin(f, "agent", "remote.txt", "v1\n");
  const stamp = join(stateDir(f), "auto-stamp");
  mkdirSync(stateDir(f), { recursive: true });
  const future = new Date(Date.now() + 24 * HOUR).toISOString();
  writeFileSync(stamp, JSON.stringify({ startedAt: future, finishedAt: future }));

  const result = runAuto(f, { AGENT_SYNC_AUTO_INTERVAL_SECONDS: "1800" });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(f.agent.local, "remote.txt"), "utf8"), "v1\n");
});

test("a recent stamp still throttles even with the future-stamp guard in place", (context) => {
  const f = fixture(context);
  advanceOrigin(f, "agent", "remote.txt", "v1\n");
  mkdirSync(stateDir(f), { recursive: true });
  const recent = new Date(Date.now() - MINUTE).toISOString();
  writeFileSync(join(stateDir(f), "auto-stamp"), JSON.stringify({ startedAt: recent, finishedAt: recent }));

  const result = runAuto(f, { AGENT_SYNC_AUTO_INTERVAL_SECONDS: "1800" });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(join(f.agent.local, "remote.txt")), false);
});

test("every problem line ends with the shared informational suffix", (context) => {
  const f = fixture(context);
  commitFile(f.agent.local, "local-ahead.txt", "ahead\n");
  advanceOrigin(f, "manager", "README.md", "incoming conflict\n");
  writeFileSync(join(f.manager.local, "README.md"), "local conflicting edit\n");

  const result = runAuto(f);

  assert.equal(result.status, 0, result.stderr);
  const printed = lines(result.stdout);
  assert.equal(printed.length, 2);
  for (const line of printed) assert.ok(line.endsWith(SUFFIX), line);
});

test("a lock held by a process that cannot be signalled (EPERM) is reclaimed", (context) => {
  const lock = tempLock(context);
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, "pid"), `4242\n${new Date().toISOString()}\n`);

  acquireLock(lock, { probe: () => false });

  assert.equal(readLockHolder(lock).pid, process.pid);
  releaseLock(lock);
});

test("a live lock held by another user's process (real EPERM) is reclaimed", (context) => {
  if (process.getuid?.() === 0) context.skip("root can signal every pid");
  const lock = tempLock(context);
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, "pid"), `1\n${new Date().toISOString()}\n`);

  acquireLock(lock);

  assert.equal(readLockHolder(lock).pid, process.pid);
  releaseLock(lock);
});

test("a lock another run took while this one judged the old holder stale is put back", (context) => {
  const lock = tempLock(context);
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, "pid"), `4242\n${new Date(Date.now() - MINUTE).toISOString()}\n`);
  const winner = `9999\n${new Date().toISOString()}\n`;

  assert.throws(
    () =>
      acquireLock(lock, {
        // The other run replaces the stale lock between this run's check and its reclaim.
        probe: () => {
          writeFileSync(join(lock, "pid"), winner);
          return false;
        },
      }),
    (error) => error.code === "LOCK_HELD" && error.holder.pid === 9999,
  );

  assert.equal(readLockHolder(lock).pid, 9999);
});

test("a live lock older than two hours is reclaimed, a younger one is respected", (context) => {
  const young = tempLock(context);
  mkdirSync(young, { recursive: true });
  writeFileSync(join(young, "pid"), `${process.pid}\n${new Date(Date.now() - 10 * MINUTE).toISOString()}\n`);
  assert.throws(
    () => acquireLock(young),
    (error) => error.code === "LOCK_HELD" && error.holder.ageMs >= 10 * MINUTE,
  );

  const old = tempLock(context);
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, "pid"), `${process.pid}\n${new Date(Date.now() - 3 * HOUR).toISOString()}\n`);
  acquireLock(old);
  assert.equal(readLockHolder(old).pid, process.pid);
  releaseLock(old);
});

test("a lock with no pid is held while young and reclaimed once abandoned", (context) => {
  const lock = tempLock(context);
  mkdirSync(lock, { recursive: true });
  assert.throws(() => acquireLock(lock), (error) => error.code === "LOCK_HELD");

  setAge(lock, 60 * 1000);
  acquireLock(lock);
  assert.equal(readLockHolder(lock).pid, process.pid);
  releaseLock(lock);
});

test("--auto reports a live lock held for more than 45 minutes and stays silent before that", (context) => {
  const f = fixture(context);
  const holder = spawn("sleep", ["60"]);
  context.after(() => holder.kill());

  holdLock(f, holder.pid, 20 * MINUTE);
  const quiet = runAuto(f);
  assert.equal(quiet.status, 0, quiet.stderr);
  assert.equal(quiet.stdout, "");

  holdLock(f, holder.pid, 50 * MINUTE);
  const loud = runAuto(f);
  assert.equal(loud.status, 0, loud.stderr);
  const printed = lines(loud.stdout);
  assert.equal(printed.length, 1);
  assert.match(printed[0], new RegExp(`another agent-sync \\(pid ${holder.pid}\\) has held the lock for 50 minutes`));
  assert.ok(printed[0].endsWith(SUFFIX));
  assert.equal(readState(f).status, "blocked");
  assert.equal(existsSync(join(stateDir(f), "lock")), true, "a live holder's lock is never removed");
});

test("an hour-old stamp is outside the thirty-minute throttle", (context) => {
  const f = fixture(context);
  advanceOrigin(f, "agent", "remote.txt", "v1\n");
  mkdirSync(stateDir(f), { recursive: true });
  const old = new Date(Date.now() - HOUR).toISOString();
  writeFileSync(join(stateDir(f), "auto-stamp"), JSON.stringify({ startedAt: old, finishedAt: old }));

  const result = runAuto(f, { AGENT_SYNC_AUTO_INTERVAL_SECONDS: "1800" });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(f.agent.local, "remote.txt"), "utf8"), "v1\n");
});

// Another tool or a person can change a machine between two pulls.
test("--auto repairs a machine that drifted although no checkout moved", (context) => {
  const f = fixture(context);
  assert.equal(runAuto(f).stdout, "");
  assert.deepEqual(calls(f), ["doctor"]);
  assert.equal("repaired" in readState(f), false);

  rmSync(join(f.home, "AGENTS.md"));
  const repair = runAuto(f);
  assert.equal(repair.stdout, "");
  assert.deepEqual(calls(f), ["doctor", "setup", "doctor"]);
  assert.equal(readState(f).status, "ok");
  assert.match(readState(f).repaired, /doctor/);
  assert.equal(reconcileState(f).pending, null);
});

test("--auto reports drift that setup cannot repair on every run", (context) => {
  const f = fixture(context);
  rmSync(join(f.home, "AGENTS.md"));
  writeFileSync(join(f.home, "fail-setup"), "");
  for (let run = 0; run < 2; run += 1) {
    assert.match(runAuto(f).stdout, /^agent sync: reconciliation failed: .*setup broke/);
    assert.equal("repaired" in readState(f), false);
  }
});

test("--auto says when this machine's rules are not the pushed ones", (context) => {
  const f = fixture(context);
  commitFile(f.agent.local, "AGENTS.MD", "rules\n");
  git(f.agent.local, ["push", "origin", "main"]);
  mkdirSync(join(f.manager.local, "instructions"));
  assert.equal(runAuto(f).stdout, "");

  writeFileSync(join(f.agent.local, "AGENTS.MD"), "edited here\n");
  writeFileSync(join(f.manager.local, "instructions", "extra.md"), "new here\n");
  const printed = lines(runAuto(f).stdout);
  assert.equal(printed.length, 2);
  assert.match(printed[0], /agent has uncommitted rule changes \(AGENTS\.MD\)/);
  assert.match(printed[1], /manager has uncommitted rule changes \(instructions\/extra\.md\)/);
  assert.ok(printed.every((line) => line.endsWith(SUFFIX)));
});

test("--auto passes on what only a person can fix, without another setup", (context) => {
  const f = fixture(context);
  commitFile(f.agent.local, "scripts/rules-once.mjs", `if (process.argv[2] !== "--report") throw new Error("unexpected");
console.log("the shared rules load twice: /p/AGENTS.md imports them");
console.log("claude 9.9.9 loads the shared rules 2 times in /p, expected once");
`);
  git(f.agent.local, ["push", "origin", "main"]);
  for (let run = 0; run < 2; run += 1) {
    const printed = lines(runAuto(f).stdout);
    assert.equal(printed.length, 2);
    assert.match(printed[0], /^agent sync: the shared rules load twice: \/p\/AGENTS\.md imports them/);
    assert.match(printed[1], /^agent sync: claude 9\.9\.9 loads the shared rules 2 times/);
  }
  assert.deepEqual(calls(f), ["doctor", "doctor"]);
  assert.equal(reconcileState(f).pending, null);
});
