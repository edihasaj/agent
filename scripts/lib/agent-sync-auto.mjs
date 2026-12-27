import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { acquireLock, releaseLock } from "./agent-sync-lock.mjs";
import { autoGitEnvironment, formatPaths, readHead, sanitizeCredentials, uncommittedPaths } from "./agent-sync-git.mjs";
import { syncRepository } from "./agent-sync-repo.mjs";
import {
  autoIntervalMs,
  isThrottled,
  problemLine,
  readReconcileState,
  timeoutMs,
  writeJsonFile,
  writeReconcileState,
} from "./agent-sync-state.mjs";

const LONG_LOCK_MS = 45 * 60 * 1000;
const SETUP_TIMEOUT_SECONDS = 20 * 60;
const DOCTOR_TIMEOUT_SECONDS = 5 * 60;

function durationText(ms) {
  const seconds = Math.round(ms / 1000);
  if (seconds < 120) return `${seconds} second${seconds === 1 ? "" : "s"}`;
  return `${Math.round(seconds / 60)} minutes`;
}

// A timed-out step is named as such, so the problem line says what stalled.
function stepError(error, label, ms) {
  if (error.timedOut) return new Error(`${label} timed out after ${durationText(ms)}`);
  return error;
}

function runReconcile({ setupState, agentRoot, run, setupArgs, environment, timeouts }) {
  const platform = setupState.platform || process.platform;
  const setup = platform === "darwin" ? "setup-macos.sh" : platform === "linux" ? "setup-linux.sh" : null;
  if (!setup) throw new Error(`automatic setup unsupported on platform: ${platform}`);
  try {
    run(resolve(agentRoot, "scripts", setup), setupArgs(setupState), { env: environment, timeout: timeouts.setupMs });
  } catch (error) {
    throw stepError(error, "setup", timeouts.setupMs);
  }
  runDoctor({ agentRoot, run, environment, timeouts });
}

function runDoctor({ agentRoot, run, environment, timeouts }) {
  try {
    run(process.execPath, [resolve(agentRoot, "scripts", "agent-cli.mjs"), "doctor", "--quiet"], {
      env: environment,
      timeout: timeouts.doctorMs,
    });
  } catch (error) {
    throw stepError(error, "doctor", timeouts.doctorMs);
  }
}

// Something else than a pull can change this machine: another tool, a person, an
// update. Returns what no longer matches, so that setup can put it back.
function findDrift(options) {
  try {
    runDoctor(options);
    return null;
  } catch (error) {
    return sanitizeCredentials(error.message);
  }
}

// The rules are the same on every machine only if each one uses what is pushed.
function unpublishedRules(roots, environment) {
  return roots.filter((root) => existsSync(join(root, ".git"))).flatMap((root) => {
    const paths = uncommittedPaths(root, ["AGENTS.MD", "instructions"], environment);
    return paths.length === 0 ? [] : [problemLine(
      `${root} has uncommitted rule changes (${formatPaths(paths)}); other machines do not have them until they are pushed`,
    )];
  });
}

// What only a person can fix, and what the CLIs load after an update: a new
// version may read one more place.
function reportRules({ agentRoot, run, environment, timeouts }) {
  const script = resolve(agentRoot, "scripts", "rules-once.mjs");
  if (!existsSync(script)) return [];
  try {
    const report = run(process.execPath, [script, "--report"], { env: environment, timeout: timeouts.doctorMs });
    return report.split("\n").filter(Boolean).map((line) => problemLine(sanitizeCredentials(line)));
  } catch (error) {
    return [problemLine(sanitizeCredentials(stepError(error, "rules check", timeouts.doctorMs).message))];
  }
}

// Setup and doctor run when a checkout moved, when an earlier run failed and has
// not been retried successfully yet, or when doctor finds that something drifted.
function reconcileNeeded(reconcile, heads, anyUpdated) {
  if (reconcile.pending || anyUpdated) return true;
  return heads.some(({ root, head }) => head && reconcile.repos[root] && reconcile.repos[root].commit !== head);
}

// A checkout with no record yet is treated as reconciled: the installer ran
// setup on it. Records are written only after the shared setup succeeds.
function recordHeads(reconcile, heads, reconciledAt, { onlyMissing }) {
  for (const { root, head } of heads) {
    if (!head) continue;
    if (onlyMissing && reconcile.repos[root]) continue;
    reconcile.repos[root] = { commit: head, reconciledAt };
  }
}

function recordProblem(statePath, line) {
  const now = new Date().toISOString();
  writeJsonFile(statePath, {
    version: 1,
    status: "blocked",
    trigger: "auto",
    startedAt: now,
    finishedAt: now,
    error: line,
    problems: [line],
    repos: [],
  });
  process.stdout.write(`${line}\n`);
}

function reportLockProblem(error, statePath) {
  if (error.code === "LOCK_HELD") {
    const holder = error.holder;
    if (!holder || holder.ageMs <= LONG_LOCK_MS) return;
    const minutes = Math.round(holder.ageMs / 60000);
    const pid = holder.pid ? ` (pid ${holder.pid})` : "";
    recordProblem(statePath, problemLine(`another agent-sync${pid} has held the lock for ${minutes} minutes; it may be stuck`));
    return;
  }
  recordProblem(statePath, problemLine(`could not take the agent-sync lock: ${sanitizeCredentials(error.message)}`));
}

function autoPaths(environment, userHome) {
  const stateDir = join(userHome, ".local", "state", "agent-sync");
  return {
    stampPath: resolve(environment.AGENT_SYNC_STAMP || join(stateDir, "auto-stamp")),
    reconcilePath: resolve(environment.AGENT_SYNC_RECONCILE_STATE || join(stateDir, "reconcile.json")),
  };
}

function performSync(context, reconcilePath, syncEnvironment) {
  const { agentRoot, managerRoot, setupState, inspectRepo, run, setupArgs, environment } = context;
  const reconcile = readReconcileState(reconcilePath);
  const roots = [agentRoot];
  if (!setupState.publicOnly && existsSync(managerRoot)) roots.push(managerRoot);

  const repoResults = [];
  const problems = [];
  let anyUpdated = false;
  for (const root of roots) {
    const outcome = syncRepository({ root, environment: syncEnvironment, inspectRepo, state: reconcile, nowMs: Date.now() });
    repoResults.push(outcome.result);
    problems.push(...outcome.problems);
    anyUpdated = anyUpdated || outcome.merged;
  }

  const heads = roots.map((root) => ({
    root,
    head: existsSync(join(root, ".git")) ? readHead(root, syncEnvironment) : null,
  }));
  const reconciledAt = new Date().toISOString();
  const step = {
    agentRoot,
    run,
    environment: syncEnvironment,
    timeouts: {
      setupMs: timeoutMs(environment, "AGENT_SYNC_SETUP_TIMEOUT_SECONDS", SETUP_TIMEOUT_SECONDS),
      doctorMs: timeoutMs(environment, "AGENT_SYNC_DOCTOR_TIMEOUT_SECONDS", DOCTOR_TIMEOUT_SECONDS),
    },
  };
  const moved = reconcileNeeded(reconcile, heads, anyUpdated);
  const drift = moved ? null : findDrift(step);
  if (moved || drift) {
    const startedAt = new Date().toISOString();
    // Recorded before setup runs, so a run killed mid-setup is retried next time.
    reconcile.pending = { startedAt, error: null };
    writeReconcileState(reconcilePath, reconcile);
    try {
      runReconcile({ setupState, setupArgs, ...step });
      reconcile.pending = null;
      recordHeads(reconcile, heads, reconciledAt, { onlyMissing: false });
    } catch (error) {
      const detail = sanitizeCredentials(error.message);
      reconcile.pending = { startedAt, failedAt: new Date().toISOString(), error: detail };
      problems.push(problemLine(`reconciliation failed: ${detail}`));
    }
  } else {
    recordHeads(reconcile, heads, reconciledAt, { onlyMissing: true });
  }
  writeReconcileState(reconcilePath, reconcile);
  if (!reconcile.pending) problems.push(...reportRules(step));
  problems.push(...unpublishedRules(roots, syncEnvironment));
  return { repoResults, problems, anyUpdated, repaired: reconcile.pending ? null : drift };
}

export function runAutoSync(context) {
  const { environment, userHome, statePath, lockPath } = context;
  if (environment.AGENT_SYNC_AUTO === "0") return 0;
  if (environment.ROUTED_WORKER === "1") return 0;

  const { stampPath, reconcilePath } = autoPaths(environment, userHome);
  if (isThrottled(stampPath, autoIntervalMs(environment))) return 0;

  try {
    acquireLock(lockPath);
  } catch (error) {
    reportLockProblem(error, statePath);
    return 0;
  }

  const startedAt = new Date().toISOString();
  const syncEnvironment = {
    ...environment,
    ...autoGitEnvironment(environment),
    AGENT_DOCTOR_SKIP_HOOK: "1",
    AGENT_SYNC_ACTIVE: "1",
  };

  try {
    writeJsonFile(stampPath, { startedAt, finishedAt: null });
    let outcome;
    try {
      outcome = performSync(context, reconcilePath, syncEnvironment);
    } catch (error) {
      // Nothing may escape without a record: the next session must see why.
      outcome = {
        repoResults: [],
        problems: [problemLine(`sync stopped: ${sanitizeCredentials(error.message)}`)],
        anyUpdated: false,
      };
    }
    const { repoResults, problems, anyUpdated, repaired } = outcome;
    const finishedAt = new Date().toISOString();
    const offline = repoResults.some((item) => item.status === "offline");
    const status = problems.length > 0 ? "blocked" : offline && !anyUpdated ? "offline" : "ok";

    writeJsonFile(statePath, {
      version: 1,
      status,
      trigger: "auto",
      startedAt,
      finishedAt,
      ...(problems.length > 0 ? { error: problems.join("; "), problems } : { problems: [] }),
      ...(repaired ? { repaired } : {}),
      repos: repoResults.map(({ root, branch, commit, dirty, ahead, behind, status: repoStatus, reason }) => ({
        root,
        ...(branch !== undefined ? { branch } : {}),
        ...(commit !== undefined ? { commit } : {}),
        ...(dirty !== undefined ? { dirty } : {}),
        ...(ahead !== undefined ? { ahead } : {}),
        ...(behind !== undefined ? { behind } : {}),
        status: repoStatus,
        ...(reason ? { reason } : {}),
      })),
    });
    writeJsonFile(stampPath, { startedAt, finishedAt });

    if (problems.length > 0) process.stdout.write(`${problems.join("\n")}\n`);
    return 0;
  } finally {
    releaseLock(lockPath);
  }
}
