#!/bin/bash
# SessionStart (startup|clear): steer a fresh session to work on a new branch
# cut from origin/main, not on whatever branch this checkout happens to hold.
# It only injects context. It never switches branches itself, because the
# checkout may be shared with other sessions or hold uncommitted work.

cwd=$(jq -r '.cwd // empty' 2>/dev/null)
[ -n "$cwd" ] || cwd=$PWD

branch=$(git -C "$cwd" symbolic-ref --quiet --short HEAD 2>/dev/null) || exit 0
default=$(git -C "$cwd" symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null)
default=${default#origin/}
[ -n "$default" ] || default=main

# Claude's first response waits for this hook. Tracked changes first: the untracked scan walks the
# whole monorepo (about 1s idle, 8s under load), so it runs only when tracked files are clean.
# GIT_OPTIONAL_LOCKS=0: do not rewrite the index that other sessions share.
export GIT_OPTIONAL_LOCKS=0
dirty=$(git -C "$cwd" status --porcelain --untracked-files=no 2>/dev/null | head -1)
[ -n "$dirty" ] || dirty=$(git -C "$cwd" status --porcelain 2>/dev/null | head -1)
dirty_note=""
[ -n "$dirty" ] && dirty_note=" It has uncommitted changes that belong to other work; leave them alone."

msg="Branch default: this checkout is on '$branch'.$dirty_note New work in this session starts from a fresh branch off origin/$default, not from '$branch'. Before the first edit, call EnterWorktree (it branches from origin/$default) and name the branch type/short-description. Continue on '$branch' only if the user's request is explicitly about that branch's work (it names the branch, its PR, or says to continue it). Read-only questions need no worktree."

jq -n --arg m "$msg" '{hookSpecificOutput: {hookEventName: "SessionStart", additionalContext: $m}}'
