- don't make extensive md files for everything

## Shell and scheduling
- This is macOS: the `timeout` command is not available by default, and shell aliases can shadow standard
  commands. Use `command <name>` or full paths in check scripts.
- Do not put a new skill or script on a recurring schedule unless I explicitly ask. Propose the schedule first.

## Debugging discipline
- Before editing any fix: gather evidence and state a root-cause hypothesis. No code changes
  until the cause is established — wrong-hypothesis first fixes cost more than the investigation.
- Bug fixes include a regression test that fails against the buggy code and passes after; run both to confirm.
- Green tests ≠ fixed: reproduce the original symptom in the running app/container (or prod signal)
  and confirm it's gone before declaring a bug resolved.

## Keep diffs task-scoped
- Run eslint --fix (or any formatter) only on files you edited. If a fixer reformats unrelated
  files, revert that churn before committing.

## Output hygiene
- Large outputs (digests, audits, plans, reports): write to the target file incrementally as
  sections complete; keep chat replies to a few short paragraphs. Giant single replies have
  aborted whole sessions on output-token limits.
- MEMORY.md index entries stay one short line (~120 chars); details belong in the memory file body.

## Preflight
- Before PR/review/GitHub work, verify `gh auth status`.
- Prefer absolute paths — cwd can reset between Bash calls; verify location before greps/builds.
- Remote/prod shell commands must be POSIX-sh-safe (no bash-only `source`; use `. ./file`).
- The Bash tool runs zsh: an unquoted `$VAR` is never split, so `for f in $FILES` runs once. Loop over literal quoted paths, and check `git log`, `git status` or `ls` before reporting that a loop did its work.

## AWS
- Sessions run as SSO role ClaudeOps (`AWS_PROFILE=claude`): reads anywhere, writes only tymbr releases (ECR
  `tymbr-*`, `/tymbr/prod/version-*`, Lightsail ports). Any other write, `terraform apply` included: ask once to
  use admin, then run it yourself with `--profile admin` (`AWS_PROFILE=admin terraform apply`); never hand the
  step to Tanner. Ask before a write, not after an AccessDenied, so a terraform apply can't half-land.
  Expired token: he runs `! aws sso login --sso-session tanner`.

## Long-running jobs
- Any local job expected to exceed ~45 minutes (builds, prerenders, full sweeps): detach with
  `nohup … & disown` from a quick foreground command — background Bash tasks are killed at ~1h
  regardless of health — or split into shorter runs.

## Waiting on CI and deploys
- When waiting on CI or a deploy, name the exact run you are waiting on. If it stays queued unexpectedly,
  check githubstatus.com and tell me right away instead of waiting for me to ask. Do not estimate a
  completion time during an outage.

## Parallel subagents
- Follow the /sdd contract (~/.claude/commands/sdd.md): strictly disjoint file scopes per agent,
  scoped tests only (never each other's suites), hermetic mocks, controller-verified integration.
- Workflow scripts: set `model` on every `agent()` call (Sonnet for research, fetches and records; Opus where
  judgment or final writing needs it). Agents left unset inherit the session, and a Fable session costs 2x Opus.
