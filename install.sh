#!/usr/bin/env bash
#
# install.sh — symlink this repo's configs into place.
#
# Everything in home/ lands flat in $HOME. Everything else has an explicit
# destination (see LINKS below), because those live in nested paths.
#
# Existing real files are backed up to <file>.bak before being replaced.
# Re-running is safe (idempotent): correct symlinks are left untouched.
#
# Usage:  ./install.sh [--maintenance-only]
set -euo pipefail

DOTFILES_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC_DIR="$DOTFILES_DIR/home"

# link <src> <dest> — point dest at src, backing up whatever was there.
link() {
	local src="$1" dest="$2"
	local label="${dest/#$HOME/\~}"

	if [ ! -e "$src" ]; then
		echo "skip     $label (missing in repo)"
		return
	fi

	if [ -L "$dest" ] && [ "$(readlink "$dest")" = "$src" ]; then
		echo "ok       $label (already linked)"
		return
	fi

	mkdir -p "$(dirname "$dest")"

	if [ -e "$dest" ] || [ -L "$dest" ]; then
		rm -rf "$dest.bak"
		mv "$dest" "$dest.bak"
		echo "backup   $label -> $label.bak"
	fi

	ln -s "$src" "$dest"
	echo "linked   $label"
}

# The GUI launchd domain can defer interval jobs while this Mac is locked.
# Keep the offline-only fallback in the system cron daemon; never replace other entries.
install_disk_pressure_cron() {
	local current status line next legacy marker
	local heartbeat_dir="$HOME/.local/share/sideshift-maintenance"
	marker='# dotfiles: disk-pressure'
	legacy='*/5 * * * * /bin/bash "$HOME/.claude/bin/maintenance.sh" pressure >/dev/null 2>&1 && /usr/bin/touch "$HOME/.local/share/sideshift-maintenance/last-cron-success"'
	line="$legacy $marker"
	status=0
	current=$(LC_ALL=C crontab -l 2>&1) || status=$?
	if [ "$status" -ne 0 ]; then
		case "$current" in
			"crontab: no crontab for "*) current="" ;;
			*) printf '%s\n' "$current" >&2; return "$status" ;;
		esac
	fi
	mkdir -p "$heartbeat_dir"
	next=$(printf '%s\n' "$current" | awk -v marker="$marker" -v legacy="$legacy" -v line="$line" '
		$0 == legacy || (length($0) >= length(marker) && substr($0, length($0)-length(marker)+1) == marker) {
			if (!seen++) print line
			next
		}
		length($0) || NR > 1 { print }
		END { if (!seen) print line }
	')
	if [ "$next" = "$current" ]; then
		echo "ok       disk pressure cron (already installed)"
		return
	fi
	printf '%s\n' "$next" | crontab - || return
	echo "installed disk pressure cron (every 5 minutes)"
}

if [ "${1:-}" = "--maintenance-only" ]; then
	link "$DOTFILES_DIR/claude/bin/maintenance.sh" "$HOME/.claude/bin/maintenance.sh"
	link "$DOTFILES_DIR/claude/bin/worktree-janitor.sh" "$HOME/.claude/bin/worktree-janitor.sh"
	install_disk_pressure_cron
	exit
fi

# --- home/ -> $HOME (flat) ---------------------------------------------------
shopt -s dotglob nullglob
for f in "$SRC_DIR"/*; do
	link "$f" "$HOME/$(basename "$f")"
done
shopt -u dotglob nullglob

# --- everything with a nested destination ------------------------------------
# Format: <path relative to repo root>:<path relative to $HOME>
LINKS=(
	"ghostty/config:.config/ghostty/config"
	"ghostty/themes:.config/ghostty/themes"
	"config/starship.toml:.config/starship.toml"
	"config/atuin/config.toml:.config/atuin/config.toml"

	"claude/CLAUDE.md:.claude/CLAUDE.md"
	"claude/statusline.sh:.claude/statusline.sh"
	"claude/rules:.claude/rules"
	"claude/hooks:.claude/hooks"
	"claude/skills:.claude/skills"
	"claude/skills:.agents/skills"
	"claude/mods:.claude/mods"
	# ~/.claude/bin is linked per-file, not as a directory: it also holds
	# codeagent-wrapper, a 5.7M binary that is deliberately not in this repo.
	"claude/bin/worktree-janitor.sh:.claude/bin/worktree-janitor.sh"
	"claude/bin/maintenance.sh:.claude/bin/maintenance.sh"
	"claude/bin/chrome-reaper.sh:.claude/bin/chrome-reaper.sh"
	"claude/bin/agent-reaper.mjs:.claude/bin/agent-reaper.mjs"
	"claude/bin/slack-eyes.mjs:.claude/bin/slack-eyes.mjs"
	"claude/bin/slack-channel-kind.mjs:.claude/bin/slack-channel-kind.mjs"
	"claude/bin/csm-eyes.mjs:.claude/bin/csm-eyes.mjs"
	"claude/bin/t3-auto-update.mjs:.claude/bin/t3-auto-update.mjs"
	"claude/bin/loom-read.mjs:.claude/bin/loom-read"
	"claude/bin/board-priority.mjs:.claude/bin/board-priority.mjs"
	"claude/bin/perf-guard.mjs:.claude/bin/perf-guard.mjs"
	"claude/bin/proc-list.mjs:.claude/bin/proc-list.mjs"
	"claude/bin/pinned-sessions.mjs:.claude/bin/pinned-sessions.mjs"
	"claude/bin/agent-chrome.sh:.claude/bin/agent-chrome.sh"
	"claude/bin/agent-chrome-proxy.mjs:.claude/bin/agent-chrome-proxy.mjs"
	"claude/bin/open-in-pane.sh:.claude/bin/open-in-pane.sh"
	"claude/bin/chrome-devtools-mcp.sh:.claude/bin/chrome-devtools-mcp.sh"
	"claude/bin/chrome-devtools-mcp-proxy.mjs:.claude/bin/chrome-devtools-mcp-proxy.mjs"
	"claude/bin/mcp-http-bridge.mjs:.claude/bin/mcp-http-bridge.mjs"
	"claude/bin/mcp-shared-cloudsql.sh:.claude/bin/mcp-shared-cloudsql.sh"
	"claude/bin/mcp-shared-auth.sh:.claude/bin/mcp-shared-auth.sh"
	"claude/bin/heavy:.claude/bin/heavy"
	"claude/bin/heavy-cloud.mjs:.claude/bin/heavy-cloud"
	"claude/bin/agent-login.mjs:.claude/bin/agent-login.mjs"
	"claude/bin/agent-login-core.mjs:.claude/bin/agent-login-core.mjs"
	"claude/bin/agent-login-codex.mjs:.claude/bin/agent-login-codex.mjs"
	"claude/bin/agent-mail.mjs:.claude/bin/agent-mail.mjs"
	"claude/bin/mail-watch.mjs:.claude/bin/mail-watch.mjs"
	"claude/bin/agent-sms.mjs:.claude/bin/agent-sms.mjs"
	"claude/bin/run-until-done:.claude/bin/run-until-done"
	"claude/bin/run-until-done.mjs:.claude/bin/run-until-done.mjs"
	"claude/bin/android-port-nightly.sh:.claude/bin/android-port-nightly.sh"
	"claude/agents/skeptical-verifier.md:.claude/agents/skeptical-verifier.md"

	"codex/rules:.codex/rules"
	"codex/hooks.json:.codex/hooks.json"
	"codex/hooks:.codex/hooks"
	"codex/agents:.codex/agents"
)

for entry in "${LINKS[@]}"; do
	link "$DOTFILES_DIR/${entry%%:*}" "$HOME/${entry#*:}"
done

# --- Claude settings: copied, not linked -------------------------------------
# The live file holds the proxy auth token, so the tracked copy has a placeholder.
# Copy it once; after that the live file is the source and this repo is a mirror.
if [ -e "$HOME/.claude/settings.json" ]; then
	echo "ok       ~/.claude/settings.json (exists, not overwritten)"
else
	cp "$DOTFILES_DIR/claude/settings.json" "$HOME/.claude/settings.json"
	echo "copied   ~/.claude/settings.json (set ANTHROPIC_AUTH_TOKEN in it)"
fi

# --- Codex reads the same global instructions as Claude ----------------------
# ~/.codex/AGENTS.md is a symlink to ~/.claude/CLAUDE.md, so both agents see one
# file. (Pointed at $HOME, not at the repo, so it survives moving the repo.)
mkdir -p "$HOME/.codex"
if [ -L "$HOME/.codex/AGENTS.md" ] && \
   [ "$(readlink "$HOME/.codex/AGENTS.md")" = "$HOME/.claude/CLAUDE.md" ]; then
	echo "ok       ~/.codex/AGENTS.md (already linked)"
else
	[ -e "$HOME/.codex/AGENTS.md" ] && mv "$HOME/.codex/AGENTS.md" "$HOME/.codex/AGENTS.md.bak"
	ln -s "$HOME/.claude/CLAUDE.md" "$HOME/.codex/AGENTS.md"
	echo "linked   ~/.codex/AGENTS.md -> ~/.claude/CLAUDE.md"
fi

# --- Monorepo /pr-approve for Codex in any worktree ----------------------------
# Codex worktrees have no .agents/skills (gitignored), so they cannot see repo skills.
# A user-level link makes pr-approve visible everywhere. ~/.codex/skills, not ~/.agents/skills:
# the latter is Claude's skills folder too, and Claude already has the project copy.
if [ -d "$HOME/sideshift-monorepo/.claude/skills/pr-approve" ]; then
	mkdir -p "$HOME/.codex/skills"
	ln -sfn "$HOME/sideshift-monorepo/.claude/skills/pr-approve" "$HOME/.codex/skills/pr-approve"
	echo "linked   ~/.codex/skills/pr-approve -> monorepo pr-approve skill"
fi

# --- Antigravity (agy) + T3 Code plugin sync ---------------------------------
if command -v node >/dev/null 2>&1 && [ -f "$DOTFILES_DIR/gemini/sync.mjs" ]; then
	node "$DOTFILES_DIR/gemini/sync.mjs" >/dev/null &&
		echo "ok       ~/.gemini/config/plugins/claude-harness (+ T3 profiles)" ||
		echo "FAILED   gemini/sync.mjs"
fi

# --- Lock-free process list --------------------------------------------------
# perf-guard and agent-reaper read processes through Session Board's procs helper (ps hangs under
# load). Build a copy from the board's source for when the installed board is older than --long.
if [ -d "$HOME/session-board/.git" ]; then
	node "$DOTFILES_DIR/claude/bin/proc-list.mjs" --build >/dev/null 2>&1 &&
		echo "built    ~/.cache/proc-list/procs" || echo "FAILED   ~/.cache/proc-list/procs"
fi

# --- Scheduled maintenance (launchd) -----------------------------------------
# launchd needs absolute paths, so the templates in launchd/ are rendered with
# this $HOME. A job is reloaded only when its rendered file changed.
AGENTS_DIR="$HOME/Library/LaunchAgents"
mkdir -p "$AGENTS_DIR"
for tpl in "$DOTFILES_DIR"/launchd/*.plist; do
	[ -e "$tpl" ] || continue
	label=$(basename "$tpl" .plist)
	dest="$AGENTS_DIR/$label.plist"
	rendered=$(sed "s#__HOME__#$HOME#g" "$tpl")
	if [ -f "$dest" ] && [ "$(cat "$dest")" = "$rendered" ] &&
		launchctl print "gui/$(id -u)/$label" >/dev/null 2>&1; then
		echo "ok       launchd $label (loaded)"
		continue
	fi
	printf '%s\n' "$rendered" >"$dest"
	launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true # not loaded yet
	if launchctl bootstrap "gui/$(id -u)" "$dest"; then
		echo "loaded   launchd $label"
	else
		echo "FAILED   launchd $label"
	fi
done

install_disk_pressure_cron || echo "WARNING: disk pressure cron was not installed" >&2

echo
echo "Done. Not handled automatically (see README):"
echo "  - ~/.gitconfig.local  — email, GPG signing key, delta pager"
echo "  - ~/.claude/settings.json — replace the ANTHROPIC_AUTH_TOKEN placeholder"
echo "  - ~/.codex/config.toml — needs a real auth token; codex/config.toml is a redacted reference copy"
echo "  - fzf-tab             — git clone into ~/.oh-my-zsh/custom/plugins/"
echo
echo "Open a new shell or run: exec \$SHELL -l"
