#!/bin/bash
# Refuses a Bash call that polls, in a loop (until/while … sleep), a Claude Code background task's
# output file when that task has already exited: Claude Code ended the file with "[exited with code N]",
# so it can no longer change and a loop waiting for a line in it never ends. On 2026-12-09 one chat had
# re-armed such a loop 12 times; they ran for 29 hours, each starting a grep and a sleep every 30 s, and
# ~60 such sleeps were part of what made process starts slow on this Mac. A loop on a task that is
# still running is allowed (the documented way to wait for one line); agent-reaper.mjs kills it if the
# task ends without that line.
input=$(cat)
# Runs on every Bash call in every session: exit before starting jq unless the raw input could match.
case "$input" in *sleep*) ;; *) exit 0 ;; esac
case "$input" in */tasks/*.output*) ;; *) exit 0 ;; esac
cmd=$(jq -r '.tool_input.command // ""' <<<"$input")
printf '%s' "$cmd" | grep -Eq '(^|[^[:alnum:]_])(until|while)[[:space:]]' || exit 0
printf '%s' "$cmd" | grep -Eq '(^|[^[:alnum:]_])sleep[[:space:]]+[0-9]' || exit 0
ended=
while IFS= read -r f; do
  [ -f "$f" ] || continue
  if tail -c 200 "$f" | grep -Eq '\[exited with code -?[0-9]+\][[:space:]]*$'; then
    ended="$f"
    break
  fi
done < <(printf '%s' "$cmd" | grep -Eo "/[^[:space:]'\"]*/tasks/[a-z0-9]+\.output")
[ -n "$ended" ] || exit 0
echo "Blocked: this loop waits on $ended, but that background task has already exited, so the file will not change and the loop would never end. Read the file now (tail -n 40 \"$ended\") and act on what it says." >&2
exit 2
