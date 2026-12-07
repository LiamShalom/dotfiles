#!/bin/bash
# UserPromptSubmit (Claude Code and Codex): Liam replied in the chat whose iOS build is on his phone,
# so that build counts as reviewed and the next queued build (ios-phone-push queues another chat's
# push until then) goes on the phone. Also hands a chat the note that its queued build has landed,
# and restarts the queue if builds wait while the phone is free (a delivery that failed midway).
#
# Runs on every prompt in every session: with no build held, no note and no queue, it is three
# glob tests and exits.
W="${IOS_PHONE_PUSH_DIR:-$HOME/.cache/sideshift-phone}"
hold="$W/hold.json"
shopt -s nullglob
notes=("$W"/notices/*)
queued=("$W"/queue/*)
[ -f "$hold" ] || [ ${#notes[@]} -gt 0 ] || [ ${#queued[@]} -gt 0 ] || exit 0

push="${IOS_PHONE_PUSH_BIN:-$HOME/.claude/bin/ios-phone-push}"
next() {
  # One waiting --next is enough; it delivers everything the free phone can take.
  if ! kill -0 "$(cat "$W/next.pid" 2>/dev/null)" 2>/dev/null; then
    nohup "$push" --next >>"$W/queue.log" 2>&1 </dev/null &
    echo $! >"$W/next.pid"
    disown
  fi
}
if [ ! -f "$hold" ] && [ ${#queued[@]} -gt 0 ]; then next; fi

input=$(cat)
sid=$(printf '%s' "$input" | jq -r '.session_id // empty' 2>/dev/null)
[ -n "$sid" ] || exit 0

if [ -f "$W/notices/$sid" ]; then
  cat "$W/notices/$sid"
  rm -f "$W/notices/$sid"
fi

[ -f "$hold" ] || exit 0
# Prompts that tools send are not Liam's reply. These are the openings of every prompt that a tool
# types into a chat here: task notifications and other tagged messages, recompact, loops, the
# finish judge, slack-eyes (bin/slack-eyes.mjs) and mail-watch (bin/mail-watch.mjs). A new tool that
# types prompts into chats adds its opening here.
prompt=$(printf '%s' "$input" | jq -r '.prompt // empty' 2>/dev/null)
case "$prompt" in
  "" | "<"* | "[SYSTEM"* | "Continue the work from"* | "You are compacting"* | "Summarize each unit below"* | \
  "Reply with"* | "LIVECHECK"* | "Call the "* | "Finish check"* | \
  "Mail arrived in"* | "A Slack message arrived in"* | "No mail from"* | "Nobody posted in"* | \
  "Liam asked for this chat back"* | "Liam put :"* | "Liam has now marked"* | "Liam moved this job"* | \
  "New messages in"* | "This session is now on Liam's Session Board"* | "Someone outside SideShift"* | \
  "Move this chat headless"* | "Another session (the job)"* | "The watcher could not"* | \
  "You are now on Opus"* | "You returned needs_liam"* | "Your reply has not been posted"* | "Your lesson topic"*) exit 0 ;;
esac

# The chat that holds the phone: one of its session ids, or the claude process it ran in, whose
# registry file follows the chat's current session id after a recompact or /clear.
match=$(jq -r --arg sid "$sid" '
  if ((.owner.sessions // []) | index($sid)) then "yes"
  else "\(.owner.pid // "")\t\(.owner.startedAt // "")" end' "$hold" 2>/dev/null)
if [ "$match" != yes ]; then
  IFS=$'\t' read -r pid started <<<"$match"
  registry="${IOS_PHONE_PUSH_REGISTRY:-$HOME/.claude/sessions}/$pid.json"
  [ -n "$pid" ] && [ -f "$registry" ] || exit 0
  [ "$(jq -r --arg sid "$sid" --arg st "$started" 'select(.sessionId == $sid and ((.startedAt|tostring) == $st)) | "yes"' "$registry" 2>/dev/null)" = yes ] || exit 0
fi

python3 -I "$(dirname "$(readlink -f "$push")")/ios-phone-push-queue.py" release "$W"
queued=("$W"/queue/*)
if [ ${#queued[@]} -gt 0 ]; then next; fi
exit 0
