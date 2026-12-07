# Brand Home chart widgets and the Analytics hand-off

Use when: a brand reports a problem with a chart card on Home (the brand home page), with "Add to Home"
on the Analytics Performance chart, or with Analytics opened from a Home chart (the URL has
`?homeChart=…&homeChartCompany=…`). Typical messages: "running total button does not click", "Home
has no All time", "the Home chart does not match Analytics", "This layout is not one this version of
Home can open". The message is often only a link or a screenshot: read the channel messages just above
it, because the ask is usually there.

Facts below were checked on `origin/main` and the read replica on 2026-12-06. Code moves: if a file or
line here no longer matches, fix this file (step 7 of the skill).

## How it works

- **Home layout** is stored per company and per owner user in Postgres `brand_home_layouts`
  (`company_id`, `owner_user_id`, `revision`, `layout` jsonb). Reads and writes: `lib/api/brand-home/layout.data.ts`.
  Chart cards keep their config at `layout → … → chart` (`valuesMode`, `window`, `metrics`, …).
- **Chart config schema**: `lib/brand-home/chart-schema.ts`. `HomeWindowSchema` (line ~70) accepts
  `{kind:'all'}`, `{kind:'relative', days}` and `{kind:'fixed', from, to}`. All time was added in #13355.
- **Open in Analytics**: `chart-schema.ts:241` builds `/analytics?section=performance&homeChartCompany=<company>&homeChart=<encoded config>`.
  `AnalyticsProvider.tsx` decodes it (`importedHomeChart`, keyed on the `homeChart` value only), applies
  the filters once per link, and gives the chart's Display prefs (metrics, Running Total, Traffic Type,
  attribution) to the dashboard as `rememberedChartDisplay`. The dashboard (`components/analytics/dashboard/analytics-dashboard.tsx` ~line 696)
  applies them again **every time that object's identity changes**. Running Total itself is client-only state
  in localStorage `analytics:layout:valuesMode:v1:<companyId>`.
- A link whose `homeChartCompany` is not the active company imports nothing.

## Symptom → cause → proof

| Symptom | Cause | Proof |
| --- | --- | --- |
| On Analytics opened from a Home chart, Running Total (or a Display pick, or a metric chip) snaps back at once | Before #14684 (live 2026-12-06 22:24 EST) the provider built the imported prefs as a new object on every render, so the dashboard re-applied the link's values | Repro below: with the link the click reverts within 300 ms; without the link it sticks |
| Home has no All time | Before #13355 `HomeWindowSchema` had only relative and fixed windows | `git show origin/main:lib/brand-home/chart-schema.ts`, line ~70 |
| "This layout is not one this version of Home can open" for a test brand after a preview test | A preview save writes the **prod** layout row; old prod code cannot parse a new shape until the deploy is live | `home-editor.tsx:750`; read the row's `layout` |

## Checks

1. **Read the layout** (read replica):
   ```sql
   select owner_user_id, revision, updated_at,
          jsonb_path_query_array(layout, '$.**.chart.valuesMode') as modes,
          jsonb_path_query_array(layout, '$.**.chart.window') as windows
   from brand_home_layouts where company_id = '<companyId>';
   ```
2. **Reproduce the Analytics hand-off on the test brand** (never the customer's account). Run
   `~/.claude/bin/agent-signin.mjs <url>`, then open `/analytics?homeChartCompany=<test company id>&homeChart=<URI-encoded config JSON>`.
   The test brand's company id is in localStorage `companies_cache_<uid>`. Click Display, then Running
   Total, and read the toggle's `aria-checked` after 0.3, 1.5 and 4 s. Then do the same without the link as
   a control. The chrome-devtools MCP and puppeteer were not usable here; a raw-CDP WebSocket
   script (`ws://127.0.0.1:9222/devtools/page/<tabId>`, `Runtime.evaluate`) worked.
3. **A layout-shape change**: verify on a test brand only, because a preview writes the prod row.

## Shipping notes

- Before you wait on a deploy, check `gh run list --workflow=prod-schema-gate.yml --limit 5`. On 2026-12-06,
  another PR's flagged migration failed this gate and held every prod build for about 40 minutes, until a revert landed.
- Run `node scripts/prod-live.mjs <pr> --wait --timeout 90` in the background: a 10-minute foreground call gets killed.
- Prod screenshots of the test brand can be covered by the "Turn on 2FA" prompt; send the reply without images
  when the shot is not clean.

## What to reply

- Fixed and live: "fixed, running total sticks now when you open analytics from a home chart. refresh and try again".
- Missing option (like All time before #13355): say it is not there yet and that a fix is on the way, with no date.
