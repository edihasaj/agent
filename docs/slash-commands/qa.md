---
summary: 'Run a project QA playbook through Probeport from any chat, then fix or report.'
description: 'Run project QA from its Probeport playbook (start, follow, fix-loop, learn).'
read_when:
  - Asked to test, QA, verify, or check a project end to end.
  - Editing the /qa command or the Probeport chat workflow.
---
# /qa

Purpose: test a project the way Edi always wants it tested, without him repeating
the rules. Each project's rules live in its Probeport playbook
(`~/Projects/manager/qa/playbooks/<repo>.json`): stages, test data, host,
denials, required evidence, and how much autonomy the run has.

Arguments: `/qa <repo> [scenario or stage] [extra instruction]`. With no repo,
use the current repository's name.

## Steps

1. Read the playbook. With the `probeport` MCP: `qa_playbook {repository}`.
   Without it: `probeport playbook show <repo>`. No playbook yet: say so, run
   `probeport run change --repo <repo>` (or `explore` with a URL), and offer
   to draft one with the `qa-playbooks` skill.
2. Start the run. MCP: `qa_run {repository, scenario?, stage?, instruction?}`.
   CLI: `probeport run playbook --repo <repo> [--scenario s] [--stage id]
   [--remote] --json`. The playbook's `host` decides the machine; `--remote`
   dispatches there over ssh. Production stages run only when named with
   `stage` or `include_production` and Edi asked for production.
3. Follow it. MCP: `qa_status {job_id}` until it is no longer `running`; do not
   poll faster than every few minutes. CLI: the command returns when done.
4. Act on the result, as `qa_status.next` says:
   - pass: report the evidence paths and the playbook's `post` steps.
   - fail with `autonomy.mode = fix-loop`: fix the findings in the repository,
     run its gate, commit and push, then run again. Stop when the iteration
     budget is spent and report what is still failing.
   - fail with `verify`: report the findings; change code only if asked.
   - blocked: say exactly what Edi must provide.
5. Learn. When Edi corrects how a project must be tested ("use the test
   company", "run it on Studio", "never sync everyone"), record it:
   MCP `qa_feedback {repository, reason, changes}`, CLI
   `probeport playbook propose --repo <repo> --reason "..." --changes-json '[...]'`.
   Low-risk changes apply at once; risky ones (writes, allow lists, secrets,
   production, removed denials, autonomy) wait for Edi:
   `probeport playbook approve <id>`. Never approve on Edi's behalf. Also
   capture the correction in Recall. Commit changed playbooks in
   `~/Projects/manager` with `committer`.

Rules: never put credential values in instructions or feedback (1Password
references only); never dispatch paid CI or publish anything from a QA run.

Source of truth: `docs/slash-commands/qa.md`. Probeport docs:
`~/Projects/wieldr/engines/probeport/docs/PLAYBOOKS.md` and `docs/MCP.md`.
