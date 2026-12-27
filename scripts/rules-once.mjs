#!/usr/bin/env node
// The shared rules must reach every session exactly once. Links into each CLI's
// own folder are the job of sync-agent-instructions.sh; this script finds every
// other way in: a link to the rules or a copy of them in a project, in a parent
// folder, or next to the real link in a CLI folder.
//
//   rules-once.mjs            remove what is safe to remove
//   rules-once.mjs --check    fail when something could be removed
//   rules-once.mjs --report   print what only a person can fix, and what Claude and
//                             Codex really load (measured once per CLI version)
//
// Findings that only a person can fix are warnings in the first two modes. As
// failures they would make every automatic run repeat the whole setup.
import { accessSync, constants, existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readJsonFile, writeJsonFile } from "./lib/agent-sync-state.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = resolve(dirname(scriptPath), "..");
const RULE_FILE = /^(agents(\.override)?|claude(\.local)?|gemini)\.md$/i;
const SKIPPED_FOLDERS = new Set(["node_modules", "target", "dist", "build", "Pods", "DerivedData"]);
const PROJECT_DEPTH = 3; // ~/Projects/<group>/<repo>-worktrees/<branch>
const RETRY_MEASUREMENT_MS = 24 * 60 * 60 * 1000;

function entries(folder) {
  try {
    return readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
}

function realPath(path) {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

function read(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

// The first full sentence of the rules identifies a copy, even an edited one.
export function signatureOf(text) {
  return text.split("\n").find((line) => line.trim().length >= 20 && !/^[#<]/.test(line)) || null;
}

function markdownIn(folder) {
  return entries(folder).map((entry) => entry.name).filter((name) => /\.md$/i.test(name)).map((name) => join(folder, name));
}

// Claude reads .claude/rules with all its subfolders.
function markdownBelow(folder, depth = 0) {
  const below = depth < 5 ? entries(folder).filter((entry) => entry.isDirectory()) : [];
  return [...markdownIn(folder), ...below.flatMap((entry) => markdownBelow(join(folder, entry.name), depth + 1))];
}

function projectRuleFiles(folder, depth = 0, found = []) {
  for (const entry of entries(folder)) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === ".claude") found.push(...ruleFilesIn(path), ...markdownBelow(join(path, "rules")));
      else if (depth < PROJECT_DEPTH && !entry.name.startsWith(".") && !SKIPPED_FOLDERS.has(entry.name)) {
        projectRuleFiles(path, depth + 1, found);
      }
    } else if (RULE_FILE.test(entry.name)) found.push(path);
  }
  return found;
}

function ruleFilesIn(folder) {
  return markdownIn(folder).filter((path) => RULE_FILE.test(basename(path)));
}

function isFolder(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isWritable(folder) {
  try {
    accessSync(folder, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function linkStat(path) {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

// Every CLI folder with the one name that may hold the rules there.
function cliFolders(home) {
  const profiles = (prefix) => entries(home).map((entry) => entry.name).filter((name) => name.startsWith(prefix));
  return [
    ...[".claude", ...profiles(".claude-")].map((name) => [name, "CLAUDE.md"]),
    ...[".codex", ...profiles(".codex-")].map((name) => [name, "AGENTS.md"]),
    [".config/opencode", "AGENTS.md"],
    [".gemini", "GEMINI.md"],
  ].map(([name, entry]) => ({ folder: join(home, name), entry })).filter(({ folder }) => isFolder(folder));
}

// Git also says "not a git repository" about a damaged one.
function hasGitFolderAbove(path) {
  for (let folder = realPath(dirname(path)) || "/"; ; folder = dirname(folder)) {
    if (linkStat(join(folder, ".git"))) return true;
    if (folder === dirname(folder)) return false;
  }
}

// Only a clear answer counts. A tracked file must survive a Git that is missing,
// broken or refuses to look.
function trackedByGit(path) {
  // A Git hook passes its own repository in GIT_DIR and similar variables.
  const env = Object.fromEntries(Object.entries({ ...process.env, LC_ALL: "C" }).filter(([name]) => !name.startsWith("GIT_")));
  const git = (...args) => spawnSync("git", ["-C", dirname(path), ...args], { encoding: "utf8", env });
  const inside = git("rev-parse", "--is-inside-work-tree");
  if (inside.status === 128 && /not a git repository/.test(inside.stderr)) return hasGitFolderAbove(path) ? null : false;
  if (inside.status !== 0 || inside.stdout.trim() !== "true") return null;
  const listed = git("ls-files", "--error-unmatch", "--", basename(path));
  if (listed.status === 0) return true;
  return listed.status === 1 ? false : null;
}

export function findExtraRules({ home, canonical, fix = false }) {
  const shared = join(home, ".config", "agent", "AGENTS.md");
  const originals = new Set([realPath(canonical), realPath(shared)].filter(Boolean));
  const texts = new Set([read(canonical), read(shared)].filter(Boolean));
  const signature = signatureOf(read(canonical));
  const clis = cliFolders(home);

  // The files that must stay, by identity: a CLI folder can itself be a link into
  // a project, and on macOS claude.md and CLAUDE.md are the same file.
  const identity = (path) => {
    const stat = linkStat(path);
    return stat && `${stat.dev}:${stat.ino}`;
  };
  const links = [canonical, shared, ...clis.map(({ folder, entry }) => join(folder, entry))];
  const wanted = new Set([...links, ...originals].map(identity).filter(Boolean));
  // Claude's settings exclude the rules in a checkout of this repository.
  const isOwnCheckout = (path) => /^agents\.md$/i.test(basename(path)) && !linkStat(path)?.isSymbolicLink() &&
    existsSync(join(dirname(path), "scripts", "sync-agent-instructions.sh"));

  const kindOf = (path, depth = 0) => {
    if (originals.has(realPath(path))) return "links to them";
    const text = read(path);
    if (texts.has(text)) return "is a copy of them";
    if (signature && text.includes(signature)) return "holds an edited copy of them";
    // Claude follows @ imports five files deep.
    const imports = depth < 5 ? [...text.matchAll(/(?:^|\s)@([^\s`]+\.md)\b/gi)].map(([, target]) => target) : [];
    const imported = (target) => (target.startsWith("~/") ? join(home, target.slice(2)) : resolve(dirname(realPath(path)), target));
    return imports.some((target) => kindOf(imported(target), depth + 1)) ? "imports them" : null;
  };
  const holdsNothingElse = (kind) => kind === "links to them" || kind === "is a copy of them";

  // Look at all of them before the first removal: one link may point to another.
  const found = [
    ...ruleFilesIn(home),
    ...clis.flatMap(({ folder }) => [...ruleFilesIn(folder), ...markdownBelow(join(folder, "rules"))]),
    ...projectRuleFiles(join(home, "Projects")),
  ].filter((path, index, all) => all.indexOf(path) === index && !wanted.has(identity(path)) && !isOwnCheckout(path))
    .map((path) => ({ path, kind: kindOf(path) })).filter(({ kind }) => kind);

  const removable = [];
  const kept = [];
  for (const item of found) {
    // A link or an exact copy holds nothing of its own, so removing it loses
    // nothing. A tracked or edited file is somebody's work.
    if (holdsNothingElse(item.kind) && trackedByGit(item.path) === false && isWritable(dirname(item.path))) removable.push(item.path);
    else kept.push(item);
  }
  const removed = removable.filter((path) => {
    if (!fix) return true;
    try {
      unlinkSync(path);
      return true;
    } catch (error) {
      if (error.code !== "ENOENT") kept.push(found.find((item) => item.path === path)); // else a concurrent run was faster
      return false;
    }
  });
  // A project's own CLAUDE.md -> AGENTS.md link is fine once its target is gone.
  const problems = kept.filter(({ path }) => kindOf(path)).map(({ path, kind }) => `the shared rules load twice: ${path} ${kind}`);
  for (const { folder, entry } of clis) {
    const path = join(folder, entry);
    const stat = linkStat(path); // a missing one is created by sync-agent-instructions.sh
    if (!stat || stat.isSymbolicLink()) continue;
    if (/\/\.(claude|codex)-[^/]+$/.test(folder) || kindOf(path)) problems.push(`not a link to the shared rules: ${path}`);
  }
  return { removable: removed, problems };
}

function output(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024, ...options });
  return result.status === 0 ? result.stdout : null;
}

// Rows of "Memory files" in `claude -p /context`: | User | /path/CLAUDE.md | 8.3k |
export function claudeCopies(context, signature) {
  const paths = [...context.matchAll(/^\|[^|]+\|\s*(\/[^|]+?\.md)\s*\|[^|]+\|\s*$/gim)].map((match) => match[1]);
  return paths.filter((path) => read(path).includes(signature));
}

// Links and folders are checked on every run. This catches the rest: a CLI
// update that starts to read one more place, which is how this began.
export function measure({ canonical, project, statePath, environment }) {
  const signature = signatureOf(read(canonical));
  if (!signature) return [`cannot recognize the shared rules: ${canonical} is missing or empty`];
  const env = { ...environment, AGENT_SYNC_AUTO: "0" };
  const previous = readJsonFile(statePath) || {};
  const measured = {};
  const problems = [];
  const probes = {
    claude: () => {
      const context = output("claude", ["-p", "/context"], { cwd: project, env });
      return context === null ? null : claudeCopies(context, signature).length;
    },
    codex: () => {
      const prompt = output("codex", ["debug", "prompt-input"], { cwd: project, env });
      return prompt === null ? null : prompt.split(signature).length - 1;
    },
  };
  for (const [cli, probe] of Object.entries(probes)) {
    const version = output(cli, ["--version"], { env, timeout: 10_000 })?.trim();
    if (!version) continue;
    const last = previous[cli]?.version === version ? previous[cli] : null;
    const recent = Date.now() - Date.parse(last?.measuredAt || 0) < RETRY_MEASUREMENT_MS;
    if (last?.copies === 1 || (last?.copies === null && recent)) {
      measured[cli] = last;
      continue;
    }
    const copies = probe();
    measured[cli] = { version, copies, measuredAt: new Date().toISOString() };
    if (copies === null) problems.push(`could not measure how often ${cli} ${version} loads the shared rules; next try in a day`);
    else if (copies !== 1) problems.push(`${cli} ${version} loads the shared rules ${copies} times in ${project}, expected once`);
  }
  writeJsonFile(statePath, measured);
  return problems;
}

function main(argv) {
  const mode = argv[0] || "fix";
  if (argv.length > 1 || !["fix", "--check", "--report"].includes(mode)) {
    process.stderr.write("usage: rules-once.mjs [--check | --report]\n");
    return 2;
  }
  const home = resolve(process.env.AGENT_SETUP_HOME || homedir());
  const canonical = resolve(process.env.AGENT_INSTRUCTIONS_SOURCE || join(repoRoot, "AGENTS.MD"));
  const { removable, problems } = findExtraRules({ home, canonical, fix: mode === "fix" });

  if (mode === "--report") {
    const manager = resolve(process.env.MANAGER_REPO_ROOT || join(repoRoot, "..", "manager"));
    problems.push(...measure({
      canonical,
      project: existsSync(manager) ? manager : dirname(repoRoot),
      statePath: join(home, ".local", "state", "agent-sync", "rules-once.json"),
      environment: process.env,
    }));
    for (const problem of problems) process.stdout.write(`${problem}\n`);
    return 0;
  }
  for (const problem of problems) process.stderr.write(`warning: ${problem}\n`);
  for (const path of removable) {
    if (mode === "fix") process.stdout.write(`removed a second copy of the shared rules: ${path}\n`);
    else process.stderr.write(`the shared rules load twice: ${path}\n`);
  }
  if (mode === "--check" && removable.length > 0) return 1;
  if (problems.length === 0) process.stdout.write("shared rules load once\n");
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === scriptPath) process.exitCode = main(process.argv.slice(2));
