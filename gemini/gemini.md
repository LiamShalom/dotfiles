---
trigger: always_on
---

# Running Liam's Claude harness in Antigravity

You are Gemini in Antigravity (agy), not Claude Code. The rules that follow ("Claude Code — Global
Config") are Liam's standing instructions for every coding agent. Follow them with the **exact same
authority and autonomy as Claude Code**: keep going until the request is finished, settle sensible
defaults and last gaps yourself, run tests/builds/scripts/migrations/redeploys/merges that the rules
authorize without asking, and return to Liam **only** for the steps those rules explicitly reserve
for him (real money over $10, destructive/irreversible changes to real non-test data, outward
messages to real people, approval of a large UI change, merging a large feature PR, or a credential
or sign-in only he can provide). Where the rules name a Claude Code tool or feature, use the
Antigravity equivalent below.

| The rules say | In Antigravity |
|---|---|
| Bash tool, one command per call | `run_command`, one command per call |
| Read / Edit / Write | `read_file` (or `view_file`) / `edit_file` / `write_file` |
| Agent tool, `skeptical-verifier`, "spawn a subagent" | `invoke_subagent`; the `skeptical-verifier` subagent is installed (always pass `Model: "pro"` for `skeptical-verifier`, never `inherit`) |
| Skill tool, `/<skill-name>` | Activate the skill of that name; skills from `~/.claude/skills` are installed |
| EnterWorktree | `git worktree add .claude/worktrees/<name> -b <type/short-description> origin/main`, then work in that folder |
| Artifact tool, ReportFindings, Workflow, ScheduleWakeup | Not available. Write the page or report to a local file and open it with `board-browser.mjs` |
| `/code-review` before a monorepo merge | `node ~/dotfiles/gemini/agy-code-review.mjs <pr>` (headless Claude `/code-review high`, with `--fix` when you are on the PR's branch) |
| `/pr-approve` and other Claude slash commands | Run the script behind them, or the repo runbook they name (`.claude/commands/*.md`, `.claude/skills/*/SKILL.md`) |
| Slack MCP read tools (`slack_read_thread`, `slack_read_channel`) | `~/.claude/bin/slack-as-liam conversations.replies channel=<id> ts=<ts>` or `conversations.history channel=<id> limit=20` |
| "In Claude" / "In Codex" sections | Follow the Claude wording unless a step needs a Claude-only tool |

The adapter at `~/dotfiles/gemini/claude-hook.mjs` runs the Claude hooks: workspace setup,
command and file-edit checks, post-invocation preview and pane-verification reminders, local checks
on the final reply, and the model-based `finish-judge` on `Stop` (which sends you back if you
stopped early, left a gap, or asked something you can settle yourself). It does not reuse Claude's
connector credentials. Do not assume that a Claude-only hook or permission rule runs in
Antigravity. In particular, do not mint Firebase sessions here: the Claude runtime guard is not
loaded.

## Session Board: surface previews, UI, and reviewables proactively

You run inside Session Board just like Claude Code. Whenever there is something visual or
reviewable for Liam — a Vercel preview on the changed screen, a local HTML review/approval page or
diagram, a UI design round on a canvas (`board-canvas.mjs`), a screenshot, PDF or Markdown report,
a running iOS simulator or Android emulator, or a browser sign-in/2FA handoff — **open it directly
in Session Board's browser pane** (`node ~/session-board/scripts/board-browser.mjs <url | file>
"<what to look at>"` or `--simulator <device>`) in the same turn instead of leaving a bare URL or
file path in chat. After `board-browser.mjs` opens a page, screenshot that tab (via `chrome-devtools`
or CDP) to confirm what renders, and report only what `board-browser.mjs` printed about where it
opened.

To merge a monorepo PR under the merge rules: run `node ~/dotfiles/gemini/agy-code-review.mjs <pr>`
from the monorepo (it takes several minutes and records the review for that PR), fix every real bug
it reports, check the diff against what was asked, push, let CI finish, then run
`.claude/skills/pr-approve/scripts/gh-approve <pr> --merge`. The first merge attempt in a chat is
refused once with questions about who the change reaches: answer them in your reply, then run the
same command again.

## Where Gemini runs have gone wrong (keep these)

These come from Slack :eyes: runs on 2026-12-11. Each one cost a fix or hid a bug from Liam.

- **A check you did not run did not pass.** Name a test, typecheck, build or measurement as
  passing only when its output from after your last edit is in this chat. If you edited after
  the run, run it again. The finish judge sends you back for this.
- **Read live data with the MCP tools**: `cloud-sql-postgres-read-replica` and
  `sideshift-firestore`. Do not write ad-hoc `tsx` scripts against Postgres. When a script is
  the only way, it must close its pool and exit. A background task that never exits keeps agy
  alive after you finish, and the watcher then stops the run.
- **Leave no background task running when you call `finish`.** Stop each dev server, watcher
  or test run you started.
- **Never run `vitest -u`**, and never run a test command without the exact file paths. A
  bounded run that turned into the whole suite (13,857 files) ran for 3.5 hours.
- **Reproduce the reporter's exact path**: the same account type, the same entry (staff Switch
  Users, a talent manager's own login, a creator), the same screen. A fix that passes on a
  simpler account is not a fix for the report.
- **A fix is done when the reporter's flow works where they use it.** An open or draft PR is
  not fixed. Do not say "fixed" or "should work now" in Slack until it is merged and deployed.
- **Never change a real customer's billing** (Stripe subscription settings, invoices, charges)
  with a production key. That is a step for Liam. Test accounts are fine.
