#!/bin/bash
# Tests the phone queue of ios-phone-push and the phone-build-reviewed hook with fake deliveries:
# nothing is built, installed or published. Run: bash ~/.claude/bin/ios-phone-push-queue.test.sh
set -uo pipefail
BIN="$(dirname "$(readlink -f "$0")")"
HOOK="$BIN/../hooks/phone-build-reviewed.sh"
T=$(mktemp -d)
trap '[ $fail = 0 ] && rm -rf "$T" || { echo "kept $T"; cat "$T/w/queue.log"; }' EXIT
export IOS_PHONE_PUSH_DIR="$T/w" IOS_PHONE_PUSH_REGISTRY="$T/registry" IOS_PHONE_PUSH_FAKE_DELIVER="$T/delivered"
export IOS_PHONE_PUSH_TEST_APP="$T/SideShift.app"
mkdir -p "$T/w" "$T/registry" "$IOS_PHONE_PUSH_TEST_APP"
echo app >"$IOS_PHONE_PUSH_TEST_APP/Info.plist"
: >"$T/delivered"
unset CODEX_THREAD_ID IOS_PHONE_PUSH_LOCKED IOS_PHONE_PUSH_OWNER
fail=0
check() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1 [delivered=$(delivered) queue=$(ls "$T/w/queue" 2>/dev/null | paste -sd" " -) hold=$([ -f "$T/w/hold.json" ] && jq -r .label "$T/w/hold.json")]"; fail=1; fi; }
push() { CLAUDE_CODE_SESSION_ID="$1" IOS_PHONE_PUSH_LABEL="$2" "$BIN/ios-phone-push" 2>&1; }
prompt() { jq -nc --arg s "$1" --arg p "$2" '{session_id:$s,prompt:$p}' | HOME="$T/home" bash "$HOOK"; }
delivered() { paste -sd, - <"$T/delivered" | sed -E 's/ [0-9]+//g'; }
# Waits until the background delivery has also recorded the build as the one on the phone.
wait_for() { for _ in $(seq 1 240); do [ "$(delivered)" = "$1" ] && [ "$(jq -r .label "$T/w/hold.json" 2>/dev/null)" = "${1##*,}" ] && return 0; sleep 0.25; done; return 1; }
# The hook runs ~/.claude/bin/... : point a fake home at this checkout's scripts.
mkdir -p "$T/home/.claude/bin"
ln -s "$BIN/ios-phone-push" "$T/home/.claude/bin/ios-phone-push"
ln -s "$BIN/ios-phone-push-queue.py" "$T/home/.claude/bin/ios-phone-push-queue.py"

out=$(push A a1)
check "first push goes straight on the phone" '[ "$(delivered)" = a1 ] && [[ $out == *"a1 build"*"on the phone"* ]]'
out=$(push B b1)
check "another chat's push is queued, not delivered" '[ "$(delivered)" = a1 ] && [[ $out == *QUEUED*"a1 build"*"Liam has not replied"* ]]'
out=$(push A a2)
check "the holder's own new build replaces its own at once" '[ "$(delivered)" = a1,a2 ] && [[ $out == *"a2 build"*"on the phone"* ]] && [ "$(jq -r .label "$T/w/hold.json")" = a2 ]'
push C c1 >/dev/null
push B b2 >/dev/null
check "a chat's newer queued build keeps its place in the queue" '[ "$(ls "$T/w/queue" | wc -l | tr -d " ")" = 2 ] && "$BIN/ios-phone-push" --status | grep -A1 "Queued: 2" | grep -q "b2 build"'
prompt B "looks good" >/dev/null
check "a reply in a queued chat does not free the phone" '[ -f "$T/w/hold.json" ]'
prompt A "<task-notification>done</task-notification>" >/dev/null
check "a task notification in the holder's chat is not a reply" '[ -f "$T/w/hold.json" ] && [ "$(delivered)" = a1,a2 ]'
prompt A "ok that works, merge it" >/dev/null
check "Liam's reply in the holder's chat installs the next queued build" 'wait_for a1,a2,b2'
check "...and only that one" 'sleep 1; [ "$(delivered)" = a1,a2,b2 ] && [ "$(ls "$T/w/queue" | wc -l | tr -d " ")" = 1 ]'
note=$(prompt B "what is on my phone?")
check "the queued chat gets a note that its build landed, once" '[[ $note == *"queued iOS build (b2"* ]] && [ ! -e "$T/w/notices/B" ]'
check "...and that reply counts as reviewing it, so the last build goes on" 'wait_for a1,a2,b2,c1'
prompt C "thanks" >/dev/null
check "with the queue empty and the build reviewed, the phone is free" '[ ! -f "$T/w/hold.json" ]'
push D d1 >/dev/null
check "a push to a free phone installs at once" '[ "$(delivered)" = a1,a2,b2,c1,d1 ]'

# A chat that recompacts gets a new session id; its claude process (registry file) links the two.
echo "{\"sessionId\":\"E-old\",\"startedAt\":42}" >"$T/registry/$$.json"
prompt D "fine" >/dev/null
env -u CLAUDE_CODE_SESSION_ID IOS_PHONE_PUSH_LABEL=e1 "$BIN/ios-phone-push" >/dev/null 2>&1
# Every push in this test runs under the same shell: hide its registry file so F is another chat.
rm "$T/registry/$$.json"
push F f1 >/dev/null
echo "{\"sessionId\":\"E-new\",\"startedAt\":42}" >"$T/registry/$$.json"
prompt E-new "yes" >/dev/null
check "a reply after a recompact still frees the phone" 'wait_for a1,a2,b2,c1,d1,e1,f1'
rm "$T/registry/$$.json"

# --clear: Liam says to drop the hold of a chat he will not reply to.
push G g1 >/dev/null
push H h1 >/dev/null
"$BIN/ios-phone-push" --clear >/dev/null 2>&1
check "--clear installs only the next queued build" 'wait_for a1,a2,b2,c1,d1,e1,f1,g1 && [ -d "$T/w/queue" ] && [ "$(ls "$T/w/queue" | wc -l | tr -d " ")" = 1 ]'

# Now g1 (chat G) is on the phone and h1 (chat H) waits.
for automated in "New messages in a Slack thread this chat posted in" "This session is now on Liam's Session Board, named x" \
  "Someone outside SideShift replied" "Move this chat headless now" "Reply with the words OK" "Mail arrived in x" \
  "Liam moved this job off his Session Board" "Your reply has not been posted." "[SYSTEM NOTIFICATION - NOT USER INPUT]" \
  "Continue the work from the notes" "<task-notification>x"; do
  prompt G "$automated" >/dev/null
done
check "prompts that tools send in the holder's chat are not Liam's reply" 'sleep 1; [ "$(jq -r .label "$T/w/hold.json")" = g1 ] && [ "$(delivered)" = a1,a2,b2,c1,d1,e1,f1,g1 ]'
check "the QUEUED message and --status name the holder's chat" '"$BIN/ios-phone-push" --status | grep -q "chat G"'

# A push from no chat at all cannot be reviewed: refused while the phone is held, never queued.
out=$(env -u CLAUDE_CODE_SESSION_ID IOS_PHONE_PUSH_LABEL=u1 "$BIN/ios-phone-push" 2>&1)
check "a push from no chat is refused while another chat's build waits" '[[ $out == *"cannot queue"* ]] && [ "$(ls "$T/w/queue" | wc -l | tr -d " ")" = 1 ]'

# A delivery that fails midway leaves the build queued; the next prompt anywhere retries it.
touch "$T/delivered.fail"
prompt G "approved" >/dev/null
sleep 3
check "a failed delivery keeps the build in the queue" '[ ! -f "$T/w/hold.json" ] && [ "$(ls "$T/w/queue" | wc -l | tr -d " ")" = 1 ]'
rm "$T/delivered.fail"
prompt Z "anything" >/dev/null
check "the next prompt in any chat retries it" 'wait_for a1,a2,b2,c1,d1,e1,f1,g1,h1'

# Codex chats are named by their thread id, and the same hook sees replies there.
CODEX_THREAD_ID=cx env -u CLAUDE_CODE_SESSION_ID IOS_PHONE_PUSH_LABEL=x1 "$BIN/ios-phone-push" >/dev/null 2>&1
prompt H "looks right" >/dev/null
check "a Codex chat's push queues behind the held build, then installs after the reply" 'wait_for a1,a2,b2,c1,d1,e1,f1,g1,h1,x1'
push I i1 >/dev/null
prompt cx "ship it" >/dev/null
check "a reply in the Codex chat frees the phone" 'wait_for a1,a2,b2,c1,d1,e1,f1,g1,h1,x1,i1'

sleep 1
exit $fail
