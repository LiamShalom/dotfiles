# MCP logins that stay signed in

**Primary party:** Liam, and every agent session on this Mac that calls a remote MCP.
**Distinctive part:** "at all times": no session should find an MCP signed out, and Liam should not
have to run `/mcp` sign-ins during normal work.
**Goal:** every remote MCP stays connected for weeks without a manual sign-in; when a provider
does sign us out, Liam hears about it at once and fixes it with one click.
**Status:** approach approved and built 2026-12-09; smaller picks marked unconfirmed

## Context

Evidence is from Claude Code's per-session MCP logs
(`~/Library/Caches/claude-cli-nodejs/<project>/mcp-logs-<server>/*.jsonl`, about 600 sessions per
48 hours) and the login store (macOS Keychain item `Claude Code-credentials`, key `mcpOAuth`).
Claude Code 2.1.340; about 79 `claude` processes run at once.

**Which servers die (14 days, 2026-11-24 to 12-09):**

| Server | Result |
|---|---|
| linear, notion, figma, granola, intercom, context7, strix, internal-dashboard, DoorDash, pomerado | connected the whole 14 days |
| Jam | died 11-26 05:19 (about 1 day after sign-in); re-signed 11-26 18:33; died 11-27; dead until 12-09 |
| vercel | died 11-25 08:01; dead until 12-09 |
| slack | died 11-27 10:18; dead until 12-09 |
| ramp | died 11-23 23:10; dead until 12-09 |
| posthog | died 12-08 22:12 after 14 good days |

**How they die (proven):** a token refresh is refused, and Claude Code then deletes the stored
login. From then on every session skips the server ("cached needs-auth", about 8,000 skips in 3
days) until Liam signs in again with `/mcp`.

- Jam 11-26 05:19: `Token refresh failed with invalid_grant: Invalid or already used refresh token`
  → `No valid tokens in storage, clearing stored tokens` → `Invalidated credentials`.
- Vercel 11-25 08:01: `invalid_grant: Refresh token is invalid.`
- PostHog 12-08 22:12: `invalid_grant`.
- Ramp 11-23 23:10: `The provided refresh token is invalid or expired`.
- Slack 11-27 10:18: the session found the login already gone (`No token data found`). The event
  that deleted it is not in the main-checkout logs; likely another session's refused refresh
  (guess, not proven).

**Why a refresh is refused (partly proven):** Claude Code already serialises refreshes with a
cross-process lock, and the logs show no second refresh racing the Jam one. Jam's chain refreshed
every 1–2.5 hours all evening and broke at the first gap of 2 h 49 min (02:30 → 05:19, at night,
when few sessions ran). So the likely cause is that these providers expire an unused refresh
token after a few hours, or the overnight gap let the access token lapse past what the provider
allows. The exact lifetime per provider is not proven.

**Keychain read failures** add a second, smaller failure: on 12-09 02:33 three sessions logged
`Credential store could not be read (the login keychain may be locked)`. Claude Code handles this
safely (it does not delete the login), so it is out of scope.

**What exists to reuse:**
- `claude mcp list` (headless, 5.6 s) connects to every server and prints `✔ Connected` or the
  sign-in state. Each connect runs Claude Code's own proactive refresh when a token is near expiry
  (`Token expires in -6557s, attempting proactive refresh`), under its own lock.
- launchd jobs in `dotfiles/launchd/` (pattern: `com.sideshift.*.plist`), logs in `~/.claude/logs/`.
- `mcp-http-bridge.mjs` + `mcp-shared-auth.sh`: one shared local MCP server for all sessions with a
  static local token (used for firestore and the Postgres replica).
- Session Board notifications (`board-browser.mjs`) and the `PushNotification` tool.
- The internal-dashboard sign-outs were fixed server side (dashboard PR #263, a rotated refresh
  token stays valid for 7 days). We cannot do that for third-party providers.

## Approaches

**A. Keep-warm job + instant alert (recommended).** A launchd job runs `claude mcp list` every
20 minutes, day and night. That keeps every refresh chain in use, so no provider sees a multi-hour
gap, and it uses Claude Code's own refresh and lock, so we never write to its login store. The job
also reads the result: when a server shows anything but `✔ Connected`, it notifies Liam once
(Session Board / macOS notification) with a link that opens the provider's sign-in, and clears the
"cached needs-auth" entry after he signs in so open sessions reconnect. Cost: one small script and
a plist. Risk: if a provider's limit is shorter than 20 minutes or is an absolute lifetime (for
example a 7-day cap), keep-warm cannot stop it; the alert still turns a silent multi-day outage
into a one-click fix within 20 minutes.

**B. One shared sign-in broker.** Extend `mcp-http-bridge.mjs` into a proxy that owns the OAuth
login for every remote MCP and refreshes it in one process; sessions connect to
`127.0.0.1:<port>` with the static local token. Removes 79 processes holding tokens and any race.
Cost: implement OAuth (discovery, client registration, PKCE, refresh, sign-in page) for 15
providers, and proxy streaming MCP. Risk: large, and the providers' refresh limits still apply,
so it still needs the keep-warm and the alert from A.

**C. A first, B only if A's alerts show sign-outs continuing.** Ship A now and judge it after
two weeks of its own log.

My pick: **A** (C as the follow-up rule). Every proven death is a refused refresh after a gap, and
A closes the gap with no new auth code. B costs much more and still needs A's parts.

## Decisions

- Approach A. (operator: "Keep-warm + alert", 2026-12-09)
- Interval 20 minutes, also overnight. Shortest proven good gap 2.5 h; 20 min leaves wide margin
  and costs one 6 s run. (my pick, unconfirmed)
- Alert surface: macOS notification only (it stays in Notification Center overnight; a pane tab
  per alert would pile up). One alert per server per sign-out, not repeated each run. (my pick, unconfirmed)
- `USER`/`LOGNAME` are always passed to `claude`: without them Claude Code cannot find its Keychain
  logins, reports every server as signed out, and writes all of them into the shared needs-auth
  cache (`~/.claude/mcp-needs-auth-cache.json`), so every session skips them (found while building).
- A run where more than 3 servers are all signed out is treated as a failed run, not as sign-outs.
- Keychain-locked failures: no change; Claude Code already keeps the login. (my pick, unconfirmed)

## Behavior

1. Every 20 minutes (and at load) `mcp-keepwarm` runs `claude mcp list` from `$HOME` with a 120 s
   timeout and a lock so runs never overlap.
2. For each remote server: `✔ Connected` → record OK. Anything else → record the state.
3. First time a server goes from OK to not OK: notify Liam: "<server> MCP is signed out. Sign in:
   run `/mcp` → <server>". Further runs stay quiet until it is OK again.
4. Server back to OK: log it; no notification.
5. Log every run's states to `~/.claude/logs/mcp-keepwarm.log` (one line per run), so the two-week
   check can count sign-outs per provider.
6. If `claude mcp list` itself fails or times out: log it, retry next run; after 3 failures in a
   row, notify once.

## Party matrix

| Party | Can | Must not | Acceptance check |
|---|---|---|---|
| Liam | see a signed-out MCP within 20 min; sign in once | be nagged every run | force a server to signed-out (remove its login in a test copy) → exactly one notification |
| Agent sessions | find remote MCPs connected | lose tokens to the job | log shows refreshes by the job's sessions succeed; no `invalid_grant` caused by the job |
| launchd job | run headless every 20 min | write to the login store itself; start more than one `claude` at a time | plist `StartInterval 1200`; lock file prevents overlap |

## Tracking plan

Not a product flow; the measure is the job's own log.
**Target:** over 14 days after launch, zero sign-outs for Jam, Vercel and Slack lasting more than
1 hour; each sign-out that does happen is alerted within 20 minutes.
**Baseline:** last 14 days: 5 of 15 servers signed out, outages of 1 to 14+ days.

## Data and backend

No server code. New files in dotfiles: `claude/bin/mcp-keepwarm.mjs`,
`launchd/com.sideshift.mcp-keepwarm.plist`, state file `~/.claude/state/mcp-keepwarm.json`.

## Out of scope

- Rewriting Claude Code's OAuth handling or its login store.
- Approach B (comes back only if A's log shows sign-outs it cannot stop).
- claude.ai connectors (Gmail, Calendar, Docs): they sign in through claude.ai and did not fail.

## Risks and open items

- Provider limits are not proven per provider; the two-week log answers that. Owner: this job.
