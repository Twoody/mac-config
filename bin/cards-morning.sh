#!/bin/sh
# Cards (cardboard2.com) morning report, emailed daily at 06:35 by launchd (launchd/com.twoody.cards-morning.plist,
# symlinked into ~/Library/LaunchAgents; a run missed while the Mac slept fires on wake). Port of tymbr-morning.sh;
# 06:35 so it doesn't overlap Tymbr's run. Lives here, not in the cards repo, because that checkout flips branches.
# Mondays it first writes the weekly /analytics-digest into the repo (untracked; it rides the next release commit).
# Then a Sonnet run pulls Umami and Search Console through the repo's bin/ scripts, CI through gh, and the box's
# "Cards box report" email (bin/lightsail/daily-report.sh) from Gmail, and mails the report to the owner.
# Log: ~/Library/Logs/cards-morning.log; reports: ~/Library/Logs/cards-morning/.
# Retries: launchd also fires it hourly to 12:35. A run stops at once when today's copy is sent or failed for
# a reason a retry won't fix; while api.anthropic.com is unreachable it logs and leaves the next hour to try (the
# offline mornings of 2026-12-18 and 2026-12-19 lost the report), and it reruns a copy that ended in an API error.
# Tests: node --test bin/morning.test.mjs
# Test: launchctl kickstart -k gui/$(id -u)/com.twoody.cards-morning   (WEEKLY=1 sh <this file> also runs the digest)
case ${XPC_SERVICE_NAME-} in com.twoody.*) touch "$HOME/Library/Logs/$XPC_SERVICE_NAME.ran" ;; esac  # when launchd last ran this, for the life-hud mod
PATH=${STUB_BIN:+$STUB_BIN:}/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin   # STUB_BIN: the tests' stubs
export PATH
exec >>"$HOME/Library/Logs/cards-morning.log" 2>&1
repo="$HOME/workspace/personal/cards" out="$HOME/Library/Logs/cards-morning" to=tannerlwoody@gmail.com
mkdir -p "$out"
cd "$repo" || exit 1
notify() { osascript -e "display notification \"$1 (see ~/Library/Logs/cards-morning.log)\" with title \"Cards morning report\""; }
mid() { date -j -v"$1"d -v0H -v0M -v0S +%s000; }   # local midnight $1 days from today, epoch ms
day=$(date +%F) yday=$(date -v-1d +%F) t0=$(mid -0) y0=$(mid -1) w0=$(mid -7) p0=$(mid -14)
last_hour=12   # the plist's last hourly try
if [ -s "$out/$day.md" ]; then   # sent today, or failed in a way a retry won't fix: nothing to do
  case $(tail -1 "$out/$day.md") in "API Error"*) ;; *) exit 0 ;; esac
fi
if ! curl -s -o /dev/null --max-time 20 https://api.anthropic.com/; then
  echo "$(date '+%F %H:%M') offline: api.anthropic.com unreachable, so the next hourly run retries"
  [ "$(date +%H)" -lt "$last_hour" ] || notify "not sent today: offline through the last try"
  exit 0
fi
echo "$(date '+%F %H:%M') start"

weekly=; { [ "$(date +%u)" = 1 ] || [ -n "${WEEKLY:-}" ]; } && weekly="- Weekly: read docs/analytics-digests/$day.md if it exists and add its Summary, its Recommended focus and the path."
if [ -n "$weekly" ] && [ ! -s "docs/analytics-digests/$day.md" ]; then   # a retry keeps the digest an earlier try wrote
  claude -p --model opus --permission-mode auto "/analytics-digest Unattended run: nobody is watching, never ask. \
Use the bin/ scripts; the umami and gsc MCP servers are not configured. Write only docs/analytics-digests/$day.md \
and don't commit." </dev/null || notify "weekly digest failed"
  [ -s "docs/analytics-digests/$day.md" ] || notify "weekly digest not written"
fi

U=/api/websites/2dace069-4e86-4090-9327-40c2b3606db9
R="affiliate_click_tcgplayer&propertyName=potential_revenue"
# Prompt goes through a file: a heredoc inside $(...) trips macOS's bash-3.2 /bin/sh on quotes and parens.
cat >"$out/.prompt" <<EOF
Unattended Cards (cardboard2.com) morning report for $yday. Nobody is watching: never ask or wait for confirmation;
a partial report beats none. Write no files and change nothing except the one email and the one archive below.
Volumes are small, so give absolute numbers and no day-over-day percentages. If a source errors, mark it FAIL with a
few words why and carry on.

Run each command exactly as written (from $repo). Windows are fixed local midnights in epoch ms: yesterday
$y0-$t0, last 7 full days $w0-$t0, the 7 before $p0-$w0.

1. Umami (pageviews are inflated: Browse search counts a pageview per keystroke, so lead with visitors and visits):
   node bin/umami.mjs get "$U/stats?startAt=$y0&endAt=$t0"
   node bin/umami.mjs get "$U/stats?startAt=$w0&endAt=$t0"        (its "comparison" is the prior 7 days)
   node bin/umami.mjs get "$U/metrics?type=event&startAt=$y0&endAt=$t0&limit=60"
   node bin/umami.mjs get "$U/metrics?type=event&startAt=$w0&endAt=$t0&limit=60"
   node bin/umami.mjs get "$U/metrics?type=event&startAt=$p0&endAt=$w0&limit=60"
   node bin/umami.mjs get "$U/metrics?type=referrer&startAt=$w0&endAt=$t0&limit=10"
   node bin/umami.mjs get "$U/metrics?type=path&startAt=$y0&endAt=$t0&limit=10"
   node bin/umami.mjs get "$U/event-data/values?startAt=$y0&endAt=$t0&event=$R"
   node bin/umami.mjs get "$U/event-data/values?startAt=$w0&endAt=$t0&event=$R"
   (potential_revenue = sum of value x total over the rows; if this endpoint errors, give clicks only)
2. Search Console (data lags about 2 days: name the last date that has data):
   node bin/ga4.mjs gsc:query --days 16 --dimensions date --limit 20
   node bin/ga4.mjs gsc:query --days 7 --dimensions query --limit 10
3. CI: gh run list --repo Twoody/cards --limit 30 --json workflowName,displayTitle,conclusion,createdAt
   Keep runs created in the last 24 h whose conclusion is failure, cancelled or timed_out.
4. Prod KPIs: Gmail search_threads with query: from:no-reply@cardboard2.com subject:"Cards box report" newer_than:2d
   Use the thread whose subject ends in $yday (get_thread), and condense its numbers. None: "box report: not received".

Then send ONE email with mcp__claude_ai_Gmail__send_message to $to, subject "Cards morning $yday: <one-line
headline>", plain text, at most about 30 lines, plain bullets and no tables:
- First line: Sources: Umami OK | GSC OK | CI OK | Box KPIs OK (FAIL or n/a + why)
- Web (Umami): yesterday visitors/visits/pageviews; last 7 vs prior 7; top referrers; any unusual path
- Funnel (Umami events): yesterday and 7 vs prior 7 for signup_started, signup_completed, first_card_added,
  collection_add_card, first_deck_created, deck_created, import_started, import_success, import_failed
- Money (Umami events): affiliate_click_tcgplayer and summed potential_revenue (3% estimate), price_viewed
- Search intent: search_performed and search_no_results (7 vs prior 7); any event seen this week that wasn't the week before
- Search (GSC): 7 vs prior 7 clicks and impressions; top 3 queries
- Prod (box report): new users, sign-ins, cards added, decks, contact submissions, scraper and backup status
- CI: failed or cancelled runs in the last 24 h, or "all green"
- Watch: one or two lines on what changed meaningfully, or "Nothing unusual." Only restate moves shown in the
  bullets above, with their numbers; never explain one source's change with another source's.
$weekly

After the send succeeds, add the INBOX label to the message you sent (label_message, labelIds ["INBOX"]): mail
sent to yourself lands only in Sent otherwise. Then archive the box report thread (unlabel_thread, label INBOX), if
there was one.
The email body ends at the Watch line (or the Weekly lines). Before send_message, reread the draft: it holds no
placeholder or SENT line, and every Watch claim matches a number above it. Write the SENT line only after
send_message returns, and only in your final reply.
Your final reply is saved as the local copy: the exact email body, any notes, then a last line "SENT <message id>" only if
send_message returned success, otherwise a last line "NOT SENT: <reason>".
EOF
claude -p --model sonnet --permission-mode auto --disallowedTools "Write Edit NotebookEdit" --allowedTools \
  "Bash(node bin/umami.mjs *)" "Bash(node bin/ga4.mjs *)" "Bash(gh run list *)" \
  mcp__claude_ai_Gmail__send_message mcp__claude_ai_Gmail__search_threads mcp__claude_ai_Gmail__get_thread \
  mcp__claude_ai_Gmail__unlabel_thread mcp__claude_ai_Gmail__label_message \
  -- "$(cat "$out/.prompt")" </dev/null >"$out/$day.md"
grep -q 'PLACEHOLDER\|<message id>' "$out/$day.md" && notify "sent email has a placeholder line"
last=$(tail -1 "$out/$day.md")
case "$last" in
  SENT*) ;;
  "API Error"*) if [ "$(date +%H)" -lt "$last_hour" ]; then echo "$(date '+%F %H:%M') API error, so the next hourly run retries"
    else notify "email not sent: $(echo "$last" | tr -d '"\\\\' | cut -c1-80)"; fi ;;
  *) notify "email not sent: $(echo "$last" | tr -d '"\\\\' | cut -c1-80)" ;;
esac
echo "$(date '+%F %H:%M') done: $last"
