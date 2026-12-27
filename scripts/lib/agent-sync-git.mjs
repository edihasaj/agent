import { spawnSync } from "node:child_process";
import { lstatSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

// A fetch on a captive or half-dead network can hang; give up and try again
// at the next session instead of holding the lock.
export const FETCH_TIMEOUT_MS = 60 * 1000;

export function sanitizeCredentials(text) {
  return String(text || "").replace(/(https?:\/\/)([^@\s/]+)@/gi, "$1***@");
}

export function lastLine(text) {
  return sanitizeCredentials(String(text || "").split("\n").filter(Boolean).at(-1) || "");
}

// git's wrapped failures end with generic advice ("...the repository exists."),
// so prefer the line that names the cause.
export function failureLine(text) {
  const lines = String(text || "").split("\n").map((line) => line.trim()).filter(Boolean);
  const line = lines.find((item) => isNetworkError(item)) || lines.find((item) => /^(fatal|error):/i.test(item)) || lines.at(-1);
  return sanitizeCredentials(line || "");
}

export function isNetworkError(detail) {
  const patterns = [
    /could not resolve host/i,
    /failed to connect/i,
    /connection timed out/i,
    /operation timed out/i,
    /network is unreachable/i,
    /temporary failure in name resolution/i,
    /name or service not known/i,
    /connection reset by peer/i,
    /ssh: connect to host/i,
  ];
  return patterns.some((pattern) => pattern.test(detail));
}

// Both checkouts belong to the machine's own GitHub login. A token exported by a
// session for another account would override it in gh's credential helper, and
// GitHub reports the private checkout as "not found".
export function withoutInheritedGitHubToken(environment) {
  const { GH_TOKEN, GITHUB_TOKEN, ...rest } = environment;
  return rest;
}

// Automatic sync runs unattended. Git must fail fast instead of asking for a
// password on a terminal nobody is watching, and status calls must never take
// index.lock away from another agent's `git add`.
export function autoGitEnvironment(environment) {
  return {
    ...environment,
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
    GIT_SSH_COMMAND: environment.GIT_SSH_COMMAND || "ssh -o BatchMode=yes",
    GIT_OPTIONAL_LOCKS: "0",
  };
}

export function gitResult(root, args, environment, timeoutMs) {
  const result = spawnSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    env: environment,
    ...(timeoutMs ? { timeout: timeoutMs } : {}),
  });
  if (result.error) {
    return { ok: false, output: result.error.message, raw: "", timedOut: result.error.code === "ETIMEDOUT" };
  }
  if (result.status !== 0) {
    return { ok: false, output: (result.stderr || result.stdout || `exit ${result.status}`).trim(), raw: "" };
  }
  return { ok: true, output: (result.stdout || "").trim(), raw: result.stdout || "" };
}

function git(root, args, environment) {
  const result = gitResult(root, args, environment, FETCH_TIMEOUT_MS);
  if (!result.ok) throw new Error(lastLine(result.output) || `git ${args[0]} failed`);
  return result;
}

export function readHead(root, environment) {
  const result = gitResult(root, ["rev-parse", "HEAD"], environment, FETCH_TIMEOUT_MS);
  return result.ok ? result.output : null;
}

export function formatPaths(paths) {
  // A file name may contain a newline; keep every problem on one line.
  const shown = paths.slice(0, 3).map((path) => path.replace(/[\u0000-\u001f]/g, "?")).join(", ");
  return paths.length > 3 ? `${shown} (+${paths.length - 3} more)` : shown;
}

export function formatMergeBlockReason(output) {
  const clean = sanitizeCredentials(output);
  const files = clean
    .split("\n")
    .filter((line) => line.startsWith("\t"))
    .map((line) => line.trim())
    .filter(Boolean);
  if (files.length > 0) {
    const preview = formatPaths(files);
    if (/untracked working tree files/i.test(clean)) return `untracked files ${preview}`;
    return `local changes to ${preview}`;
  }
  return clean.split("\n").filter(Boolean).at(-1) || "merge refused";
}

// Paths that the fast-forward would create, overwrite or delete. Uses
// --no-renames so a rename shows as delete plus add, both checked below.
export function incomingPaths(root, ref, environment) {
  const result = gitResult(root, ["diff", "--name-only", "-z", "--no-renames", "HEAD", ref], environment, FETCH_TIMEOUT_MS);
  if (!result.ok) throw new Error(lastLine(result.output) || "cannot list incoming paths");
  return result.raw.split("\0").filter(Boolean);
}

function headTree(root, environment) {
  const result = git(root, ["ls-tree", "-r", "-z", "--name-only", "HEAD"], environment);
  return new Set(result.raw.split("\0").filter(Boolean));
}

// `git status` has no --pathspec-from-file, so paths go on the command line in
// bounded chunks. --literal-pathspecs makes every path match exactly, so a name
// with glob characters or a leading colon cannot widen the match.
const STATUS_CHUNK_SIZE = 200;

function statusChunk(root, chunk, environment) {
  const result = spawnSync(
    "git",
    [
      "--literal-pathspecs",
      "-C",
      root,
      "status",
      "--porcelain",
      "-z",
      "--ignored",
      "--untracked-files=all",
      "--",
      ...chunk,
    ],
    { encoding: "utf8", env: environment, timeout: FETCH_TIMEOUT_MS },
  );
  if (result.error || result.status !== 0) {
    throw new Error(lastLine(result.error?.message || result.stderr || result.stdout) || "git status failed");
  }
  const records = (result.stdout || "").split("\0");
  const entries = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (record.length < 4) continue;
    const code = record.slice(0, 2);
    if (code[0] === "R" || code[0] === "C") index += 1; // the original path follows
    entries.push({ code, path: record.slice(3), untracked: code === "??" || code === "!!" });
  }
  return entries;
}

function statusEntries(root, paths, environment) {
  const entries = [];
  for (let offset = 0; offset < paths.length; offset += STATUS_CHUNK_SIZE) {
    entries.push(...statusChunk(root, paths.slice(offset, offset + STATUS_CHUNK_SIZE), environment));
  }
  return entries;
}

// Local changes and new files among the given paths; ignored files do not count.
export function uncommittedPaths(root, paths, environment) {
  return statusEntries(root, paths, environment).filter((entry) => entry.code !== "!!").map((entry) => entry.path);
}

function entryOnDisk(path) {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

// True only when the directory lists exactly this name. On a case-insensitive
// disk `lstat("Readme.md")` also succeeds for README.md, which would turn an
// upstream case-only rename into a conflict that never clears.
function existsWithExactName(path) {
  if (!entryOnDisk(path)) return false;
  try {
    return readdirSync(dirname(path)).includes(basename(path));
  } catch {
    return true;
  }
}

// A local non-directory sitting where the incoming path needs a directory.
// Git deletes an ignored file in that position without saying so.
function blockingParent(root, path, inHead) {
  const parts = path.split("/");
  for (let depth = 1; depth < parts.length; depth += 1) {
    const parent = parts.slice(0, depth).join("/");
    const entry = entryOnDisk(join(root, parent));
    if (!entry) return null;
    if (!entry.isDirectory()) return inHead.has(parent) ? null : parent;
  }
  return null;
}

// Conflicts that git's own fast-forward check would miss. Git does not treat a
// file removed with plain rm, a file moved with plain mv, or an ignored file
// whose path upstream starts tracking as a local change, so it would resurrect
// or overwrite them without complaint.
export function findIncomingConflicts(root, ref, environment) {
  const paths = incomingPaths(root, ref, environment);
  if (paths.length === 0) return [];
  const conflicts = new Map();
  for (const entry of statusEntries(root, paths, environment)) {
    conflicts.set(entry.path, { path: entry.path, untracked: entry.untracked });
  }
  const inHead = headTree(root, environment);
  for (const path of paths) {
    if (inHead.has(path) || conflicts.has(path)) continue;
    const parent = blockingParent(root, path, inHead);
    if (parent) conflicts.set(parent, { path: parent, untracked: true });
    else if (existsWithExactName(join(root, path))) conflicts.set(path, { path, untracked: true });
  }
  return [...conflicts.values()];
}

export function describeConflicts(conflicts) {
  const tracked = conflicts.filter((item) => !item.untracked).map((item) => item.path);
  const untracked = conflicts.filter((item) => item.untracked).map((item) => item.path);
  const parts = [];
  if (tracked.length > 0) parts.push(`local changes to ${formatPaths(tracked)}`);
  if (untracked.length > 0) parts.push(`untracked or ignored files ${formatPaths(untracked)}`);
  return parts.join("; ");
}

// Another git command holds index.lock for a moment; an old one was left
// behind by a crash or a killed command and needs a person to look at it.
export function indexLockAge(root, environment, now = Date.now()) {
  const dir = gitResult(root, ["rev-parse", "--git-dir"], environment, FETCH_TIMEOUT_MS);
  if (!dir.ok) return null;
  const path = join(resolve(root, dir.output), "index.lock");
  try {
    return { path, ageMs: now - lstatSync(path).mtimeMs };
  } catch {
    return null;
  }
}
