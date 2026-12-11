#!/usr/bin/env bash
# PreToolUse on the claude.ai Gmail connector's send_message / create_draft / update_draft.
# The connector rewrites every URL or bare domain in a plain-text `body` into Google's redirect,
# and stores that text in the email: "SideShift (sideshift.app)" reached Storyblocks on 2026-12-11
# as "SideShift (https://www.google.com/url?q=http://sideshift.app&source=gmail&ust=…&sa=E)".
# In `htmlBody` the visible text stays as written (only the hidden href is wrapped), so refuse a
# plain `body` that holds a link and ask for `htmlBody` alone.
input=$(cat)
[[ $input == *'"body"'* ]] || exit 0
body=$(printf '%s' "$input" | jq -r '
  if (.tool_name | test("send_message$")) and ((.tool_input.draftId // "") != "") then ""
  else .tool_input.body // "" end')
[ -n "$body" ] || exit 0
# A URL, a www. host, or a bare domain on a common TLD that is not the host part of an email address.
printf '%s' "$body" | grep -qiE '(https?://|www\.)|(^|[^@[:alnum:]._-])[[:alnum:]-]+(\.[[:alnum:]-]+)*\.(com|app|io|co|ai|net|org|dev|me|so|xyz|us|uk|tv|gg|link|site|shop|store)([^[:alnum:]]|$)' || exit 0

cat <<'JSON'
{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"The Gmail connector rewrites every link or domain in a plain-text `body` into a visible Google redirect (https://www.google.com/url?q=…&sa=E) inside the sent email (2026-12-11: Storyblocks got that instead of sideshift.app). Send the email as HTML instead: pass ONLY `htmlBody` (no `body`), with paragraphs as <p>…</p> or lines split by <br>, and links as <a href=\"https://sideshift.app\">sideshift.app</a> or plain text. The recipient then sees the link text exactly as written. For an existing draft, update_draft it with htmlBody before sending."}}
JSON
