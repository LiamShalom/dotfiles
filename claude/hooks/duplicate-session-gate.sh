#!/bin/bash
# UserPromptSubmit: ends a new session that duplicates work another session already does, and has Session Board
# archive it. Body and rules: duplicate-session-gate.mjs. Headless runs (claude -p: compaction, judges, reviews,
# Slack runs) are skipped; DUP_GATE=off turns it off.
case "${CLAUDE_CODE_ENTRYPOINT:-}" in "" | sdk*) exit 0 ;; esac
[ "${DUP_GATE:-on}" = off ] && exit 0
exec node "$HOME/.claude/hooks/duplicate-session-gate.mjs"
