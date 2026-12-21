import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const sweep = resolve("bin/worktree-sweep");

function setup(context) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "worktree-sweep-test-")));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const env = {
    ...process.env, HOME: root, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.test", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.test",
  };
  const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const remote = join(root, "remote.git");
  const repo = join(root, "repo");
  execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", remote], { env });
  execFileSync("git", ["init", "--quiet", "-b", "main", repo], { env });
  writeFileSync(join(repo, ".gitignore"), "node_modules/\n.env\n.private/\n");
  writeFileSync(join(repo, "a.txt"), "one\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "first");
  git(repo, "remote", "add", "origin", remote);
  git(repo, "push", "-q", "-u", "origin", "main");
  const add = (name) => {
    const path = join(root, "trees", name);
    git(repo, "worktree", "add", "-q", "-b", name, path);
    return path;
  };
  const run = (...args) => spawnSync(sweep, ["--repo", repo, "--min-idle-hours", "0", ...args], { env, encoding: "utf8" });
  return { root, repo, env, git, add, run };
}

test("a dry run changes nothing and --apply removes only saved worktrees", (context) => {
  const { add, run } = setup(context);
  const clean = add("clean");
  const draft = add("draft");
  writeFileSync(join(draft, "a.txt"), "unsaved\n");
  const dry = run();
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /Dry run: 1 remove, 0 archive, 1 keep/u);
  assert.ok(existsSync(clean));
  const applied = run("--apply");
  assert.equal(applied.status, 0, applied.stderr);
  assert.ok(!existsSync(clean));
  assert.ok(existsSync(draft));
});

test("content held only by a local snapshot ref or branch does not count as saved", (context) => {
  const { add, git, repo, run } = setup(context);
  const draft = add("draft");
  writeFileSync(join(draft, "a.txt"), "only local\n");
  git(draft, "commit", "-qam", "local only");
  git(repo, "update-ref", "refs/tool/snapshots/1", git(draft, "rev-parse", "HEAD"));
  assert.match(run().stdout, /keep .*1 file not on the remote: a\.txt/u);
});

test("work that landed under another commit counts as saved", (context) => {
  const { add, git, repo, run } = setup(context);
  const feature = add("feature");
  writeFileSync(join(feature, "b.txt"), "feature\n");
  git(feature, "add", "-A");
  git(feature, "commit", "-qm", "feature");
  writeFileSync(join(repo, "b.txt"), "feature\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "feature, squashed");
  git(repo, "push", "-q");
  assert.match(run().stdout, /remove .*everything is on the remote/u);
});

test("--archive saves tracked, untracked and committed drafts, and the bundle restores them", (context) => {
  const { root, add, env, git, repo, run } = setup(context);
  const draft = add("draft");
  writeFileSync(join(draft, "committed.txt"), "committed draft\n");
  git(draft, "add", "-A");
  git(draft, "commit", "-qm", "draft");
  writeFileSync(join(draft, "a.txt"), "edited draft\n");
  mkdirSync(join(draft, "new"));
  writeFileSync(join(draft, "new", "file name.txt"), "untracked draft\n");
  const store = join(root, "archive");
  const result = run("--apply", "--archive", store);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!existsSync(draft));
  assert.equal(git(repo, "for-each-ref", "refs/worktree-sweep"), "");
  const bundle = readdirSync(store).find((name) => name.endsWith(".bundle"));
  assert.ok(readdirSync(store).some((name) => name.endsWith(".tsv")));
  const restored = join(root, "restored");
  execFileSync("git", ["clone", "-q", join(root, "remote.git"), restored], { env });
  git(restored, "fetch", "-q", join(store, bundle), "refs/worktree-sweep/*:refs/heads/restored/*");
  const ref = git(restored, "for-each-ref", "--format=%(refname)", "refs/heads/restored");
  assert.equal(git(restored, "show", `${ref}:a.txt`), "edited draft");
  assert.equal(git(restored, "show", `${ref}:committed.txt`), "committed draft");
  assert.equal(git(restored, "show", `${ref}:new/file name.txt`), "untracked draft");
});

test("a failed archive removes nothing", (context) => {
  const { root, add, run } = setup(context);
  const clean = add("clean");
  const draft = add("draft");
  writeFileSync(join(draft, "a.txt"), "unsaved\n");
  writeFileSync(join(root, "not-a-folder"), "");
  assert.equal(run("--apply", "--archive", join(root, "not-a-folder")).status, 2);
  assert.ok(existsSync(draft) && existsSync(clean));
});

test("ignored files block removal unless they are build output, a copy, or named", (context) => {
  const { add, repo, run } = setup(context);
  const tree = add("tree");
  mkdirSync(join(tree, "node_modules"));
  writeFileSync(join(tree, "node_modules", "x"), "x");
  writeFileSync(join(repo, ".env"), "A=1\n");
  writeFileSync(join(tree, ".env"), "A=1\n");
  assert.match(run().stdout, /^remove /mu);
  writeFileSync(join(tree, ".env"), "A=2\n");
  assert.match(run().stdout, /^keep .*ignored files would be lost: \.env/mu);
  writeFileSync(join(tree, ".env"), "A=1\n");
  mkdirSync(join(tree, ".private"));
  writeFileSync(join(tree, ".private", "key"), "k");
  assert.match(run().stdout, /^keep .*ignored files would be lost: \.private\//mu);
  assert.match(run("--discard-ignored", ".private").stdout, /^remove /mu);
});

test("busy, locked and recently changed worktrees are kept", async (context) => {
  const { add, git, repo, env, run } = setup(context);
  const busy = add("busy");
  const child = spawn("sleep", ["30"], { cwd: busy, stdio: "ignore" });
  context.after(() => child.kill());
  await new Promise((done) => child.once("spawn", done));
  git(repo, "worktree", "lock", add("locked"));
  const output = run().stdout;
  assert.match(output, /^keep .*trees\/busy .*a process is running in it/mu);
  assert.match(output, /^keep .*trees\/locked .*locked/mu);
  child.kill();
  await new Promise((done) => child.once("exit", done));
  const recent = spawnSync(sweep, ["--repo", repo], { env, encoding: "utf8" });
  assert.match(recent.stdout, /^keep .*trees\/busy .*changed 0\.0 h ago/mu);
});

test("bad input is refused before anything is inspected", (context) => {
  const { run } = setup(context);
  assert.equal(run("--nope").status, 2);
  assert.equal(run("--min-idle-hours", "soon").status, 2);
  assert.equal(run("--remote", "missing").status, 0, "no linked worktrees means nothing to check");
});
