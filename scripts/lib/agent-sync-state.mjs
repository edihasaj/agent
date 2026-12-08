import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const DEFAULT_INTERVAL_MS = 30 * 60 * 1000;
export const PROBLEM_SUFFIX = " (informational: do not stash, reset or discard anything to clear this)";

// Every line an agent reads at session start carries the same warning, so no
// agent "fixes" someone else's in-progress work to make the line go away.
export function problemLine(text) {
  return `agent sync: ${text}${PROBLEM_SUFFIX}`;
}

export function writeJsonFile(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}`;
  writeFileSync(temporary, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
}

export function readJsonFile(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function secondsFromEnvironment(raw, fallbackSeconds) {
  if (raw === undefined || raw === "") return fallbackSeconds;
  const seconds = Number.parseFloat(raw);
  if (!Number.isFinite(seconds) || seconds < 0) return fallbackSeconds;
  return seconds;
}

export function autoIntervalMs(environment) {
  return secondsFromEnvironment(environment.AGENT_SYNC_AUTO_INTERVAL_SECONDS, DEFAULT_INTERVAL_MS / 1000) * 1000;
}

export function timeoutMs(environment, name, fallbackSeconds) {
  return secondsFromEnvironment(environment[name], fallbackSeconds) * 1000;
}

// A stamp written in the future (clock change, copied home) must not disable
// automatic sync forever, so only a non-negative age counts as throttled.
export function isThrottled(stampPath, intervalMs, now = Date.now()) {
  if (intervalMs <= 0) return false;
  const stamp = readJsonFile(stampPath);
  if (!stamp) return false;
  const startedMs = Date.parse(stamp.startedAt || "") || 0;
  const finishedMs = Date.parse(stamp.finishedAt || "") || 0;
  const latestMs = Math.max(startedMs, finishedMs);
  const ageMs = now - latestMs;
  return latestMs > 0 && ageMs >= 0 && ageMs < intervalMs;
}

// Reconciliation record: the HEAD each checkout last reconciled successfully,
// one pending failure for the shared setup run, and when each repository's
// fetches began failing in a row.
export function emptyReconcileState() {
  return { version: 1, repos: {}, pending: null, fetchFailures: {} };
}

export function readReconcileState(path) {
  const data = readJsonFile(path);
  if (!data || typeof data !== "object") return emptyReconcileState();
  return {
    ...emptyReconcileState(),
    ...data,
    repos: data.repos && typeof data.repos === "object" ? data.repos : {},
    fetchFailures: data.fetchFailures && typeof data.fetchFailures === "object" ? data.fetchFailures : {},
  };
}

export function writeReconcileState(path, state) {
  writeJsonFile(path, state);
}
