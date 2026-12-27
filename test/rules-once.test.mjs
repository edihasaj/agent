import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { rulesCheck } from "../scripts/agent-cli.mjs";
import { claudeCopies, signatureOf } from "../scripts/rules-once.mjs";

const script = resolve("scripts/rules-once.mjs");
const sentence = "Somebody owns this. Start with a short greeting.";
const rules = `# AGENTS.MD\n\n${sentence}\n- one rule\n`;

function put(path, contents) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
  return path;
}

function link(target, path) {
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(target, path);
  return path;
}

function present(path) {
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

function fixture(context) {
  const home = mkdtempSync(join(tmpdir(), "rules-once-"));
  context.after(() => rmSync(home, { recursive: true, force: true }));
  const projects = join(home, "Projects");
  const canonical = put(join(projects, "agent", "AGENTS.MD"), rules);
  put(join(projects, "agent", "scripts", "sync-agent-instructions.sh"), "");
  const shared = put(join(home, ".config", "agent", "AGENTS.md"), `<!-- generated -->\n${rules}\n## Private\n`);
  link(shared, join(home, ".claude", "CLAUDE.md"));
  link(shared, join(home, ".codex", "AGENTS.md"));
  link(join(home, ".claude", "CLAUDE.md"), join(home, ".claude-secondary", "CLAUDE.md"));
  const environment = { ...process.env, AGENT_SETUP_HOME: home, AGENT_INSTRUCTIONS_SOURCE: canonical, MANAGER_REPO_ROOT: join(home, "none") };
  const run = (args = [], extra = {}) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { ...environment, ...extra } });
  return { home, projects, canonical, shared, run };
}

function git(repo, ...args) {
  assert.equal(spawnSync("git", ["-C", repo, ...args]).status, 0);
}

test("the normal links, own project files and checkouts of the rules pass", (context) => {
  const f = fixture(context);
  put(join(f.projects, "app", "AGENTS.md"), "# App\nThe rules of this project.\n");
  link("AGENTS.md", join(f.projects, "app", "CLAUDE.md"));
  put(join(f.projects, "agent-worktrees", "topic", "AGENTS.MD"), rules);
  put(join(f.projects, "agent-worktrees", "topic", "scripts", "sync-agent-instructions.sh"), "");
  for (const args of [["--check"], []]) {
    const result = f.run(args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "shared rules load once\n");
  }
});

test("links and exact copies are reported by --check and removed by a sync", (context) => {
  const f = fixture(context);
  const extra = [
    link(f.canonical, join(f.projects, "app", "AGENTS.md")),
    link("AGENTS.md", join(f.projects, "app", "CLAUDE.md")),
    link(f.shared, join(f.projects, "group", "app-worktrees", "topic", "GEMINI.md")),
    link(f.shared, join(f.projects, "AGENTS.md")),
    link(f.shared, join(f.home, "CLAUDE.md")),
    link(f.shared, join(f.projects, "app", ".claude", "CLAUDE.md")),
    link(f.canonical, join(f.home, ".claude", "rules", "shared.md")),
    link(f.shared, join(f.home, ".codex", "AGENTS.override.md")),
    put(join(f.projects, "copied", "CLAUDE.local.md"), rules),
    put(join(f.projects, "app", ".claude", "rules", "global.md"), rules),
    put(join(f.projects, "app", ".claude", "rules", "team", "more.md"), rules),
    link(f.shared, join(f.home, ".claude", "rules", "shared", "global.md")),
    link("AGENTS.MD", join(f.projects, "agent", "CLAUDE.md")),
  ];
  const check = f.run(["--check"]);
  assert.equal(check.status, 1);
  for (const path of extra) assert.ok(check.stderr.includes(`load twice: ${path}\n`), `${path} missing in:\n${check.stderr}`);
  assert.ok(extra.every(present), "--check changes nothing");

  const sync = f.run();
  assert.equal(sync.status, 0, sync.stderr);
  assert.ok(!extra.some(present));
  assert.equal(readFileSync(f.canonical, "utf8"), rules);
  assert.ok(existsSync(join(f.home, ".claude-secondary", "CLAUDE.md")));
  assert.equal(f.run(["--check"]).status, 0);
});

// Failures here would make every automatic run repeat the whole setup.
test("what only its owner can fix is a warning, and stays", (context) => {
  const f = fixture(context);
  const edited = put(join(f.projects, "edited", "AGENTS.md"), `# Mine\n${sentence}\n- my own rule\n`);
  const imported = put(join(f.projects, "imported", "CLAUDE.md"), "# Mine\nSee @~/.config/agent/AGENTS.md first.\n");
  put(join(f.projects, "docs", "shared.md"), rules);
  put(join(f.projects, "docs", "index.md"), "@shared.md\n@index.md\n");
  const chained = put(join(f.projects, "sample", "CLAUDE.md"), "Read @../docs/index.md\n");
  const repo = join(f.projects, "tracked");
  const tracked = link(f.shared, join(repo, "AGENTS.md"));
  git(repo, "init", "-q");
  git(repo, "add", "AGENTS.md");
  const profile = put(join(f.home, ".codex-primary", "AGENTS.md"), "own notes\n");
  const expected = [
    `the shared rules load twice: ${edited} holds an edited copy of them`,
    `the shared rules load twice: ${imported} imports them`,
    `the shared rules load twice: ${chained} imports them`,
    `the shared rules load twice: ${tracked} links to them`,
    `not a link to the shared rules: ${profile}`,
  ];

  for (const args of [["--check"], []]) {
    const result = f.run(args);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stderr.trim().split("\n"), expected.map((line) => `warning: ${line}`));
    assert.doesNotMatch(result.stdout, /load once/);
  }
  assert.deepEqual(f.run(["--report"], { PATH: dirname(process.execPath) }).stdout.trim().split("\n").length, 5);
  assert.ok([edited, imported, tracked, profile].every(present));
});

test("the real links and the shared file stay when their folder is a link into a project", (context) => {
  const f = fixture(context);
  const moved = [[".claude", "claude"], [".config", "config"], [".codex-secondary", "codex"]];
  mkdirSync(join(f.projects, "dotfiles"));
  link(f.shared, join(f.home, ".codex-secondary", "AGENTS.md"));
  for (const [name, target] of moved) {
    renameSync(join(f.home, name), join(f.projects, "dotfiles", target));
    symlinkSync(join(f.projects, "dotfiles", target), join(f.home, name));
  }
  assert.equal(f.run().stdout, "shared rules load once\n");
  for (const path of [f.shared, join(f.home, ".claude", "CLAUDE.md"), join(f.home, ".codex-secondary", "AGENTS.md")]) {
    assert.match(readFileSync(path, "utf8"), /one rule/);
  }
});

test("a link in other letter case is the same file on a disk that ignores case", (context) => {
  const f = fixture(context);
  const lower = join(f.home, ".claude", "claude.md");
  renameSync(join(f.home, ".claude", "CLAUDE.md"), lower);
  if (!existsSync(join(f.home, ".claude", "CLAUDE.md"))) return context.skip("this disk tells the cases apart");
  assert.equal(f.run().stdout, "shared rules load once\n");
  assert.ok(present(lower));
});

test("rules kept inside a project of their own stay", (context) => {
  const f = fixture(context);
  const source = put(join(f.projects, "rules", "AGENTS.MD"), rules);
  const stray = link(source, join(f.projects, "app", "AGENTS.md"));
  assert.equal(f.run([], { AGENT_INSTRUCTIONS_SOURCE: source }).status, 0);
  assert.ok(present(source));
  assert.equal(present(stray), false);

  const linked = link(source, join(f.projects, "rules-link", "AGENTS.MD"));
  const viaLink = f.run([], { AGENT_INSTRUCTIONS_SOURCE: linked });
  assert.equal(viaLink.stdout, "shared rules load once\n", "the source may itself be a link");
  assert.ok([source, linked].every(present));
});

test("a copy in a folder that cannot be changed is a warning, and the rest is removed", (context) => {
  const f = fixture(context);
  const locked = link(f.shared, join(f.projects, "a-locked", "AGENTS.md"));
  const stray = link(f.shared, join(f.projects, "b-open", "AGENTS.md"));
  chmodSync(dirname(locked), 0o555);
  const result = f.run();
  const check = f.run(["--check"]);
  chmodSync(dirname(locked), 0o755); // or the fixture cannot be deleted
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /^warning: the shared rules load twice: .*a-locked\/AGENTS\.md links to them$/m);
  assert.equal(present(stray), false);
  assert.equal(check.status, 0, "not a reason to run the setup again");
});

test("nothing is removed when Git cannot say whether it is tracked", (context) => {
  const f = fixture(context);
  const repo = join(f.projects, "app");
  const copy = put(join(repo, "AGENTS.md"), rules);
  git(repo, "init", "-q");
  git(repo, "add", "AGENTS.md");
  assert.match(f.run([], { PATH: "/nonexistent" }).stderr, /is a copy of them/);
  const other = join(f.projects, "agent");
  git(other, "init", "-q");
  const hook = f.run([], { GIT_DIR: join(other, ".git"), GIT_WORK_TREE: other });
  assert.match(hook.stderr, /is a copy of them/, "a hook of another repository changes nothing");
  writeFileSync(join(repo, ".git", "index"), "broken");
  assert.match(f.run().stderr, /is a copy of them/);
  rmSync(join(repo, ".git", "HEAD"));
  assert.match(f.run().stderr, /is a copy of them/, "a damaged repository");
  assert.ok(present(copy));
});

test("files and folders that only look like a profile do not matter", (context) => {
  const f = fixture(context);
  put(join(f.home, ".claude-backup"), "a file\n");
  symlinkSync(join(f.home, "gone"), join(f.home, ".codex-old"));
  mkdirSync(join(f.home, ".claude-empty"));
  assert.equal(f.run().stdout, "shared rules load once\n");
  mkdirSync(join(f.home, ".claude-odd", "CLAUDE.md"), { recursive: true });
  assert.match(f.run().stderr, /^warning: not a link to the shared rules: .*\.claude-odd\/CLAUDE\.md$/m);
});

test("without readable rules nothing is removed", (context) => {
  const f = fixture(context);
  const empty = put(join(f.projects, "app", "AGENTS.md"), "");
  const own = put(join(f.projects, "own", "AGENTS.md"), "own rules\n");
  writeFileSync(f.canonical, "");
  rmSync(f.shared);
  assert.equal(f.run().status, 0);
  assert.match(f.run(["--report"]).stdout, /cannot recognize the shared rules/);
  rmSync(f.canonical);
  assert.equal(f.run().status, 0);
  assert.ok([empty, own].every(present));
});

function fakeClis(f, { claudeFiles, codexCopies }) {
  const bin = join(f.home, "bin");
  const table = claudeFiles.map((path) => `| User | ${path} | 8.3k |`).join("\n");
  const body = (version, output) => `#!/bin/sh\nif [ "$1" = --version ]; then echo "${version}"; exit 0; fi\necho run >> "${f.home}/probes"\ncat <<'END'\n${output}\nEND\n`;
  put(join(bin, "claude"), body("2.0.0", `### Memory files\n\n| Type | Path | Tokens |\n|---|---|---|\n${table}`));
  put(join(bin, "codex"), body("codex 1", `${sentence}\n`.repeat(codexCopies)));
  for (const cli of ["claude", "codex"]) spawnSync("chmod", ["+x", join(bin, cli)]);
  return { PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter) };
}

test("--report asks each CLI once per version, and again while it is wrong", (context) => {
  const f = fixture(context);
  const claude = join(f.home, ".claude", "CLAUDE.md");
  const probes = () => readFileSync(join(f.home, "probes"), "utf8").trim().split("\n").length;

  const good = fakeClis(f, { claudeFiles: [claude, join(f.projects, "app", "AGENTS.md")], codexCopies: 1 });
  for (let run = 0; run < 2; run += 1) assert.equal(f.run(["--report"], good).stdout, "");
  assert.equal(probes(), 2, "the second run measures nothing");

  rmSync(join(f.home, ".local"), { recursive: true });
  const bad = fakeClis(f, { claudeFiles: [claude, f.canonical], codexCopies: 0 });
  for (let run = 0; run < 2; run += 1) {
    const result = f.run(["--report"], bad);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /^claude 2\.0\.0 loads the shared rules 2 times in .*, expected once$/m);
    assert.match(result.stdout, /^codex codex 1 loads the shared rules 0 times/m);
  }
  assert.equal(probes(), 6);
});

test("a CLI that cannot be measured is reported once a day", (context) => {
  const f = fixture(context);
  const bin = join(f.home, "bin");
  put(join(bin, "claude"), "#!/bin/sh\n[ \"$1\" = --version ] && echo 3.0.0 || exit 1\n");
  spawnSync("chmod", ["+x", join(bin, "claude")]);
  const PATH = [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter);
  assert.match(f.run(["--report"], { PATH }).stdout, /^could not measure how often claude 3\.0\.0 loads/);
  assert.equal(f.run(["--report"], { PATH }).stdout, "");
  const statePath = join(f.home, ".local", "state", "agent-sync", "rules-once.json");
  const state = JSON.parse(readFileSync(statePath, "utf8"));
  state.claude.measuredAt = "2026-01-01T00:00:00.000Z";
  writeFileSync(statePath, JSON.stringify(state));
  assert.match(f.run(["--report"], { PATH }).stdout, /could not measure/);
});

test("the shared rules of this repository have a sentence to recognize them by", () => {
  const signature = signatureOf(readFileSync(resolve("AGENTS.MD"), "utf8"));
  assert.ok(signature && signature.length >= 20);
  assert.deepEqual(claudeCopies(`| User | ${resolve("AGENTS.MD")} | 1k |\n| Project | /nowhere/AGENTS.md | 1k |`, signature), [resolve("AGENTS.MD")]);
});

test("doctor names the checksum, and the rule files that only this machine has", (context) => {
  const f = fixture(context);
  const manager = join(f.projects, "manager");
  put(join(manager, "instructions", "all.md"), "## For all\n");
  put(join(manager, "instructions", "one.md"), "<!-- requires: tool -->\n## For one\n");
  put(f.shared, `${rules}\n<!-- overlay: all.md -->\n## For all\n`);
  const same = rulesCheck(f.home, manager);
  assert.equal(same.status, "pass");
  assert.match(same.detail, /^sha256 [0-9a-f]{16}, \d+ bytes$/);
  put(f.shared, `${rules}\n<!-- overlay: one.md -->\n## For one\n`);
  const other = rulesCheck(f.home, manager);
  assert.equal(other.status, "warn");
  assert.match(other.detail, /differs from other machines because of one\.md$/);
  assert.notEqual(other.detail.slice(0, 23), same.detail.slice(0, 23));
  assert.equal(rulesCheck(join(f.home, "empty"), manager), null);
});
