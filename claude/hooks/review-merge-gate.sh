#!/bin/bash
#
# review-merge-gate.sh — PreToolUse hook on Bash. Before a sideshift-monorepo PR merges, the session must
# have run /code-review (bugs and gaps in the change) and fixed what it found. It refuses a merge
# through gh-approve until code-review-mark.sh has recorded a review in this session, and refuses a
# merge that skips gh-approve (gh pr merge, the merge API, auto-merge). Other repositories and other
# commands pass through.
#
# Why: Liam 2026-11-08, "Its just supposed to be a code review that looks for bugs and gaps in the
# feature and then fixes before merging".
#
# Usage (settings): bash ~/.claude/hooks/review-merge-gate.sh [--codex]
# --codex: Codex has no /code-review, so a refusal points it at agy-code-review.mjs.
input=$(cat)
case "$input" in
	*[Mm]erge*) ;;
	*) exit 0 ;;
esac
{ IFS= read -r session; IFS= read -r cwd; IFS= read -r -d '' cmd; } < <(jq -r '(.session_id // "unknown"), (.cwd // ""), (.tool_input.command // "" | tostring)' <<<"$input" 2>/dev/null)
# A quoted message (-m, --body, --title ...) only mentions a merge; drop those. Other quoted text
# can run one (bash -c "gh pr merge 1", "gh" pr merge), so only its quote marks are removed.
cmd=$(printf '%s' "$cmd" |
	sed -E "s/(-m|--message|-b|--body|-t|--title|--notes|--subject)([[:space:]]+|=)('[^']*'|\"[^\"]*\")/\1/g" |
	tr -d "\"'")

deny() {
	jq -nc --arg r "$1" '{hookSpecificOutput: {hookEventName: "PreToolUse",
		permissionDecision: "deny", permissionDecisionReason: $r}}'
	exit 0
}

# The repository a gh command targets: a named -R/--repo, else a cd in the command, else the folder.
in_monorepo() {
	if [[ $cmd =~ (-R|--repo)[[:space:]=]+([^[:space:]]+) ]]; then
		[[ ${BASH_REMATCH[2]} == *sideshift-monorepo* ]]
	elif [[ $cmd =~ cd[[:space:]]+([^[:space:]\;\&\|]+) ]]; then
		[[ ${BASH_REMATCH[1]} == *sideshift-monorepo* ]]
	else
		# Codex worktrees (~/.codex/worktrees/<name>) do not carry the repo name in their path.
		[[ $cwd == *sideshift-monorepo* ]] || [[ $(git -C "$cwd" remote get-url origin 2>/dev/null) == *sideshift-monorepo* ]]
	fi
}

review="Run /code-review on the PR (high effort, with --fix) and fix every real bug it finds. Also check the diff against what was asked: a promised behaviour that is missing, or a state the change does not handle (empty, error, loading, a role without access), is a gap to fix. Push the fixes, let CI finish, then merge."

if [[ $cmd =~ (^|[^[:alnum:]_-])gh[[:space:]]+pr[[:space:]]+merge([[:space:]]|$) ]] && in_monorepo; then
	deny "Merge sideshift-monorepo PRs only with gh-approve (.claude/skills/pr-approve/scripts/gh-approve <pr> --merge). Before that: $review"
fi
if [[ $cmd =~ repos/[^/[:space:]]+/sideshift-monorepo/pulls/[0-9]+/merge ]] || [[ $cmd =~ mergePullRequest|enablePullRequestAutoMerge ]]; then
	deny "Merge sideshift-monorepo PRs only with gh-approve (.claude/skills/pr-approve/scripts/gh-approve <pr> --merge). Before that: $review"
fi
args=
[[ $cmd =~ gh-approve([^|;&]*--merge[^|;&]*) ]] && args=${BASH_REMATCH[1]}
if [ -n "$args" ] && in_monorepo; then
	[ -e "$HOME/.cache/claude-code-review/$session" ] && exit 0
	# A review of this PR recorded by ~/dotfiles/gemini/agy-code-review.mjs (agents without /code-review).
	# The PR comes from the one command segment that runs gh-approve with --merge; a segment that names
	# two different PRs, or two merging segments, gets no PR, so one PR's review never covers another.
	parts=${cmd//&&/$'\n'}
	parts=${parts//||/$'\n'}
	parts=${parts//;/$'\n'}
	pr=
	merges=0
	while IFS= read -r part; do
		[[ $part =~ gh-approve([[:space:]].*)?$ ]] || continue
		rest=${BASH_REMATCH[1]}
		[[ $rest =~ (^|[[:space:]])--merge([[:space:]]|$) ]] || continue
		merges=$((merges + 1))
		read -ra words <<<"$rest"
		skip=
		for word in "${words[@]}"; do
			if [ -n "$skip" ]; then skip=; continue; fi
			n=
			case "$word" in
				-R | --repo) skip=1 ;;
				*/pull/*) [[ $word =~ /pull/([0-9]+) ]] && n=${BASH_REMATCH[1]} ;;
				*) [[ $word =~ ^#?([0-9]+)$ ]] && n=${BASH_REMATCH[1]} ;;
			esac
			[ -z "$n" ] && continue
			if [ -n "$pr" ] && [ "$pr" != "$n" ]; then pr=conflict; fi
			[ "$pr" != conflict ] && pr=$n
		done
	done <<<"$parts"
	if [ "$merges" = 1 ] && [[ $pr =~ ^[0-9]+$ ]] && [ -e "$HOME/.cache/claude-code-review/pr-$pr" ]; then
		exit 0
	fi
	if [[ $session == agy-* ]] || [ "${1:-}" = "--codex" ]; then
		deny "No code review of this PR is on record. Run: node ~/dotfiles/gemini/agy-code-review.mjs <pr> (a headless Claude /code-review high; it records the review). Then fix every real bug it finds, check the diff against what was asked, push, let CI finish, and run gh-approve <pr> --merge again."
	fi
	deny "This session has not run /code-review yet. Before merging: $review"
fi
exit 0
