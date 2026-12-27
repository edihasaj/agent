import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { advanceOrigin, fixture, syncScript } from "./support/agent-sync-fixture.mjs";

// A session for another GitHub account exports its own GH_TOKEN. gh's Git
// credential helper prefers it over the stored login, and GitHub then answers
// "repository not found" for the private manager checkout.
for (const mode of [["--auto"], [], ["--reconcile-only"]]) {
  test(`agent-sync ${mode.join(" ") || "(manual)"} ignores a GitHub token inherited from the session`, (context) => {
    const f = fixture(context);
    const realGit = spawnSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    const binDir = join(f.root, "bin");
    const log = join(f.root, "token.log");
    const report = `printf '%s:%s|%s\\n' "$0" "\${GH_TOKEN-unset}" "\${GITHUB_TOKEN-unset}" >> "$TOKEN_LOG"`;
    mkdirSync(binDir);
    writeFileSync(join(binDir, "git"), `#!/bin/sh\n${report}\nexec "$REAL_GIT" "$@"\n`);
    chmodSync(join(binDir, "git"), 0o755);
    if (mode[0] !== "--reconcile-only") advanceOrigin(f, "manager", "configuration.txt", "manager v2\n");

    const result = spawnSync(process.execPath, [syncScript, ...mode], {
      encoding: "utf8",
      env: {
        ...f.environment,
        PATH: `${binDir}:${f.environment.PATH}`,
        REAL_GIT: realGit,
        TOKEN_LOG: log,
        GH_TOKEN: "other-account",
        GITHUB_TOKEN: "other-account",
      },
    });

    assert.equal(result.status, 0, result.stderr);
    const seen = readFileSync(log, "utf8").trim().split("\n");
    assert.ok(seen.length > 3);
    for (const entry of seen) assert.match(entry, /:unset\|unset$/);
    assert.equal(readFileSync(join(f.home, "calls.txt"), "utf8"), "setup\ndoctor\n");
  });
}
