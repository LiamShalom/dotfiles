#!/bin/bash
# Tests for no-task-poll-loop.sh. Run: bash no-task-poll-loop.test.sh
hook="$(dirname "$0")/no-task-poll-loop.sh"
T=$(mktemp -d)/sess/tasks
mkdir -p "$T"
printf 'heavy: stopped\n\n[exited with code 143]\n' >"$T/bended.output"
printf 'building…\n' >"$T/brunning.output"
fail=0
check() { # $1 = expected exit code, $2 = command
  local input got
  input=$(jq -n --arg c "$2" '{tool_name:"Bash",tool_input:{command:$c}}')
  bash "$hook" <<<"$input" 2>/dev/null
  got=$?
  if [ "$got" != "$1" ]; then
    echo "FAIL (want $1, got $got): $2"
    fail=1
  fi
}
# blocked: loops on an ended task (seen live 2026-12-09)
check 2 "until grep -q \"^exit=\" $T/bended.output; do sleep 30; done"
check 2 "while ! grep -q done $T/bended.output
do
  sleep 10
done"
check 2 "until grep -q x $T/brunning.output && grep -q y $T/bended.output; do sleep 5; done"
# allowed
check 0 "until grep -q 'Ready in' $T/brunning.output; do sleep 1; done" # task still running
check 0 "until [ -s $T/bmissing.output ]; do sleep 5; done"            # no such file yet
check 0 "grep -q exit= $T/bended.output"                                # one read, no loop
check 0 "tail -n 50 $T/bended.output"
check 0 'until curl -sf http://localhost:3000 >/dev/null; do sleep 2; done'
check 0 'until [ -s /tmp/out.json ]; do sleep 5; done'
rm -rf "$(dirname "$(dirname "$T")")"
[ "$fail" = 0 ] && echo "ok: no-task-poll-loop"
exit "$fail"
