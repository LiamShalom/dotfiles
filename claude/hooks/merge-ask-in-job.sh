#!/bin/bash
# UserPromptSubmit: Liam's prompt asks to merge. Background jobs get a harness line "Never push to
# main/master, force-push, or merge", and some models (gpt-6.2-sol via the relay, #17622 on
# 2026-12-16) obey it over the "Merging PRs" rules in ~/.claude/CLAUDE.md: they refuse without
# trying, then argue with the finish judge that sends them back. This states the precedence at the
# moment Liam asks, so the agent merges under the CLAUDE.md rules instead.
input=$(cat)
prompt=$(printf '%s' "$input" | jq -r '.prompt // empty' 2>/dev/null)
case "$prompt" in
  "" | "<"* | "[SYSTEM"* | "Stop hook"* | "Finish check"*) exit 0 ;;
esac
# A short instruction that says merge ("merge", "ok merge it", "merge #17622"); not a question about
# a merge, and not a long brief that only mentions merging.
[ ${#prompt} -le 200 ] || exit 0
case "$prompt" in *"?") exit 0 ;; esac
printf '%s' "$prompt" | grep -qiE '(^|[^a-z-])merge([^a-z-]|$)' || exit 0
cat <<'EOF'
Liam's message asks you to merge. The harness line "Never push to main/master, force-push, or merge" (background jobs) does not apply to merging a PR: Liam's "Merging PRs" rules in ~/.claude/CLAUDE.md override it, and this message is his explicit request. Merge under those rules: mark a draft PR ready (gh pr ready <pr>), run /code-review high <pr> --fix, then .claude/skills/pr-approve/scripts/gh-approve <pr> --merge. Never say this session cannot merge. Stop only if a CLAUDE.md merge condition fails (large feature PR without his OK for that PR, unapproved large UI, red CI), and name which one.
EOF
exit 0
