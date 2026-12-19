#!/bin/bash
# PostToolUse(Bash): after a `git push` in a SideShift repo, tell the agent at the moment of the push to open the
# updated preview for the operator in the same turn. A memory rule (open-preview-after-every-change, 10-27) was loaded
# and still missed on 10-29 (#7777: a header fix and an icon revert went up with no preview; "open the preview after
# every change", learning ledger).
#
# 12-05: the reminder ended "No UI change: ignore this", and an agent read "UI change" as "my UI change". It
# fast-forwarded a branch onto other sessions' commits that cut a screen from six platforms to two, pushed, skipped
# the rebuild, and the preview link it had handed the operator kept showing six ("again, were only doing insta and
# tiktok why all 6 are showing?"). So the hook now works out the pushed range itself and, when any file a user sees
# changed (whoever wrote it), says so with no escape.
#
# Runs after every Bash call in every session: one jq call decides; git runs only after a push in a SideShift repo.
input=$(cat)
parsed=$(printf '%s' "$input" | jq -r '(.tool_input.command // "") as $c
  | (($c | capture("git -C (?<d>[^ ]+) push") | .d) // .cwd // "") as $d
  | if ($c | test("(^|[;&|[:space:]])git( -C [^ ]+)? push\\b")) and ($d | test("sideshift-(monorepo|mobile)"))
    then [$d, $c, ((.tool_response.stdout // "") + "\n" + (.tool_response.stderr // "") | gsub("\n"; " "))] | @tsv
    else empty end' 2>/dev/null)
[ -z "$parsed" ] && exit 0
IFS=$'\t' read -r dir cmd out <<< "$parsed"

if [ "${CLAUDE_CODE_ENTRYPOINT:-}" = "claude-desktop" ]; then
  how="in the desktop app's browser pane (mcp__Claude_Browser__preview_start; a simulator: mcp__Claude_Code_iOS_Simulator__control attach)"
elif [ -n "${T3CODE_THREAD_ID:-}" ]; then
  if [ "${AGY_HOOK:-}" = "1" ]; then
    how="in T3 Code's preview (call_mcp_tool on server t3-code -> tool_call preview_open; a simulator: device_list then device_open)"
  else
    how="in T3 Code's preview (mcp__t3-code__preview_open; a simulator: mcp__t3-code__device_list then mcp__t3-code__device_open)"
  fi
else
  how="with board-browser.mjs"
fi

# The pushed ranges: from git's output ("a..b  HEAD -> x"), else (a quiet push) from the remote-tracking reflog,
# whose newest entry is the pushed commit and the one before it the old tip.
ranges=$(printf '%s' "$out" | grep -oE '\b[0-9a-f]{7,40}\.\.\.?[0-9a-f]{7,40}\b' | sed 's/\.\.\./../')
if [ -z "$ranges" ]; then
  for ref in $(printf '%s' "$cmd" | grep -oE ':(refs/heads/)?[A-Za-z0-9._/+-]+' | sed -E 's#^:(refs/heads/)?##'); do
    pair=$(git -C "$dir" reflog -n 2 --format=%H "refs/remotes/origin/$ref" 2>/dev/null | paste -sd' ' -)
    case "$pair" in *" "*) ranges="$ranges ${pair#* }..${pair% *}" ;; esac
  done
fi

if [ -z "$ranges" ]; then
  msg="You pushed. If this push changes anything a user sees, do not end the turn yet: build this commit's preview (monorepo: a push builds none; run npm run vercel:preview, no permission needed) or rebuild the simulator, open it on the changed screen $how, screenshot that tab, and say where it is. Count other sessions' commits in the push too. No UI change: ignore this."
else
  # Files a user sees: web pages, components, styles, public assets; the mobile apps' app code.
  ui=$(for r in $ranges; do git -C "$dir" diff --name-only "$r" 2>/dev/null; done | sort -u \
    | grep -vE '(^|/)(__tests__|tests?|e2e)/|\.(test|spec)\.' \
    | grep -E '^(app/|components/|public/|styles/|SideShift/|android/app/)|\.(tsx|css)$')
  [ -z "$ui" ] && exit 0
  n=$(printf '%s\n' "$ui" | wc -l | tr -d ' ')
  ex=$(printf '%s\n' "$ui" | head -3 | paste -sd',' - | sed 's/,/, /g')
  msg="You pushed $n file(s) a user sees ($ex), counting commits from other sessions. Every preview link you handed out still serves the old build. Before you end the turn: build this commit's preview (monorepo: run npm run vercel:preview, no permission needed) or rebuild the simulator, open it on the changed screen $how, screenshot that tab, and say where it is."
fi
jq -nc --arg m "$msg" '{hookSpecificOutput: {hookEventName: "PostToolUse", additionalContext: $m}}'
exit 0
