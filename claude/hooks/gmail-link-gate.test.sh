#!/usr/bin/env bash
# Replays the 2026-12-11 Storyblocks email against gmail-link-gate.sh, plus cases it must allow.
hook="$(dirname "$0")/gmail-link-gate.sh"
fail=0
expect() { # expect <deny|allow> <label> <json>
  out=$(printf '%s' "$3" | bash "$hook" | jq -r '.hookSpecificOutput.permissionDecision // empty' 2>/dev/null)
  got=${out:-allow}
  if [ "$got" = "$1" ]; then echo "ok   $2"; else echo "FAIL $2 (got $got)"; fail=1; fi
}
expect deny  'Storyblocks draft: bare domain in body (the 12-11 email)' \
  '{"tool_name":"mcp__claude_ai_Gmail__update_draft","tool_input":{"draftId":"r1","body":"Hi Storyblocks team,\n\nI'"'"'m Liam Shalom from SideShift (sideshift.app). We run creator campaigns."}}'
expect deny  'direct send with https URL in body' \
  '{"tool_name":"mcp__claude_ai_Gmail__send_message","tool_input":{"to":["a@b.com"],"body":"See https://sideshift.app/pricing"}}'
expect deny  'create_draft with body + htmlBody (body is the mangled plain alternative)' \
  '{"tool_name":"mcp__claude_ai_Gmail__create_draft","tool_input":{"body":"Visit www.example.org","htmlBody":"<p>Visit example.org</p>"}}'
expect allow 'htmlBody only with a link' \
  '{"tool_name":"mcp__claude_ai_Gmail__create_draft","tool_input":{"htmlBody":"<p>SideShift (<a href=\"https://sideshift.app\">sideshift.app</a>)</p>"}}'
expect allow 'plain body with only an email address' \
  '{"tool_name":"mcp__claude_ai_Gmail__send_message","tool_input":{"to":["a@b.com"],"body":"Reply to liam@sideshift.app any time."}}'
expect allow 'plain body without links' \
  '{"tool_name":"mcp__claude_ai_Gmail__send_message","tool_input":{"to":["a@b.com"],"body":"Thanks, see you Tuesday. Version 2.0 is out."}}'
expect allow 'send an existing draft by id' \
  '{"tool_name":"mcp__claude_ai_Gmail__send_message","tool_input":{"draftId":"r6181605741140236033","body":"ignored sideshift.app"}}'
exit $fail
