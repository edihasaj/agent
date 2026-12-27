import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const script = resolve("scripts/sync-agent-helpers.sh");
const committer = resolve("bin/committer");
const docsList = resolve("bin/docs-list");
const agentSearch = resolve("bin/agent-search");

function run(home, ...args) {
  const env = { ...process.env, HOME: home, AGENT_RECALL_APP: join(home, "Recall.app") };
  return spawnSync("bash", [script, ...args], { encoding: "utf8", env });
}

test("helper sync installs committer into the user executable directory", (context) => {
  const home = mkdtempSync(join(tmpdir(), "agent-helpers-"));
  context.after(() => rmSync(home, { recursive: true, force: true }));
  const target = join(home, ".local", "bin", "committer");

  assert.equal(existsSync(committer), true);
  assert.equal(run(home).status, 0);
  assert.equal(lstatSync(target).isSymbolicLink(), true);
  assert.equal(readlinkSync(target), committer);
  assert.equal(readlinkSync(join(home, ".local", "bin", "docs-list")), docsList);
  const search = join(home, '.local', 'bin', 'agent-search');
  assert.equal(readlinkSync(search), agentSearch);
  assert.equal(readlinkSync(join(home, ".local", "bin", "gate-slot")), resolve("bin/gate-slot"));
  assert.equal(readlinkSync(join(home, ".local", "bin", "worktree-sweep")), resolve("bin/worktree-sweep"));
  const help = spawnSync(search, ['--help'], { encoding: 'utf8', cwd: home });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /Usage: agent-search/);
  assert.equal(run(home, "--check").status, 0);
});

test("helper sync links the recall command only where the Recall app is installed", (context) => {
  const home = mkdtempSync(join(tmpdir(), "agent-helpers-recall-"));
  context.after(() => rmSync(home, { recursive: true, force: true }));
  const link = join(home, ".local", "bin", "recall");
  assert.equal(run(home).status, 0);
  assert.equal(existsSync(link), false);
  assert.equal(run(home, "--check").status, 0);

  const folder = join(home, "Recall.app", "Contents", "Resources", "Runtime", "bin");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "recall"), "#!/bin/sh\n", { mode: 0o755 });
  assert.equal(run(home, "--check").status, 1);
  assert.equal(run(home).status, 0);
  assert.equal(readlinkSync(link), join(folder, "recall"));
  assert.equal(run(home, "--check").status, 0);
});

test("helper sync preserves an existing user-owned committer", (context) => {
  const home = mkdtempSync(join(tmpdir(), "agent-helpers-owned-"));
  context.after(() => rmSync(home, { recursive: true, force: true }));
  const target = join(home, ".local", "bin", "committer");
  mkdirSync(join(home, ".local", "bin"), { recursive: true });
  writeFileSync(target, "user owned\n");

  const result = run(home);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /preserving user-owned file/);
  assert.equal(existsSync(target), true);
});

function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), "agent-docs-list-"));
  spawnSync("git", ["init", "-q"], { cwd: dir });
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  return dir;
}

function docs(cwd, env = {}) {
  return spawnSync("bash", [docsList], { cwd, encoding: "utf8", env: { ...process.env, ...env } });
}

test("docs-list says so when a repo has no docs and exits cleanly", (context) => {
  const dir = repo({ "README.md": "# x\n" });
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const result = docs(dir);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /no docs\/ directory/);
});

test("docs-list lists docs with read_when hints", (context) => {
  const dir = repo({ "docs/deploy.md": "---\nsummary: Deploy steps\nread_when: deploying\n---\n# Deploy\n" });
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const result = docs(dir);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /deploy\.md/);
});

test("docs-list leaves evidence, archive and research folders out of the index", (context) => {
  const dir = repo({
    "docs/deploy.md": "---\nsummary: Deploy steps\n---\n# Deploy\n",
    "docs/evidence/run-1/REPORT.md": "# receipt\n",
    "docs/archive/old-migration.md": "# old\n",
    "docs/deployments/research/notes.md": "# notes\n",
  });
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const result = docs(dir);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /deploy\.md/);
  assert.doesNotMatch(result.stdout, /REPORT\.md|old-migration\.md|notes\.md/);
  assert.match(result.stdout, /Not listed[^\n]*archive, deployments\/research, evidence/);
});

test("docs-list drops old dated records when the repository opts in", (context) => {
  const doc = (summary, extra = "") => `---\nsummary: ${summary}\n${extra}---\n# x\n`;
  const files = {
    "docs/runbook.md": doc("Current runbook"),
    "docs/cutover-2026-10-01.md": doc("Old cutover"),
    "docs/deployments/release-2026-10-02.md": doc("Old release"),
    "docs/recovery-2026-10-03.md": doc("Pinned recovery", "pinned: true\n"),
    "docs/repair-2026-11-30.md": doc("Recent repair"),
  };
  const today = { DOCS_LIST_TODAY: "2026-12-08" };

  const plain = repo(files);
  context.after(() => rmSync(plain, { recursive: true, force: true }));
  const unchanged = docs(plain, today);
  assert.equal(unchanged.status, 0, unchanged.stderr);
  assert.match(unchanged.stdout, /cutover-2026-10-01\.md/);
  assert.doesNotMatch(unchanged.stdout, /Not listed/);

  const dir = repo({ ...files, "docs/.docs-list.json": JSON.stringify({ hide_dated_after_days: 45 }) });
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const result = docs(dir, today);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /runbook\.md - Current runbook/);
  assert.match(result.stdout, /recovery-2026-10-03\.md - Pinned recovery/);
  assert.match(result.stdout, /repair-2026-11-30\.md - Recent repair/);
  assert.doesNotMatch(result.stdout, /Old cutover|Old release/);
  assert.match(result.stdout, /Not listed: 2 dated records older than 45 days/);
});

test("docs-list prefers the repository's own docs:list script", (context) => {
  const dir = repo({
    "package.json": JSON.stringify({ name: "x", scripts: { "docs:list": "echo repo-owned-lister" } }),
    "package-lock.json": "{}",
    "docs/a.md": "# a\n",
  });
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const result = docs(dir);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /repo-owned-lister/);
});
