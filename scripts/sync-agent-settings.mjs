#!/usr/bin/env node

// Agent CLI settings we own on every machine.
//
// 1. `includeCoAuthoredBy: false` for Claude so unattended agents do not add
//    `Co-Authored-By: <model>` trailers to commits.
// 2. `hooks.SessionStart` for Claude (`~/.claude/settings.json`) to run
//    `scripts/hooks/session-start-sync` on session start/resume (macOS/Linux
//    only; skipped on Windows and from git worktrees). Codex is not managed
//    here: Codex trusts each hook by a hash stored per profile, so a hook
//    written to `~/.codex/hooks.json` never runs until a person approves it.
// 3. `claudeMdExcludes` for Claude gets the AGENTS.md of this repository and of
//    its worktrees, always written from the main checkout. Every
//    session already has that text through ~/.claude/CLAUDE.md, so sessions in
//    this repository would load it twice. Other entries in the list stay.
//
// Only keys, list entries and marked hook entries we own are touched; everything else in the
// file is read, preserved, and written back untouched.

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const scriptPath = fileURLToPath(import.meta.url);
const defaultRepoRoot = resolve(dirname(scriptPath), "..");
const supportedClis = ["codex", "claude", "opencode", "gemini"];
const HOOK_SKIPPED_WORKTREE = "session-start hook not registered from a git worktree (it would break when the worktree is removed)";
const SESSION_START_MARKER = "# agent:managed:session-start-sync";

function usage(stream = process.stdout) {
  stream.write("usage: sync-agent-settings [--check] [--cli NAME]...\n\n");
  stream.write("Pin the agent CLI settings this repo owns (commit co-author trailers off, Claude session-start sync hook, no second copy of the rules).\n");
  stream.write("Unmanaged keys and hooks in each settings file are preserved. Re-running is safe.\n\n");
  stream.write("Options:\n");
  stream.write("  --check          report drift without changing configuration\n");
  stream.write("  --cli NAME       select a CLI; repeat for multiple CLIs\n");
  stream.write("  -h, --help       show this help\n\n");
  stream.write(`Supported CLIs: ${supportedClis.join(", ")}\n`);
}

function parseArgs(argv) {
  const options = { check: false, clis: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--check") options.check = true;
    else if (argument === "--cli") {
      const cli = argv[index + 1];
      if (!cli) throw new Error("--cli requires a value");
      if (!supportedClis.includes(cli)) throw new Error(`unsupported CLI: ${cli}`);
      if (!options.clis.includes(cli)) options.clis.push(cli);
      index += 1;
    } else if (argument === "-h" || argument === "--help") {
      usage();
      process.exit(0);
    } else throw new Error(`unknown argument: ${argument}`);
  }
  return options;
}

function readRaw(path) {
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

function parseSettings(raw, path) {
  if (raw === null || raw.trim() === "") return {};
  let parsed;
  try {
    parsed = JSON.parse(raw.trim());
  } catch (error) {
    // Never overwrite a file we cannot read: a hand-edited settings.json with a
    // stray comma holds real configuration, and clobbering it to set one key is
    // a worse outcome than reporting the drift.
    throw new Error(`unreadable settings, fix by hand: ${path}: ${error.message}`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`settings is not a JSON object: ${path}`);
  }
  return parsed;
}

// A symlinked settings file (a dotfiles repo, for example) stays a symlink: the
// write goes to the file it points at. Writing through the link would replace
// it with a regular file.
function resolveTarget(path) {
  try {
    return realpathSync(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    if (!isSymlink(path)) return path;
    return resolve(dirname(path), readlinkSync(path));
  }
}

function isSymlink(path) {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

// Replaces the target only if it still holds what this run read. Another tool
// may have written in between; the next run re-reads and retries.
function writeSettings(path, data, rawAtRead) {
  const target = resolveTarget(path);
  mkdirSync(dirname(target), { recursive: true });
  const temporary = `${target}.tmp-agent-settings-${process.pid}`;
  writeFileSync(temporary, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  if (readRaw(target) !== rawAtRead) {
    rmSync(temporary, { force: true });
    throw new Error(`settings changed while being updated, not written: ${path}; the next run retries`);
  }
  renameSync(temporary, target);
}

// The hook command points at this checkout. A worktree is temporary, so a
// hook registered from one would break as soon as it is removed.
function isMainCheckout(root) {
  const result = spawnSync("git", ["-C", root, "rev-parse", "--git-dir", "--git-common-dir"], { encoding: "utf8" });
  if (result.error || result.status !== 0) return false;
  const [gitDir, commonDir] = result.stdout.trim().split("\n").map((line) => resolveTarget(resolve(root, line)));
  return Boolean(gitDir && commonDir && gitDir === commonDir);
}

function driftedKeys(current, values) {
  return Object.entries(values)
    .filter(([key, value]) => JSON.stringify(current[key]) !== JSON.stringify(value))
    .map(([key]) => key);
}

function isManagedHook(hook) {
  return Boolean(
    hook &&
      typeof hook === "object" &&
      typeof hook.command === "string" &&
      hook.command.includes(SESSION_START_MARKER),
  );
}

function buildSessionStartEntry(repoRoot) {
  const wrapperPath = join(repoRoot, "scripts", "hooks", "session-start-sync");
  const quotedWrapper = `'${wrapperPath.replace(/'/g, "'\\''")}'`;
  return {
    matcher: "startup|resume",
    hooks: [
      {
        type: "command",
        command: `${quotedWrapper} ${SESSION_START_MARKER}`,
      },
    ],
  };
}

function reconcileSessionStartHooks(current, desiredEntry, path) {
  if (current.hooks !== undefined && (current.hooks === null || typeof current.hooks !== "object" || Array.isArray(current.hooks))) {
    throw new Error(`invalid hooks object in ${path}`);
  }
  const existingHooksObj = current.hooks || {};
  if (existingHooksObj.SessionStart !== undefined && !Array.isArray(existingHooksObj.SessionStart)) {
    throw new Error(`invalid hooks.SessionStart in ${path}`);
  }
  const existingList = existingHooksObj.SessionStart || [];
  const nextList = [];
  let placed = false;

  for (const group of existingList) {
    if (!group || typeof group !== "object" || !Array.isArray(group.hooks)) {
      nextList.push(group);
      continue;
    }
    const hasManaged = group.hooks.some(isManagedHook);
    if (!hasManaged) {
      nextList.push(group);
      continue;
    }
    const unmanagedHooks = group.hooks.filter((hook) => !isManagedHook(hook));
    if (unmanagedHooks.length > 0) {
      nextList.push({ ...group, hooks: unmanagedHooks });
    } else if (!placed) {
      nextList.push(desiredEntry);
      placed = true;
    }
  }

  if (!placed) {
    nextList.push(desiredEntry);
  }

  const drifted = !current.hooks || !Array.isArray(existingHooksObj.SessionStart) || !isDeepStrictEqual(existingList, nextList);
  const nextHooks = { ...existingHooksObj, SessionStart: nextList };
  return { drifted, nextHooks };
}

function main(argv) {
  const options = parseArgs(argv);
  const userHome = resolve(process.env.AGENT_SETUP_HOME || homedir());
  const repoRoot = resolve(process.env.AGENT_REPO_ROOT || defaultRepoRoot);
  const platform = process.env.AGENT_SETUP_PLATFORM || process.platform;
  const hooksSupported = platform !== "win32";
  const mainCheckout = isMainCheckout(repoRoot);
  const desiredEntry = buildSessionStartEntry(repoRoot);

  const targets = {
    claude: { file: [".claude", "settings.json"], values: { includeCoAuthoredBy: false } },
  };

  const clis = options.clis.length > 0 ? options.clis : supportedClis;
  let matched = 0;
  let changed = 0;
  const failures = [];

  for (const cli of clis) {
    const managed = targets[cli];
    if (!managed) continue;
    const path = join(userHome, ...managed.file);

    let raw;
    let current;
    try {
      raw = readRaw(path);
      current = parseSettings(raw, path);
    } catch (error) {
      failures.push(error.message);
      continue;
    }

    if (current.claudeMdExcludes !== undefined && !Array.isArray(current.claudeMdExcludes)) {
      failures.push(`invalid claudeMdExcludes in ${path}`);
      continue;
    }
    const excludes = current.claudeMdExcludes || [];
    const ownRules = [join(repoRoot, "AGENTS.md"), `${repoRoot}-worktrees/*/AGENTS.md`];
    const values = {
      ...managed.values,
      claudeMdExcludes: mainCheckout ? [...new Set([...excludes, ...ownRules])] : excludes,
    };
    if (values.claudeMdExcludes.length === 0) delete values.claudeMdExcludes;
    const drifted = driftedKeys(current, values);
    let hookResult = { drifted: false, nextHooks: current.hooks };
    if (!hooksSupported) {
      process.stdout.write(`skipped: ${path} (session-start hook unsupported on win32)\n`);
    } else if (!mainCheckout) {
      process.stdout.write(`skipped: ${path} (${HOOK_SKIPPED_WORKTREE})\n`);
    } else {
      try {
        hookResult = reconcileSessionStartHooks(current, desiredEntry, path);
      } catch (error) {
        failures.push(error.message);
        continue;
      }
    }

    if (drifted.length === 0 && !hookResult.drifted) {
      matched += 1;
      continue;
    }

    const summaryParts = drifted.map((key) => `${key}=${JSON.stringify(values[key])}`);
    if (hookResult.drifted) summaryParts.push("hooks.SessionStart");
    const summary = summaryParts.join(", ");

    if (options.check) {
      failures.push(`${path}: expected ${summary}`);
      continue;
    }

    const updated = { ...current, ...values };
    if (hookResult.drifted) updated.hooks = hookResult.nextHooks;
    try {
      writeSettings(path, updated, raw);
    } catch (error) {
      failures.push(error.message);
      continue;
    }
    process.stdout.write(`updated: ${path} (${summary})\n`);
    changed += 1;
  }

  for (const failure of failures) process.stderr.write(`${failure}\n`);
  process.stdout.write(
    `settings ${options.check ? "check" : "sync"} complete: matched=${matched} changed=${changed} failures=${failures.length}\n`,
  );
  return failures.length > 0 ? 1 : 0;
}

try {
  process.exit(main(process.argv.slice(2)));
} catch (error) {
  process.stderr.write(`error: ${error.message}\n`);
  usage(process.stderr);
  process.exit(2);
}
