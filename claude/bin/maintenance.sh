#!/bin/bash
#
# maintenance.sh — keep this Mac's disk and memory clean for Claude Code and
# Codex alike. launchd runs it (launchd/*.plist, loaded by install.sh); it can
# also be run by hand.
#
#   sweep   every 15 min  worktrees of merged/closed PRs, in every repo; abandoned
#                         headless agent Chromes (memory); an offline cache pass first if
#                         free disk drops under TRIGGER_GB
#   daily   04:00         fast-forward local main to origin/main in every repo;
#                         stale .next caches, node_modules of worktrees idle
#                         IDLE_DAYS, old npx installs
#   weekly  Sun 03:30     retire worktrees idle RETIRE_DAYS (branch kept, changes
#                         archived); deep clean of every regenerable cache (all
#                         idle .next and node_modules, Xcode DerivedData, simulator
#                         clones, updater caches); Homebrew cleanup; Docker build
#                         cache; old worktree archives; a Brewfile drift report
#   status                last runs, free disk, worktree counts
#
# The janitor (worktree-janitor.sh) holds every safety rail: it never removes a
# worktree with an open PR, unpushed commits, a process inside, or recent edits,
# and archives uncommitted changes before any removal. Codex-managed worktrees
# are never removed here (the Codex app does that with its own snapshots).
set -uo pipefail
export PATH="/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"

MODE="${1:-status}"
REPOS_FILE="${REPOS_FILE:-$HOME/dotfiles/migrate/repos.txt}"
JANITOR="$(dirname "$(realpath "$0")")/worktree-janitor.sh"
LOG="$HOME/.claude/logs/maintenance.log"
TRIGGER_GB="${TRIGGER_GB:-150}"
ARCHIVE_KEEP_DAYS="${ARCHIVE_KEEP_DAYS:-60}"
mkdir -p "$(dirname "$LOG")"

log() { printf '%s [%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$MODE" "$*" >>"$LOG"; }
free_gb() { df -g /System/Volumes/Data | awk 'NR==2 {print $4}'; }

# Run the janitor once per repo from repos.txt. Extra arguments are env settings.
janitor_all() {
	local name remote gh
	while read -r name remote; do
		case "$name" in '' | '#'*) continue ;; esac
		[ -d "$HOME/$name/.git" ] || continue
		gh=$(printf '%s' "$remote" | sed -E 's#^(git@github\.com:|https://github\.com/)##; s#\.git$##')
		env REPO="$HOME/$name" GH_REPO="$gh" "$@" "$JANITOR" >/dev/null 2>&1 ||
			log "janitor failed for $name ($*)"
	done <"$REPOS_FILE"
}

# Fast-forward each repo's local main to origin/main. Only ever a fast-forward:
# a main with its own commits, or uncommitted edits to a file upstream changed,
# is left alone and logged.
sync_main_all() {
	local name repo wt out lock
	while read -r name _; do
		case "$name" in '' | '#'*) continue ;; esac
		repo="$HOME/$name"
		[ -d "$repo/.git" ] || continue
		# The worktree that has main checked out, if any.
		wt=$(git -C "$repo" worktree list --porcelain |
			awk '/^worktree /{w=substr($0,10)} $0=="branch refs/heads/main"{print w; exit}')
		if [ -n "$wt" ]; then
			# A git killed mid-write leaves index.lock behind, and every later git write
			# in that checkout fails (the 04:00 run failed on one 5 days of 7, 10-15..10-21).
			lock="$(git -C "$wt" rev-parse --absolute-git-dir)/index.lock"
			if [ -n "$(find "$lock" -mmin +60 2>/dev/null)" ] && ! lsof "$lock" >/dev/null 2>&1; then
				rm -f "$lock" && log "removed stale $lock"
			fi
			out=$(git -C "$repo" fetch --quiet origin main 2>&1 &&
				git -C "$wt" merge --ff-only --quiet origin/main 2>&1)
		else
			out=$(git -C "$repo" fetch --quiet origin main:main 2>&1)
		fi
		[ $? -eq 0 ] || log "main not updated in $name: $(printf '%s' "$out" | tr '\n' ' ')"
	done <"$REPOS_FILE"
}

pressure_cleanup() {
	local start
	start=$(free_gb)
	if [ "$start" -lt "$TRIGGER_GB" ]; then
		log "free ${start}GB < ${TRIGGER_GB}GB: running offline cache cleanup"
		janitor_all MODE=cache PRESSURE_GB="$TRIGGER_GB"
		log "offline cache cleanup: free ${start}GB -> $(free_gb)GB"
	fi
}

case "$MODE" in
pressure)
	pressure_cleanup
	;;
sweep)
	pressure_cleanup
	# PR lookups can take longer than the sweep interval. Retry local cleanup
	# on the next tick rather than blocking it behind remote work.
	[ "$(free_gb)" -ge "$TRIGGER_GB" ] || exit 0
	janitor_all MODE=merged
	"$HOME/.claude/bin/chrome-reaper.sh" >/dev/null 2>&1
	# Keep the Modal snapshot fresh whenever origin/main advances >=25 commits or changes packages/lockfile,
	# so jobs stay on the warm pool instead of falling back to slow cold npm ci + build:packages runs.
	if [ -f "$HOME/.modal.toml" ] && [ -x "$HOME/.claude/bin/heavy-modal" ] && [ -f "$HOME/.config/sideshift/modal-overflow/state.json" ]; then
		base_sha=$(jq -r '.base_sha // empty' "$HOME/.config/sideshift/modal-overflow/state.json" 2>/dev/null)
		monorepo="$HOME/sideshift-monorepo"
		if [ -n "$base_sha" ] && [ -d "$monorepo/.git" ] && git -C "$monorepo" merge-base --is-ancestor "$base_sha" origin/main 2>/dev/null; then
			ahead=$(git -C "$monorepo" rev-list --count "${base_sha}..origin/main" 2>/dev/null || echo 0)
			pkg_drift=$(git -C "$monorepo" diff --name-only "${base_sha}...origin/main" -- package-lock.json packages/ 2>/dev/null | head -n 1)
			if [ "${ahead:-0}" -ge 25 ] || [ -n "$pkg_drift" ]; then
				lockf -s -t 0 /tmp/heavy-modal-refresh.lock "$HOME/.claude/bin/heavy-modal" build-snapshot >/dev/null 2>&1
				rc=$?
				[ "$rc" -ne 0 ] && [ "$rc" -ne 75 ] && log "modal snapshot sweep refresh failed (rc=$rc)"
			fi
		fi
	fi
	;;
daily)
	pressure_cleanup
	sync_main_all
	if [ -f "$HOME/.modal.toml" ] && [ -x "$HOME/.claude/bin/heavy-modal" ]; then
		lockf -s -t 0 /tmp/heavy-modal-refresh.lock "$HOME/.claude/bin/heavy-modal" build-snapshot >/dev/null 2>&1
		rc=$?
		[ "$rc" -ne 0 ] && [ "$rc" -ne 75 ] && log "modal snapshot refresh failed (rc=$rc)"
	fi
	start=$(free_gb)
	janitor_all MODE=full IDLE_DAYS="${IDLE_DAYS:-3}"
	log "free ${start}GB -> $(free_gb)GB"
	;;
weekly)
	start=$(free_gb)
	janitor_all MODE=idle RETIRE_DAYS="${RETIRE_DAYS:-14}"
	# PRESSURE_GB above any real free space forces the janitor's deep passes.
	janitor_all MODE=full PRESSURE_GB=1000000 PRESSURE_IDLE_DAYS=1

	drift=$(brew bundle cleanup --file="$HOME/dotfiles/Brewfile" 2>/dev/null |
		awk '/^Would uninstall/ {on=1; next} /^Would/ {on=0} on && $1 != "corepack"' | tr '\n' ' ')
	[ -n "$drift" ] && log "installed but not in the Brewfile: $drift"
	old_archives=$(find "$HOME/.claude/worktree-archive" -mindepth 1 -maxdepth 1 -type d \
		-mtime "+$ARCHIVE_KEEP_DAYS" 2>/dev/null)

	if [ "${DRY_RUN:-0}" = 1 ]; then
		log "DRY-RUN would: brew cleanup --prune=all ($(brew cleanup --prune=all -n 2>/dev/null | tail -1))"
		log "DRY-RUN would: brew autoremove, prune Docker build cache, delete $(printf '%s' "$old_archives" | grep -c .) old worktree archives"
	else
		brew cleanup --prune=all >/dev/null 2>&1
		brew autoremove >/dev/null 2>&1
		if docker info >/dev/null 2>&1; then
			docker builder prune --force --filter until=168h >/dev/null 2>&1
			docker image prune --force >/dev/null 2>&1
		fi
		# Uncommitted changes the janitor archived before removing a worktree.
		printf '%s\n' "$old_archives" | while IFS= read -r d; do [ -n "$d" ] && rm -rf "$d"; done
	fi
	log "free ${start}GB -> $(free_gb)GB"
	;;
status)
	echo "free disk: $(free_gb)GB"
	while read -r name _; do
		case "$name" in '' | '#'*) continue ;; esac
		[ -d "$HOME/$name/.git" ] || continue
		n=$(git -C "$HOME/$name" worktree list | wc -l | tr -d ' ')
		echo "worktrees in $name: $((n - 1))"
	done <"$REPOS_FILE"
	echo
	echo "recent maintenance:"
	tail -n 8 "$LOG" 2>/dev/null
	echo
	echo "recent janitor:"
	grep -E "=== (janitor done|free)" "$HOME/.claude/logs/worktree-janitor.log" 2>/dev/null | tail -n 6
	;;
*)
	echo "usage: maintenance.sh sweep|pressure|daily|weekly|status" >&2
	exit 2
	;;
esac
