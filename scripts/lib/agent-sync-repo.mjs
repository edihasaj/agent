import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  FETCH_TIMEOUT_MS,
  describeConflicts,
  findIncomingConflicts,
  formatMergeBlockReason,
  gitResult,
  failureLine,
  indexLockAge,
  isNetworkError,
  sanitizeCredentials,
} from "./agent-sync-git.mjs";
import { problemLine } from "./agent-sync-state.mjs";

const OFFLINE_NOTICE_MS = 24 * 60 * 60 * 1000;
const STALE_INDEX_LOCK_MS = 10 * 60 * 1000;

function minutesText(ms) {
  return `${Math.round(ms / 60000)} minutes`;
}

// Records when this repository's fetches began failing in a row. Returns the
// start of the streak, or null once a fetch succeeds again.
function trackFetchFailure(state, root, detail, nowMs) {
  const previous = state.fetchFailures[root];
  const since = previous?.since || new Date(nowMs).toISOString();
  state.fetchFailures[root] = { since, lastError: detail };
  return since;
}

function fetchFailureNotice(root, since, detail, nowMs) {
  const sinceMs = Date.parse(since);
  if (!Number.isFinite(sinceMs) || nowMs - sinceMs <= OFFLINE_NOTICE_MS) return null;
  const hours = Math.floor((nowMs - sinceMs) / 3600000);
  return problemLine(`${root} has failed to fetch origin for ${hours} hours; last error: ${detail}`);
}

function classifyFetchFailure(state, root, fetched, nowMs) {
  const detail = failureLine(fetched.output) || "fetch failed";
  const since = trackFetchFailure(state, root, detail, nowMs);
  const notice = fetchFailureNotice(root, since, detail, nowMs);
  const offline = fetched.timedOut || isNetworkError(fetched.output);
  const problems = notice ? [notice] : [];
  if (offline) return { result: { root, status: "offline", reason: "network unavailable" }, problems };
  problems.unshift(problemLine(`${root} fetch failed: ${detail}`));
  return { result: { root, status: "blocked", reason: detail }, problems };
}

function blocked(root, reason, problems = []) {
  return { result: { root, status: "blocked", reason }, problems, merged: false };
}

// Syncs one checkout: fetch, then a fast-forward only when no local state could
// be lost. Never stashes, resets, checks out or cleans.
export function syncRepository({ root, environment, inspectRepo, state, nowMs }) {
  if (!existsSync(join(root, ".git"))) {
    return blocked(root, "not a Git checkout", [problemLine(`${root} is not a Git checkout`)]);
  }

  const fetched = gitResult(root, ["fetch", "--prune", "origin"], environment, FETCH_TIMEOUT_MS);
  if (!fetched.ok) {
    const { result, problems } = classifyFetchFailure(state, root, fetched, nowMs);
    return { result, problems, merged: false };
  }
  delete state.fetchFailures[root];

  let repo;
  try {
    repo = inspectRepo(root, environment, false);
  } catch (error) {
    return blocked(root, sanitizeCredentials(error.message), [
      problemLine(`${root} inspection failed: ${sanitizeCredentials(error.message)}`),
    ]);
  }

  if (repo.branch !== repo.expected) {
    const reason = `on branch ${repo.branch || "detached"} (expected ${repo.expected})`;
    return { result: { ...repo, status: "blocked", reason }, problems: [problemLine(`${root} is ${reason}; left untouched`)], merged: false };
  }
  if (repo.ahead > 0 && repo.behind > 0) {
    const reason = `diverged from origin/${repo.expected} (${repo.ahead} ahead, ${repo.behind} behind)`;
    return { result: { ...repo, status: "blocked", reason }, problems: [problemLine(`${root} has ${reason}; left untouched`)], merged: false };
  }
  if (repo.ahead > 0) {
    const reason = `${repo.ahead} unpushed commit(s) on ${repo.branch}`;
    return { result: { ...repo, status: "blocked", reason }, problems: [problemLine(`${root} has ${reason}; left untouched`)], merged: false };
  }
  if (repo.behind === 0) return { result: { ...repo, status: "up-to-date" }, problems: [], merged: false };

  const lock = indexLockAge(root, environment, nowMs);
  if (lock && lock.ageMs > STALE_INDEX_LOCK_MS) {
    const reason = `stale index.lock at ${lock.path} (looks abandoned, ${minutesText(lock.ageMs)} old)`;
    return {
      result: { ...repo, status: "blocked", reason },
      problems: [problemLine(`${root} has a ${reason}; nothing was merged`)],
      merged: false,
    };
  }
  if (lock) {
    return { result: { ...repo, status: "busy", reason: "another git command was running" }, problems: [], merged: false };
  }

  const plural = repo.behind === 1 ? "" : "s";
  const ref = `origin/${repo.expected}`;
  let conflicts;
  try {
    conflicts = findIncomingConflicts(root, ref, environment);
  } catch (error) {
    const reason = `cannot check incoming paths: ${sanitizeCredentials(error.message)}`;
    return blocked(root, reason, [problemLine(`${root} is ${repo.behind} commit${plural} behind; ${reason}`)]);
  }
  if (conflicts.length > 0) {
    const reason = describeConflicts(conflicts);
    return {
      result: { ...repo, status: "blocked", reason },
      problems: [problemLine(`${root} is ${repo.behind} commit${plural} behind and cannot fast-forward: ${reason}`)],
      merged: false,
    };
  }

  // No timeout here: killing a merge part-way would leave a half-updated tree.
  const merged = gitResult(root, ["merge", "--ff-only", "--no-autostash", ref], environment);
  if (merged.ok) {
    try {
      const after = inspectRepo(root, environment, false);
      return { result: { ...after, status: "updated" }, problems: [], merged: true };
    } catch (error) {
      const detail = sanitizeCredentials(error.message);
      return { result: { root, status: "blocked", reason: detail }, problems: [problemLine(`${root} updated but could not be inspected: ${detail}`)], merged: true };
    }
  }
  if (/index\.lock/.test(merged.output)) {
    return { result: { ...repo, status: "busy", reason: "another git command was running" }, problems: [], merged: false };
  }
  const reason = formatMergeBlockReason(merged.output);
  return {
    result: { ...repo, status: "blocked", reason },
    problems: [problemLine(`${root} is ${repo.behind} commit${plural} behind and cannot fast-forward: ${reason}`)],
    merged: false,
  };
}
