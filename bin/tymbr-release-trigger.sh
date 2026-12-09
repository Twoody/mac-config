#!/bin/sh
# Tymbr release trigger. When a release lands on main, run Phase B of the tymbr store-release skill (post-merge:
# build the apps from the merge commit, wait for the deploy, submit, docs PR) as a headless claude -p.
# launchd (launchd/com.twoody.tymbr-release-trigger.plist, symlinked into ~/Library/LaunchAgents) runs it every 10
# minutes, and a run missed while the Mac slept fires on wake. It lives here, not in the tymbr repo, because that
# checkout flips branches. Builds run in the tymbr worktree .claude/worktrees/release-trigger, never the main checkout.
#
# A release = origin/main's root package.json version changed since the last SHA handled; any other merge only moves
# that SHA. Store submits stay OFF until $state/submit exists (touch it after one attended run of both store write
# paths); a release PR's manual-release label turns them off for that release either way.
#
# State: ~/.local/state/tymbr-release-trigger/ (last-sha, lock/, submit, dry-run, aws-blocked).
# Log: ~/Library/Logs/tymbr-release-trigger.log; each run's report: ~/Library/Logs/tymbr-release-trigger/.
# Test without launching claude: DRY_RUN=1 sh <this file>, or touch $state/dry-run so launchd's own runs are dry.
# Replay a merge: write its parent's SHA to $state/last-sha.
case ${XPC_SERVICE_NAME-} in com.twoody.*) touch "$HOME/Library/Logs/$XPC_SERVICE_NAME.ran" ;; esac  # when launchd last ran this, for the life-hud mod
PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin
AWS_PROFILE=claude   # launchd has no shell env; the ClaudeOps SSO role reads SSM
# A dead connection fails in about a minute instead of hanging: on 2026-12-09 an ls-remote's ssh waited 5 hours,
# and launchd starts no new run while one is running.
GIT_SSH_COMMAND='ssh -o ConnectTimeout=20 -o ServerAliveInterval=15 -o ServerAliveCountMax=4'
export PATH AWS_PROFILE GIT_SSH_COMMAND
repo="$HOME/workspace/personal/tymbr" state="$HOME/.local/state/tymbr-release-trigger"
out="$HOME/Library/Logs/tymbr-release-trigger" wt="$HOME/workspace/personal/tymbr/.claude/worktrees/release-trigger"
mkdir -p "$state" "$out"
exec >>"$HOME/Library/Logs/tymbr-release-trigger.log" 2>&1
log() { echo "$(date '+%F %H:%M') $*"; }
c9() { echo "$1" | cut -c1-9; }
notify() { osascript -e "display notification \"$(printf %s "$1" | tr -d '"\\' | cut -c1-150)\" with title \"Tymbr release trigger\""; }

# One run at a time: a release run outlasts the 10-minute interval.
if ! mkdir "$state/lock" 2>/dev/null; then
  pid=$(cat "$state/lock/pid" 2>/dev/null)
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then exit 0; fi
  log "stale lock (pid ${pid:-unknown} is gone), taking it"
fi
echo $$ >"$state/lock/pid"
trap 'rm -f "$state/lock/pid"; rmdir "$state/lock"' EXIT

sha=$(git -C "$repo" ls-remote origin refs/heads/main 2>/dev/null | cut -f1)
if [ -z "$sha" ]; then   # offline or auth: retry next time, log once
  [ -e "$state/unreachable" ] || { log "can't reach origin (git ls-remote failed)"; touch "$state/unreachable"; }
  exit 0
fi
rm -f "$state/unreachable"
last=$(cat "$state/last-sha" 2>/dev/null)
if [ -z "$last" ]; then echo "$sha" >"$state/last-sha"; log "first run: watching main from $sha"; exit 0; fi
[ "$sha" = "$last" ] && exit 0

git -C "$repo" fetch -q origin main || { log "fetch failed; retrying next time"; exit 0; }
ver() { git -C "$repo" show "$1:package.json" | sed -n 's/^  "version": "\([^"]*\)".*/\1/p' | head -1; }
new=$(ver "$sha") old=$(ver "$last")
if [ "$new" = "$old" ]; then
  echo "$sha" >"$state/last-sha"; log "main $(c9 "$last")..$(c9 "$sha"): still $new, not a release"; exit 0
fi
# The release commit is the newest in the range that touched the root package.json (later merges ride along unbuilt).
rel=$(git -C "$repo" log -1 --format=%H "$last..$sha" -- package.json)
short=$(c9 "$rel")
if [ -e "$state/submit" ]; then sub=on
  submit="Store submits are ON: submit as the skill says (a manual-release label on the release PR still turns them off)."
else sub=off
  submit="Store submits are OFF for this run: do not submit to either store. Stop before step 8 as step 7's no-submit rule says."
fi

# The deploy gate reads SSM. Expired SSO: tell Tanner once and retry each poll without moving last-sha, so his
# `aws sso login` is all it takes to continue.
if ! aws sts get-caller-identity >/dev/null 2>&1; then
  if [ "$(cat "$state/aws-blocked" 2>/dev/null)" != "$rel" ]; then
    echo "$rel" >"$state/aws-blocked"; log "$new ($short): AWS SSO expired, waiting for aws sso login"
    notify "Tymbr $new merged. AWS SSO expired: run aws sso login --sso-session tanner and it continues"
  fi
  exit 0
fi
rm -f "$state/aws-blocked"

if [ -n "${DRY_RUN:-}" ] || [ -e "$state/dry-run" ]; then
  log "DRY RUN: would run Phase B for $old -> $new at $short (submits $sub); last-sha not moved"; exit 0
fi
echo "$sha" >"$state/last-sha"   # before the run: a failure notifies once instead of retrying every 10 minutes

if [ -d "$wt" ]; then git -C "$wt" checkout -q -f --detach "$rel"   # the trigger's own worktree: -f is safe
else git -C "$repo" worktree add -q --detach "$wt" "$rel"; fi || { log "$new: worktree checkout failed"; notify "Tymbr $new: worktree checkout failed"; exit 1; }

report="$out/$new-$short.md"
# Prompt goes through a file: a heredoc inside $(...) trips macOS's bash-3.2 /bin/sh on quotes and parens.
cat >"$out/.prompt" <<EOF
Unattended Tymbr release run, started by the launchd merge trigger: nobody is watching, so never ask or wait for an
answer; when something needs Tanner, stop and say so in the report. Release $new merged to main as $rel.

Read .claude/skills/store-release/SKILL.md (this directory is its worktree, already checked out at $rel) and do its
Phase B in post-merge mode, with <X.Y.Z> = $new and <sha> = $rel, then its step 11 docs PR. Skip Phase A: the release
PR is already merged. Follow the skill's Guardrails, and CLAUDE.md's rules on tests and releases.
$submit

Your final reply is saved as the run's report: the skill's Report section, then one last line, "DONE: <one line>" if
Phase B finished, or "STOPPED: <reason>" if it stopped early.
EOF
log "$new ($short): starting claude -p, submits $sub, report $report"
cd "$wt" || exit 1
claude -p --model opus --permission-mode auto --allowedTools \
  "Bash(git *)" "Bash(gh *)" "Bash(node bin/*)" "Bash(npm ci*)" "Bash(sh bin/*)" "Bash(xcodebuild *)" \
  "Bash(pod install*)" "Bash(aws ssm get-parameter *)" "Bash(aws sts get-caller-identity*)" "Bash(curl *)" \
  -- "$(cat "$out/.prompt")" </dev/null >"$report" 2>&1
rc=$?
end=$(tail -1 "$report")
log "$new: claude exited $rc: $end"
case "$end" in
  DONE:*) notify "Tymbr $new: ${end#DONE: }" ;;
  *) notify "Tymbr $new needs you: ${end:-claude exited $rc}" ;;
esac
