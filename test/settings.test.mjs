import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const script = resolve("scripts/sync-agent-settings.mjs");
const repoRoot = resolve(".");
const expectedWrapper = `'${join(repoRoot, "scripts", "hooks", "session-start-sync")}' # agent:managed:session-start-sync`;
const expectedSessionStart = {
  matcher: "startup|resume",
  hooks: [{ type: "command", command: expectedWrapper }],
};

const ownRules = [join(repoRoot, "AGENTS.md"), `${repoRoot}-worktrees/*/AGENTS.md`];

function runSync(home, args = [], extraEnv = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    env: { ...process.env, AGENT_SETUP_HOME: home, AGENT_SETUP_PLATFORM: "darwin", ...extraEnv },
  });
}

function makeHome(context, settings) {
  const home = mkdtempSync(join(tmpdir(), "agent-settings-"));
  context.after(() => rmSync(home, { recursive: true, force: true }));
  if (settings !== undefined) {
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(join(home, ".claude", "settings.json"), `${JSON.stringify(settings, null, 2)}\n`);
  }
  return home;
}

function readClaudeSettings(home) {
  return JSON.parse(readFileSync(join(home, ".claude", "settings.json"), "utf8"));
}

test("sync turns off co-author trailers and installs session-start hook when missing", (context) => {
  const home = makeHome(context, { model: "opus", permissions: { allow: ["Bash"] } });

  const result = runSync(home, ["--cli", "claude"]);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /settings sync complete: matched=0 changed=1 failures=0/);
  assert.deepEqual(readClaudeSettings(home), {
    model: "opus",
    permissions: { allow: ["Bash"] },
    includeCoAuthoredBy: false,
    claudeMdExcludes: ownRules,
    hooks: {
      SessionStart: [expectedSessionStart],
    },
  });
});

test("sync creates the settings file when the CLI has never been configured", (context) => {
  const home = makeHome(context);

  const result = runSync(home, ["--cli", "claude"]);

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readClaudeSettings(home), {
    includeCoAuthoredBy: false,
    claudeMdExcludes: ownRules,
    hooks: {
      SessionStart: [expectedSessionStart],
    },
  });
});

test("sync overrides an explicit true rather than leaving the trailer on", (context) => {
  const home = makeHome(context, { includeCoAuthoredBy: true });

  const result = runSync(home, ["--cli", "claude"]);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(readClaudeSettings(home).includeCoAuthoredBy, false);
});

test("sync is idempotent once the setting and hook are pinned", (context) => {
  const home = makeHome(context, {
    includeCoAuthoredBy: false,
    claudeMdExcludes: ownRules,
    model: "sonnet",
    hooks: { SessionStart: [expectedSessionStart] },
  });

  const result = runSync(home, ["--cli", "claude"]);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /settings sync complete: matched=1 changed=0 failures=0/);
});

test("check reports drift without writing", (context) => {
  const home = makeHome(context, { model: "opus" });

  const result = runSync(home, ["--check", "--cli", "claude"]);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /expected includeCoAuthoredBy=false, claudeMdExcludes=\[.*\/AGENTS\.md"\], hooks\.SessionStart/);
  assert.deepEqual(readClaudeSettings(home), { model: "opus" });
});

test("this repository's own rules are excluded once and other entries stay", (context) => {
  const home = makeHome(context, { claudeMdExcludes: ["/work/vendor/AGENTS.md"] });
  assert.equal(runSync(home, ["--cli", "claude"]).status, 0);
  assert.equal(runSync(home, ["--cli", "claude"]).status, 0);
  assert.deepEqual(readClaudeSettings(home).claudeMdExcludes, ["/work/vendor/AGENTS.md", ...ownRules]);

  const broken = makeHome(context, { claudeMdExcludes: "AGENTS.md" });
  const result = runSync(broken, ["--cli", "claude"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /invalid claudeMdExcludes/);
  assert.deepEqual(readClaudeSettings(broken), { claudeMdExcludes: "AGENTS.md" });
});

test("unreadable settings fail loudly instead of being clobbered", (context) => {
  const home = makeHome(context);
  mkdirSync(join(home, ".claude"), { recursive: true });
  const path = join(home, ".claude", "settings.json");
  writeFileSync(path, '{"model": "opus",}\n');

  const result = runSync(home, ["--cli", "claude"]);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /unreadable settings, fix by hand/);
  assert.equal(readFileSync(path, "utf8"), '{"model": "opus",}\n');
});

test("a CLI with no managed settings is a no-op", (context) => {
  const home = makeHome(context);

  const result = runSync(home, ["--cli", "opencode"]);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /settings sync complete: matched=0 changed=0 failures=0/);
});

test("hook registration preserves existing Recall and routed hooks in Claude and is idempotent", (context) => {
  const recallClaudeSessionStart = {
    matcher: "startup|resume|clear|compact",
    hooks: [{ type: "command", command: "'/Applications/Recall.app/node' hook session-start # recall:managed:claude-code:session-start" }],
  };
  const routedPreToolUse = {
    matcher: "Agent",
    hooks: [{ type: "command", command: "/opt/bin/routed hook # routed:managed:claude-agent-hook" }],
  };
  const home = makeHome(context, {
    includeCoAuthoredBy: false,
    claudeMdExcludes: ownRules,
    hooks: {
      SessionStart: [recallClaudeSessionStart],
      PreToolUse: [routedPreToolUse],
    },
  });

  const missingCheck = runSync(home, ["--check", "--cli", "claude"]);
  assert.equal(missingCheck.status, 1);
  assert.match(missingCheck.stderr, /settings\.json: expected hooks\.SessionStart/);

  const first = runSync(home, ["--cli", "claude"]);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /settings sync complete: matched=0 changed=1 failures=0/);

  const claudeAfter = readClaudeSettings(home);
  assert.deepEqual(claudeAfter.hooks.PreToolUse, [routedPreToolUse]);
  assert.deepEqual(claudeAfter.hooks.SessionStart, [recallClaudeSessionStart, expectedSessionStart]);

  const claudeRaw = readFileSync(join(home, ".claude", "settings.json"), "utf8");
  const second = runSync(home, ["--cli", "claude"]);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /settings sync complete: matched=1 changed=0 failures=0/);
  assert.equal(readFileSync(join(home, ".claude", "settings.json"), "utf8"), claudeRaw);

  const okCheck = runSync(home, ["--check", "--cli", "claude"]);
  assert.equal(okCheck.status, 0, okCheck.stderr);
});

test("Codex hooks.json is never created, modified or reported, even beside other tools' hooks", (context) => {
  const home = makeHome(context, { model: "opus" });
  const recallCodexSessionStart = {
    matcher: "startup|resume|clear|compact",
    hooks: [{ type: "command", command: "'/Applications/Recall.app/node' hook session-start --agent codex # recall:managed:codex:session-start" }],
  };
  const codexPath = join(home, ".codex", "hooks.json");
  mkdirSync(join(home, ".codex"), { recursive: true });
  const existing = `${JSON.stringify({ hooks: { SessionStart: [recallCodexSessionStart] } }, null, 2)}\n`;
  writeFileSync(codexPath, existing);

  const check = runSync(home, ["--check", "--cli", "codex", "--cli", "claude"]);
  assert.equal(check.status, 1);
  assert.doesNotMatch(check.stderr, /hooks\.json/);
  assert.match(check.stderr, /settings\.json: expected includeCoAuthoredBy=false, .*hooks\.SessionStart/);

  const sync = runSync(home, ["--cli", "codex"]);
  assert.equal(sync.status, 0, sync.stderr);
  assert.match(sync.stdout, /settings sync complete: matched=0 changed=0 failures=0/);
  assert.equal(readFileSync(codexPath, "utf8"), existing);
  assert.deepEqual(readClaudeSettings(home), { model: "opus" });

  const fresh = makeHome(context);
  const freshSync = runSync(fresh, ["--cli", "codex"]);
  assert.equal(freshSync.status, 0, freshSync.stderr);
  assert.equal(existsSync(join(fresh, ".codex")), false);
});

test("a symlinked settings file stays a symlink and its target is updated", (context) => {
  const home = makeHome(context);
  const dotfiles = join(home, "dotfiles");
  mkdirSync(dotfiles, { recursive: true });
  const target = join(dotfiles, "claude-settings.json");
  writeFileSync(target, `${JSON.stringify({ model: "opus" }, null, 2)}\n`);
  mkdirSync(join(home, ".claude"), { recursive: true });
  symlinkSync(target, join(home, ".claude", "settings.json"));

  const result = runSync(home, ["--cli", "claude"]);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(lstatSync(join(home, ".claude", "settings.json")).isSymbolicLink(), true);
  assert.equal(JSON.parse(readFileSync(target, "utf8")).includeCoAuthoredBy, false);
  assert.deepEqual(JSON.parse(readFileSync(target, "utf8")).hooks.SessionStart, [expectedSessionStart]);
  assert.equal(existsSync(`${target}.tmp-agent-settings-${process.pid}`), false);
});

test("the hook is not registered from a git worktree, and an existing managed entry is left alone", (context) => {
  const root = mkdtempSync(join(tmpdir(), "agent-settings-worktree-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const mainRoot = join(root, "main");
  const worktree = join(root, "worktree");
  const git = (cwd, args) => {
    const result = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], {
      cwd,
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  mkdirSync(mainRoot);
  git(mainRoot, ["init", "-q", "--initial-branch=main"]);
  writeFileSync(join(mainRoot, "README.md"), "main\n");
  git(mainRoot, ["add", "README.md"]);
  git(mainRoot, ["commit", "-q", "-m", "initial"]);
  git(mainRoot, ["worktree", "add", "-q", worktree]);

  const home = makeHome(context);
  const runFromWorktree = (args = []) => runSync(home, args, { AGENT_REPO_ROOT: worktree });

  const fresh = runFromWorktree(["--cli", "claude"]);
  assert.equal(fresh.status, 0, fresh.stderr);
  assert.match(fresh.stdout, /skipped: .*not registered from a git worktree/);
  assert.deepEqual(readClaudeSettings(home), { includeCoAuthoredBy: false });

  const mainEntry = {
    matcher: "startup|resume",
    hooks: [{ type: "command", command: `'${join(mainRoot, "scripts", "hooks", "session-start-sync")}' # agent:managed:session-start-sync` }],
  };
  writeFileSync(join(home, ".claude", "settings.json"), `${JSON.stringify({ includeCoAuthoredBy: false, hooks: { SessionStart: [mainEntry] } }, null, 2)}\n`);
  const existing = runFromWorktree(["--cli", "claude"]);
  assert.equal(existing.status, 0, existing.stderr);
  assert.deepEqual(readClaudeSettings(home).hooks.SessionStart, [mainEntry]);
});

test("Windows skips session-start hook registration while keeping Claude settings", (context) => {
  const home = makeHome(context, { model: "opus" });

  const result = runSync(home, ["--cli", "claude", "--cli", "codex"], { AGENT_SETUP_PLATFORM: "win32" });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /skipped:.*session-start hook unsupported on win32/);
  assert.deepEqual(readClaudeSettings(home), { model: "opus", includeCoAuthoredBy: false, claudeMdExcludes: ownRules });
  assert.equal(existsSync(join(home, ".codex", "hooks.json")), false);
});
