#!/bin/bash
# bash-gate.sh — the one PreToolUse hook process for Bash calls. It runs the quick first check of each
# Bash hook below itself, with shell builtins only, and starts a hook only when that check passes, on
# the same input. Before this (2026-12-09), every Bash call in every chat started ~9 hook scripts (~20
# processes, ~156 ms); ~1.8 calls/s made them a third of the Mac's process starts, on a Mac whose limit
# is how fast the kernel starts processes. Now a call that concerns no hook starts this one process.
#
# Each check below must stay the same as the first check in its hook: a check that passes less often
# than the hook's own skips that hook. hooks/bash-gate.test.mjs compares the two on real commands.
#
# The results are combined as Claude Code combines separate hooks: a block (exit 2, or a "deny") wins
# and is passed on as it came; otherwise JSON answers are merged (heavy-gate's rewrite, notes).
# Hooks gated with `if` in settings.json (no-task-poll-loop, prod-change-none-check, open-to-pane)
# start no process when they do not apply, so they stay registered on their own.
HOOKS="${BASH_GATE_HOOKS:-$HOME/.claude/hooks}"
IFS= read -r -d '' input

matched=()
case "$input" in *print-access-token* | *print-identity-token*) matched+=(no-printed-tokens) ;; esac
[[ $input =~ npm|yarn|bun|next|run\ dev|vitest|tsc|eslint|xcodebuild|simctl|adb|emulator|agent-preflight|gradle|playwright|e2e ]] && matched+=(heavy-gate)
# op-secrets-gate acts only on op as a word followed by a space, after removing quotes and
# backslashes ("o"p is op). In the raw JSON a newline or tab is written \n or \t: those become spaces
# first, then quotes and backslashes go, as in the hook.
op_probe=${input//\\[nrt]/ }
op_probe=${op_probe//[\"\'\\]/}
[[ $op_probe =~ (^|[^[:alnum:]_.-])op[[:space:]] ]] && matched+=(op-secrets-gate)
case "$input" in *gh-approve*--merge*) matched+=(merge-reach-check) ;; esac
case "$input" in *[Mm]erge*) matched+=(review-merge-gate) ;; esac
[[ $input =~ simctl|xcodebuild|board-browser|sh([[:space:]]|\\[ntr]) ]] && matched+=(iphone-only-sim)
shopt -s nocasematch
[[ $input == *tiktok.com* ]] && matched+=(no-tiktok-oembed-liveness)
shopt -u nocasematch
shopt -s extglob
probe=${input//\"tool_use_id\"*([[:space:]]):*([[:space:]])\"+([[:alnum:]_])\"/}
if [[ $input =~ \"tool_name\"[[:space:]]*:[[:space:]]*\"mcp__chrome-devtools__ ]] ||
	[[ $probe =~ [A-Za-z0-9]{20}|createCustomToken|create_custom_token|signInWithCustomToken|mint ]]; then
	matched+=(real-account-signin-gate)
fi
((${#matched[@]})) || exit 0

tmp=$(mktemp -d "${TMPDIR:-/tmp}/bash-gate.XXXXXX") || exit 0
trap 'rm -rf "$tmp"' EXIT
# Every matched hook runs, at the same time, as when they were separate hooks (some keep state, such
# as "asked once"), so a slow one delays the answer by its own time only. Results are read in the
# fixed order above.
pids=()
for i in "${!matched[@]}"; do
	bash "$HOOKS/${matched[i]}.sh" <<<"$input" >"$tmp/$i.out" 2>"$tmp/$i.err" &
	pids[i]=$!
done
# Each hook keeps the time limit it had as a separate hook; one past it is stopped and counts as a
# non-blocking error, as Claude Code treated it, so a hung hook cannot make this gate run out of time
# and lose the other hooks' blocks. (settings.json gives this gate 25 s, above the longest limit.)
limit_of() {
	case $1 in
	heavy-gate | iphone-only-sim) echo 10 ;;
	real-account-signin-gate) echo 20 ;;
	*) echo 5 ;;
	esac
}
(
	trap 'kill "$nap" 2>/dev/null; exit 0' TERM
	t=0
	for lim in 5 10 20; do
		sleep $((lim - t)) &
		nap=$!
		wait "$nap"
		t=$lim
		for i in "${!matched[@]}"; do
			[ "$(limit_of "${matched[i]}")" = "$lim" ] && kill -TERM "${pids[i]}" 2>/dev/null
		done
	done
	# No output: Claude Code reads this gate's output until the pipe closes, so a sleep left here must
	# not hold it open.
) >/dev/null 2>&1 </dev/null &
watchdog=$!
answers=()
blocks=()
denies=()
for i in "${!matched[@]}"; do
	wait "${pids[i]}"
	code=$?
	if [ "$code" -eq 2 ]; then
		blocks+=("$(<"$tmp/$i.err")")
		continue
	fi
	[ "$code" -eq 0 ] || continue # a hook's own error: non-blocking, as when it ran alone
	out=$(<"$tmp/$i.out")
	[ -n "$out" ] || continue
	if [[ $out == *'"permissionDecision"'*'"deny"'* ]]; then
		denies+=("$out")
	else
		answers+=("$out")
	fi
done
kill -TERM "$watchdog" 2>/dev/null
wait "$watchdog" 2>/dev/null
reasons() { printf '%s\n' "${denies[@]}" | jq -rs 'map(.hookSpecificOutput.permissionDecisionReason // empty) | join("\n\n")' 2>/dev/null; }
if ((${#blocks[@]})); then
	{
		printf '%s\n\n' "${blocks[@]}"
		((${#denies[@]})) && reasons
	} >&2
	exit 2
fi
if ((${#denies[@]} == 1)); then
	printf '%s\n' "${denies[0]}"
	exit 0
fi
if ((${#denies[@]})); then
	jq -cn --arg r "$(reasons)" '{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: $r}}'
	exit 0
fi
((${#answers[@]})) || exit 0
if ((${#answers[@]} == 1)); then
	printf '%s\n' "${answers[0]}"
	exit 0
fi
# Two or more answers: one hookSpecificOutput, notes joined, the last rewrite kept.
printf '%s\n' "${answers[@]}" | jq -cs '
	(map(.hookSpecificOutput // {}) | reduce .[] as $h ({};
		. + ($h | del(.additionalContext))
		+ (if $h.additionalContext then {additionalContext: ([.additionalContext, $h.additionalContext] | map(select(.)) | join("\n\n"))} else {} end)))
	as $hso | {hookSpecificOutput: $hso}' 2>/dev/null || printf '%s\n' "${answers[0]}"
