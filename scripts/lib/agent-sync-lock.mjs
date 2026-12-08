import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

// The lock is a directory so mkdir is the atomic test-and-set. Inside it, the
// `pid` file holds the owner's pid and start time, one per line.
const STALE_LOCK_MS = 2 * 60 * 60 * 1000;
const EMPTY_LOCK_GRACE_MS = 5 * 1000;
const ACQUIRE_ATTEMPTS = 3;

// A pid that cannot be signalled (ESRCH, or EPERM after pid reuse) is not ours
// to wait for: only a successful signal counts as a live holder.
function defaultProbe(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function readLockHolder(path, now = Date.now()) {
  let stat;
  try {
    stat = statSync(path);
  } catch {
    return null;
  }
  let lines = [];
  try {
    lines = readFileSync(join(path, "pid"), "utf8").split("\n");
  } catch {
    lines = [];
  }
  const pid = Number.parseInt(lines[0] || "", 10);
  const startedMs = Date.parse(lines[1] || "") || stat.mtimeMs;
  return {
    pid: Number.isInteger(pid) && pid > 0 ? pid : 0,
    startedMs,
    ageMs: now - startedMs,
    mtimeAgeMs: now - stat.mtimeMs,
  };
}

function isStale(holder, probe) {
  if (holder.pid) return !(probe(holder.pid) && holder.ageMs <= STALE_LOCK_MS);
  // A lock with no readable pid is either being created right now or was
  // abandoned mid-write. Only the first case is young.
  return holder.mtimeAgeMs >= EMPTY_LOCK_GRACE_MS;
}

// Two runs can judge the same lock stale at the same moment. The slower one
// would then move aside the lock the faster one has just taken, so check what
// was actually moved: if it is not the stale holder, put it back.
function reclaim(path, stale) {
  const aside = `${path}.stale-${process.pid}-${Date.now()}`;
  try {
    renameSync(path, aside);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return;
  }
  const moved = readLockHolder(aside);
  if (moved && (moved.pid !== stale.pid || moved.startedMs !== stale.startedMs)) {
    try {
      renameSync(aside, path);
    } catch {
      // A third run took the path in between; the moved lock cannot return.
    }
    throw heldError(moved);
  }
  rmSync(aside, { recursive: true, force: true });
}

function heldError(holder) {
  const error = new Error(
    holder.pid ? `agent-sync already running as pid ${holder.pid}` : "agent-sync lock is being created",
  );
  error.code = "LOCK_HELD";
  error.holder = holder;
  return error;
}

function writePid(path, now) {
  const temporary = join(path, `pid.tmp-${process.pid}`);
  writeFileSync(temporary, `${process.pid}\n${new Date(now()).toISOString()}\n`, { mode: 0o600 });
  renameSync(temporary, join(path, "pid"));
}

export function acquireLock(path, options = {}) {
  const probe = options.probe || defaultProbe;
  const now = options.now || Date.now;
  mkdirSync(dirname(path), { recursive: true });
  for (let attempt = 0; attempt < ACQUIRE_ATTEMPTS; attempt += 1) {
    try {
      mkdirSync(path);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const holder = readLockHolder(path, now());
      if (holder && !isStale(holder, probe)) throw heldError(holder);
      if (holder) reclaim(path, holder);
      continue;
    }
    writePid(path, now);
    return;
  }
  throw new Error(`could not take the agent-sync lock: ${path}`);
}

// Remove the lock only while it is still ours. A run that outlived the stale
// limit may find that another run has reclaimed it, and must leave that alone.
export function releaseLock(path) {
  const holder = readLockHolder(path);
  if (holder && holder.pid && holder.pid !== process.pid) return;
  rmSync(path, { recursive: true, force: true });
}
