import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const script = resolve("scripts/sync-agent-skills.sh");

function run(args, home) {
  return spawnSync("bash", [script, "--public-only", ...args], {
    encoding: "utf8",
    env: { ...process.env, HOME: home, ANTIGRAVITY_HOME: join(home, ".gemini/config") },
  });
}

test("antigravity receives every skill and slash command as a workflow", (context) => {
  const home = mkdtempSync(join(tmpdir(), "skills-sync-"));
  context.after(() => rmSync(home, { recursive: true, force: true }));
  const result = run(["--registry", "antigravity"], home);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /registries=antigravity/);
  const skill = join(home, ".gemini/config/skills/web-search");
  assert.ok(lstatSync(skill).isSymbolicLink());
  assert.equal(readlinkSync(skill), resolve("skills/web-search"));
  const workflow = join(home, ".gemini/config/workflows/handoff.md");
  assert.equal(readlinkSync(workflow), resolve("docs/slash-commands/handoff.md"));
  assert.equal(existsSync(join(home, ".gemini/config/workflows/README.md")), false);
  assert.equal(run(["--check", "--registry", "antigravity"], home).status, 0);
});

test("default registries include antigravity", (context) => {
  const home = mkdtempSync(join(tmpdir(), "skills-sync-"));
  context.after(() => rmSync(home, { recursive: true, force: true }));
  const result = run([], home);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /antigravity/);
  assert.ok(existsSync(join(home, ".gemini/config/workflows/handoff.md")));
});

test("a selected registry without antigravity writes no workflows", (context) => {
  const home = mkdtempSync(join(tmpdir(), "skills-sync-"));
  context.after(() => rmSync(home, { recursive: true, force: true }));
  assert.equal(run(["--registry", "claude"], home).status, 0);
  assert.equal(existsSync(join(home, ".gemini/config/workflows")), false);
});

test("a generated copy of a command is replaced by the link, an edited one is kept", (context) => {
  const home = mkdtempSync(join(tmpdir(), "skills-sync-"));
  context.after(() => rmSync(home, { recursive: true, force: true }));
  const commands = join(home, ".claude/commands");
  mkdirSync(commands, { recursive: true });
  const source = readFileSync(resolve("docs/slash-commands/handoff.md"), "utf8");
  const body = source.slice(source.indexOf("\n---", 3) + 5);
  writeFileSync(join(commands, "handoff.md"), `---\ndescription: 'Agent handoff checklist.'\n---\n${body}`);
  writeFileSync(join(commands, "pickup.md"), "my own notes\n");

  const result = run(["--registry", "claude"], home);
  assert.equal(result.status, 1);
  assert.equal(readlinkSync(join(commands, "handoff.md")), resolve("docs/slash-commands/handoff.md"));
  assert.match(result.stderr, /kept non-symlink command: .*pickup\.md/);
  assert.doesNotMatch(result.stderr, /handoff\.md/);
  assert.equal(readFileSync(join(commands, "pickup.md"), "utf8"), "my own notes\n");
});
