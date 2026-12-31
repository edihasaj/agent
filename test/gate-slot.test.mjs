import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const gateSlot = resolve("bin/gate-slot");

function setup(context) {
  const root = mkdtempSync(join(tmpdir(), "gate-slot-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, HOME: root, GATE_SLOT_DIR: join(root, "slots") };
  delete env.GATE_SLOTS;
  delete env.GATE_SLOT_HELD;
  return { root, env };
}

function start(env, args) {
  const child = spawn(gateSlot, args, { env, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const done = new Promise((resolveDone) => child.on("exit", (code) => resolveDone({ code, stderr })));
  return { child, done };
}

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

// A busy machine can need seconds to start a command, so wait for what it does.
async function waitFor(what, ready) {
  for (const end = Date.now() + 20_000; Date.now() < end; await sleep(50)) if (ready()) return;
  assert.fail(`no ${what} after 20 seconds`);
}
const content = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};
const slotIsBusy = (env) => /^1 of /.test(spawnSync(gateSlot, ["--status"], { env, encoding: "utf8" }).stdout);

// One span per run: "<name> <start ms> <end ms>".
const span = (log, name, seconds) => [
  "--slots", "1", "--label", name, "--",
  "/bin/sh", "-c", `s=$(perl -MTime::HiRes=time -e 'printf "%d", time*1000'); sleep ${seconds}; e=$(perl -MTime::HiRes=time -e 'printf "%d", time*1000'); echo "${name} $s $e" >> ${log}`,
];

test("runs at most the slot count at once and the second waits for the first", async (context) => {
  const { root, env } = setup(context);
  const log = join(root, "spans");
  const first = start(env, span(log, "first", 1.5));
  await waitFor("busy slot", () => slotIsBusy(env));
  const second = start(env, span(log, "second", 0.2));
  const [a, b] = await Promise.all([first.done, second.done]);
  assert.equal(a.code, 0, a.stderr);
  assert.equal(b.code, 0, b.stderr);
  const spans = Object.fromEntries(
    readFileSync(log, "utf8").trim().split("\n").map((line) => {
      const [name, from, to] = line.split(" ");
      return [name, { from: Number(from), to: Number(to) }];
    }),
  );
  assert.ok(spans.second.from >= spans.first.to, JSON.stringify(spans));
});

test("a killed holder frees its slot", async (context) => {
  const { root, env } = setup(context);
  const pidFile = join(root, "child.pid");
  const holder = start(env, ["--slots", "1", "--", "/bin/sh", "-c", `echo $$ > ${pidFile}; exec sleep 30`]);
  await waitFor("running command", () => content(pidFile).endsWith("\n"));
  holder.child.kill("SIGKILL");
  await holder.done;
  // The command outlives a SIGKILLed wrapper; only the slot is released.
  process.kill(Number(readFileSync(pidFile, "utf8")), "SIGTERM");
  const next = spawnSync(gateSlot, ["--slots", "1", "--", "/bin/echo", "ran"], { env, encoding: "utf8", timeout: 10_000 });
  assert.equal(next.status, 0, next.stderr);
  assert.equal(next.stdout.trim(), "ran");
});

test("a gate inside a slot runs directly instead of waiting for itself", (context) => {
  const { env } = setup(context);
  const nested = spawnSync(
    gateSlot,
    ["--slots", "1", "--", "/bin/sh", "-c", `"${gateSlot}" --slots 1 -- /bin/echo inner`],
    { env, encoding: "utf8", timeout: 10_000 },
  );
  assert.equal(nested.status, 0, nested.stderr);
  assert.equal(nested.stdout.trim(), "inner");
});

test("keeps the command's exit status and reports busy slots", async (context) => {
  const { root, env } = setup(context);
  const failed = spawnSync(gateSlot, ["--", "/bin/sh", "-c", "exit 7"], { env, encoding: "utf8" });
  assert.equal(failed.status, 7);
  mkdirSync(join(root, ".config", "gate-slots"), { recursive: true });
  writeFileSync(join(root, ".config", "gate-slots", "slots"), "3\n");
  const holder = start(env, ["--label", "wieldr gate", "--", "/bin/sleep", "30"]);
  await waitFor("busy slot", () => slotIsBusy(env));
  const status = spawnSync(gateSlot, ["--status"], { env, encoding: "utf8" });
  holder.child.kill("SIGTERM");
  const ended = await holder.done;
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, /^1 of 3 gate slots busy\n {2}slot 1: wieldr gate \(pid \d+, 0 min\)/u);
  assert.equal(ended.code, 143);
});

// Hold a slot with a raw flock, bypassing gate-slot, so no current holder
// writes metadata. Prints "ready" once the lock is held.
async function startRawLock(env, root) {
  const lock = join(root, "slots", "slot-1.lock");
  mkdirSync(join(root, "slots"), { recursive: true });
  const child = spawn("python3", ["-c",
    "import fcntl, sys, time; f = open(sys.argv[1], 'w'); fcntl.flock(f, fcntl.LOCK_EX); print('ready', flush=True); time.sleep(30)",
    lock], { env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  const done = new Promise((resolveDone) => child.on("close", resolveDone));
  try {
    await waitFor("raw lock", () => stdout.includes("ready"));
    return { child, done };
  } catch (error) {
    await stopChild(child, done);
    throw error;
  }
}

async function stopChild(child, done) {
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  await done;
}

test("status does not attribute stale metadata to a raw lock holder", async (context) => {
  const { root, env } = setup(context);
  const metaPath = join(root, "slots", "slot-1.json");
  // An earlier gate-slot holder leaves its metadata behind when it exits.
  const ready = join(root, "ready");
  const earlier = start(env, ["--slots", "1", "--label", "stale-mock-gate", "--",
    "/bin/sh", "-c", 'echo ready > "$1"; exec sleep 30', "fixture", ready]);
  try {
    await waitFor("earlier command", () => content(ready).trim() === "ready");
    assert.equal(JSON.parse(content(metaPath)).label, "stale-mock-gate");
  } finally {
    await stopChild(earlier.child, earlier.done);
  }

  // A different holder takes the slot with a raw flock and writes no
  // metadata, while the stale metadata's PID is a currently alive process.
  const raw = await startRawLock(env, root);
  try {
    const started = Date.now() / 1000 - 3600;
    writeFileSync(metaPath, JSON.stringify({ pid: process.pid, label: "stale-mock-gate", cwd: root, started }));
    utimesSync(metaPath, started, started);
    const status = spawnSync(gateSlot, ["--slots", "1", "--status"], { env, encoding: "utf8" });
    assert.equal(status.status, 0, status.stderr);
    assert.match(status.stdout, /^1 of 1 gate slots busy\n/u);
    assert.match(status.stdout, /owner unavailable/u);
    assert.doesNotMatch(status.stdout, /stale-mock-gate/u);
    assert.doesNotMatch(status.stdout, /\(pid /u);
    assert.doesNotMatch(status.stdout, /\d+ min/u);
  } finally {
    await stopChild(raw.child, raw.done);
  }
});

test("status reports owner unavailable for malformed metadata on a locked slot", async (context) => {
  const { root, env } = setup(context);
  const raw = await startRawLock(env, root);
  try {
    writeFileSync(join(root, "slots", "slot-1.json"), "{not json");
    const status = spawnSync(gateSlot, ["--slots", "1", "--status"], { env, encoding: "utf8" });
    assert.equal(status.status, 0, status.stderr);
    assert.match(status.stdout, /^1 of 1 gate slots busy\n/u);
    assert.match(status.stdout, /owner unavailable/u);
    assert.doesNotMatch(status.stdout, /not json/u);
    assert.doesNotMatch(status.stdout, /\(pid /u);
    assert.doesNotMatch(status.stdout, /\d+ min/u);
  } finally {
    await stopChild(raw.child, raw.done);
  }
});

test("status ignores damaged live labels and still counts the holder", async (context) => {
  const { root, env } = setup(context);
  const path = join(root, "slots", "slot-1.json");
  const job = start(env, ["--slots", "1", "--label", "active\ntest", "--", "/bin/sleep", "30"]);
  try {
    await waitFor("published label", () => content(path).includes("active"));
    const active = spawnSync(gateSlot, ["--slots", "1", "--status"], { env, encoding: "utf8" });
    assert.match(active.stdout, /slot 1: active test \(pid /u);
    const info = JSON.parse(content(path));
    for (const bad of ["{not json", "[]", JSON.stringify({ ...info, started: "wrong" }),
      JSON.stringify({ ...info, pid: false }), JSON.stringify({ ...info, label: "two\nlines" })]) {
      writeFileSync(path, bad);
      const status = spawnSync(gateSlot, ["--slots", "1", "--status"], { env, encoding: "utf8" });
      assert.equal(status.status, 0, status.stderr);
      assert.match(status.stdout, /^1 of 1 gate slots busy\n  slot 1: in use \(owner unavailable\)\n$/u);
    }
  } finally {
    await stopChild(job.child, job.done);
  }
});

test("runs from a working directory that was deleted", (context) => {
  const { root, env } = setup(context);
  const result = spawnSync("/bin/sh", ["-c",
    `mkdir "${root}/gone" && cd "${root}/gone" && rmdir "${root}/gone" && exec "${gateSlot}" --slots 1 -- /usr/bin/true`],
    { env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /FileNotFoundError/);
});
