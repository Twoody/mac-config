# first-day-install

First day install for mac users to have a complete working environment on day zero

## TODO

Update `sh` and initial command both here and in the wiki. Basically an `sh ${curl this-repop-url}` I think

## Claude config sync

Machine-agnostic Claude Code config lives in `claude/` and is symlinked into `~/.claude`
by `setup_claude` (runs in `first-day-install.sh`, or standalone:
`sh -c '. src/constants.sh; . src/install_scripts/claude-setup.sh; setup_claude'`).

- Edit `~/.claude/CLAUDE.md` or a synced command on any machine → the symlink writes into
  this repo → commit + push; `git pull` on other machines to sync.
- `templates/claude-settings.json` seeds `~/.claude/settings.json` on first run only.
- `claude/hooks/` is a reference library (test-safety guard, scoped lint) to copy into
  project repos' `.claude/hooks/` — not auto-installed.

### Trimming tools from Life sessions

`bin/claude-tools rm` denies the artifacts connector, `ScheduleWakeup` and `ReportFindings` in
`~/Life/.claude/settings.local.json` (`ScheduleWakeup` and `ReportFindings` measured at 2.6k
start tokens; artifacts an estimated ~6.5k, loaded only interactively). It reaches sessions and
launchd runs started in `~/Life`, not ones started inside a worktree, which has no local settings
file. `claude-tools add [artifacts]` brings them back. Open sessions follow within seconds,
so `! claude-tools add artifacts` works mid-session. No args lists what's denied.

### 1Password with Claude

- Install `op` (`brew install 1password-cli`). Agents run it as service accounts whose tokens
  sit in Keychain (`op-job-fit-apply`, `op-household`), so no Touch ID prompts.
- Website sign-ins use Chrome autofill: Claude opens the sign-in page, lets autofill fill it and
  clicks Sign In. Clicking into a login field opens 1Password's inline menu, which blocks Claude in Chrome.
- Don't install the "1Password Developer Tools" plugin (claude.ai, Desktop or Claude Code). Its
  `1password-mcp` writes into 1Password's group container, so macOS asks "claude would like to
  access data from other apps" every time Claude Desktop starts a session, and Allow doesn't
  stick. If it's installed through claude.ai, remove it in Claude Desktop's plugin settings;
  turning it off in `~/.claude/settings.json` doesn't stop Desktop's sessions.

## Disk guard

`bin/disk-guard.sh` runs hourly via launchd and **only notifies — it never deletes**. It warns
when free space drops below 25G or a watched log dir exceeds 2048MB.

Installed by `setup_diskguard` (runs in `first-day-install.sh`, or standalone:
`sh -c '. src/constants.sh; . src/install_scripts/diskguard-setup.sh; setup_diskguard'`).

- `launchd/com.twoody.diskguard.plist` is symlinked into `~/Library/LaunchAgents`, so a
  `git pull` updates the guard on every machine. The plist has no hardcoded `/Users/<name>`:
  launchd won't expand `~` or `$VAR` in `ProgramArguments`, so it runs `sh -c` and lets the
  shell expand `$HOME`.
- Add directories to watch via `WATCH_DIRS` in the script. Missing dirs are skipped silently,
  so the list is safe on a machine that doesn't have those apps.
- Why it exists: a runaway third-party log writer (Reolink, ~23G in two hours) filled the disk
  to 99% and took Docker Desktop down with it — the engine crash-loops when its VM can't write,
  which looks nothing like a disk problem. Prune commands are in the script's header.

`bin/tymbr-morning.sh` emails the Tymbr morning report (Umami, GA4, Search Console, Sentry, the box's KPI email)
daily at 06:30, retried hourly to 12:30 while offline or after an API error, via `launchd/com.twoody.tymbr-morning.plist` (symlinked into `~/Library/LaunchAgents`; fires on
wake), and writes the weekly analytics digest on Mondays. It lives here because the tymbr checkout flips branches.
Install: `ln -s ~/install-scripts/launchd/com.twoody.tymbr-morning.plist ~/Library/LaunchAgents/ && launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.twoody.tymbr-morning.plist`.

`bin/disk-cleanup.sh` runs weekly (Monday 10:00, or on wake if the Mac was asleep) and
**does delete**: Chrome `code_sign_clone` dirs older than a day (chrome-devtools-mcp leaves one
per launch) and Docker images, stopped containers, networks and build cache older than 7 days.
It never prunes Docker volumes. `setup_diskguard` installs it too. Log: `/tmp/disk-cleanup.log`.
