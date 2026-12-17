#!/usr/bin/env bash
# bash ~/dotfiles/claude/hooks/ask-check.test.sh
# Old cases of ask-check.sh (asks, design approval without options, long reports, dismissals, drafts) plus the
# show gate: a design-direction ask needs a passing critique round when the session's brief is large.
hook="$(cd "$(dirname "$0")" && pwd)/ask-check.sh"
fail=0
export CLAUDE_CODE_ENTRYPOINT=cli

ctx() { # ctx <message> [cwd] -> the hook's additionalContext (empty when it stays silent)
  jq -n --arg m "$1" --arg c "${2:-/tmp}" '{last_assistant_message:$m, cwd:$c}' | bash "$hook" | jq -r '.hookSpecificOutput.additionalContext // empty'
}
expect() { # expect <flag|silent> <label> <pattern> <message> [cwd]
  out=$(ctx "$4" "$5")
  if [ "$1" = silent ]; then
    if [ -z "$out" ]; then echo "ok   $2"; else echo "FAIL $2 (expected silence, got: ${out:0:80})"; fail=1; fi
  elif printf '%s' "$out" | grep -qE "$3"; then echo "ok   $2"; else echo "FAIL $2 (got: ${out:0:80})"; fail=1; fi
}

# --- old behavior ---
expect silent 'plain status line' '' 'Fixed the export. Tests pass.'
expect flag   'an ask is checked'              'check each ask' 'What I need from you: the Stripe key.'
expect flag   'approval without options'       'name no options' 'Please approve the new checkout screen.'
expect silent 'approval with options'          '' 'Please approve the new checkout screen. Option A is a list, option B a grid.'
expect flag   'draft with a placeholder'       'BRACKETED' $'Subject: Hello\n\nHi [NAME], thanks.'
expect flag   'a reply over 220 words'         'runs [0-9]+ words' "$(printf 'word %.0s' $(seq 1 230))"
expect flag   'a defect set aside'             'outside this change' 'The bar covers the title, but that is pre-existing.'
expect silent 'stop_hook_active stays silent'  '' ''
out=$(jq -n '{stop_hook_active:true, last_assistant_message:"What I need from you: the key.", cwd:"/tmp"}' | bash "$hook")
if [ -z "$out" ]; then echo "ok   stop_hook_active ends the loop"; else echo "FAIL stop_hook_active ends the loop"; fail=1; fi
out=$(jq -n '{last_assistant_message:"What I need from you: the key."}' | CLAUDE_CODE_ENTRYPOINT=sdk-cli bash "$hook")
if [ -z "$out" ]; then echo "ok   headless runs are skipped"; else echo "FAIL headless runs are skipped"; fail=1; fi

# --- show gate ---
mkrepo() { # mkrepo <name> -> prints a git repo path on a feature branch
  d=$(mktemp -d "${TMPDIR:-/tmp}/ask-check-$1-XXXXXX")
  git -C "$d" init -q -b main && git -C "$d" -c user.email=t@e.com -c user.name=t commit -q --allow-empty -m init
  git -C "$d" checkout -q -b feat/x
  mkdir -p "$d/docs/features/2026-12-17-x/design"
  printf '%s' "$d"
}
brief() { # brief <repo> <size>
  printf '{"size":"%s","platform":"web","reuse":[{"component":"c","for":"f"}]}' "$2" >"$1/docs/features/2026-12-17-x/design/brief.json"
}
crit() { # crit <repo> <round> <verdicts...>
  r=$1; n=$2; shift 2
  v=$(printf '%s\n' "$@" | jq -R '{id:"A",verdict:.,issues:[]}' | jq -s .)
  jq -n --argjson d "$v" --argjson n "$n" '{round:$n,directions:$d,pick:"A",why:"w",history:[]}' >"$r/docs/features/2026-12-17-x/design/critique-$n.json"
}
ASK='Three directions are on the canvas. Pick the direction you like, or tell me which one to polish.'

big=$(mkrepo big); brief "$big" large
expect flag   'direction ask, large brief, no critique is refused'  'no passing critique round.*no design/critique' "$ASK" "$big"
crit "$big" 1 pass fail
expect flag   'direction ask, only 1 passing direction is refused'  '1 passing direction' "$ASK" "$big"
crit "$big" 2 pass pass fail
expect silent 'direction ask, passing critique round is allowed'    '' "$ASK" "$big"
expect silent 'a message that is not a direction ask is allowed'    '' 'Round 1 is built. Waiting for the critic.' "$(mkrepo q)"

small=$(mkrepo small); brief "$small" small
expect silent 'direction ask, small brief is not gated'             '' "$ASK" "$small"
expect silent 'direction ask, no brief at all is not gated'         '' "$ASK" "$(mktemp -d "${TMPDIR:-/tmp}/ask-check-none-XXXXXX")"
nob=$(mkrepo nobrief); rm -r "$nob/docs"
expect silent 'direction ask, no brief, no UI change is not gated'  '' "$ASK" "$nob"
mkdir -p "$nob/components/x"; printf 'export {}\n' >"$nob/components/x/Page.tsx"
expect flag   'direction ask, no brief, UI changed is refused'      'changed UI code and has no design/brief.json' "$ASK" "$nob"
exit $fail
