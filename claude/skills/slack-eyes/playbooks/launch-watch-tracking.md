# Watch alerts (launch watches and their fixes)

Use when: the Launches bot posts "*Watch caught something:*" or a watch verdict in an alert channel
and tags Liam, a message names `node scripts/watches.mjs open-fix <slug>` or `report`, or a teammate
asks whether a launch "worked for real users" or whether an event is tracked.

Facts below were checked on `origin/main` (`scripts/watches.mjs`) on 2026-11-26. Code moves: if a line
here no longer matches, fix this file.

## How it works

- A watch is `ops/watches/<slug>.md`: front matter (`check_after`, `recheck_every`, `on_fail: fix`), a
  Goal, and `sql check` blocks whose columns `enough_data` and `pass` decide the verdict. Read it with
  `git show origin/main:ops/watches/<slug>.md`: the main checkout is often stale.
- Each run writes `~/.local/state/sideshift-watches/runs/<slug>-<ts>/`: `evidence.md` (query results),
  `result.json` (verdict and details), `fix.patch` and `pr-body.md` when the agent proposed a fix, and
  `tree/` (a worktree on the fix branch).
- `node scripts/watches.mjs open-fix <slug>` pushes that patch and opens a **draft** PR on branch
  `watch/<slug>-<ts>`. The checking agent ran no tests. The PR body has no `## Prod change` section.
- The runner allows a fix to change only `check_after` in the watch file (`keptWatchText`,
  `scripts/watches.mjs` ~line 303). It puts back any other edit with a "Keep watch …: a fix may only
  move its next check" commit. Do not try to edit the check SQL in a fix PR.
- `pass = false` with `enough_data = false` is not a failure: the agent starts only once `enough_data`
  is true.

## Symptom → cause → proof

| Alert says | Check | Proof |
|---|---|---|
| N rows still lack a value after a backfill's mark | read the watch's check SQL and run its count on the read replica, with the row times against the mark's `cursor_at` | rows all written after the one-shot mark, so the sweep had stopped before they came (workflow runs, 11-26: 279 summaries, 05:54–16:08 UTC, mark 05:50 UTC). A new mark key makes the sweep run again |
| "fix withheld: … touches scripts/ci/…, which only a person changes" | the run dir has no `fix.patch`; the change is described in `result.json` `details`. Write it yourself in a worktree | mintlify docs automerge (11-27): the main ruleset has `required_review_thread_resolution: true` (`gh api repos/SideShiftApp/sideshift-monorepo/rules/branches/main`), and `mergeable=true` does not show it. Fixed in #12437 |
| external-ad copies "ambiguous", "2 creators or contracts match", or a check that filters `last_seen_at` reads pass=false | recompute the compare on the replica: ad key `video_match_keys` id `'ad:<provider>:'‖video_ref` against ready submission keys (length gap ≤150 ms, `bit_count(('x'‖h)::bit(64) # …) <= 10` on ≥4 of 5 frames), joined to `video_submissions` | nevernevermore (11-28): 150 rows, each 2 candidates of one creator on her 2 contracts. #12458 lets the ad name's `sideshift=<id>` pick the contract. Linked ads are not re-seen by the scan, so drop a `last_seen_at` filter from the check |
| "N failed with permission denied on the operations service", add a grant migration for table X | replica: `has_table_privilege('operations@sideshift-d84ee.iam','public.X','INSERT')`; then `gh pr list --search X` for a teammate's open grant PR before writing one | job invite auto-accept (11-28): false, though the login is in `operations_worker`. #12335 (grant to `operations_worker`) was open but conflicting and older than a newer migration on main: rebase, rename to a later timestamp, `atlas migrate hash`. Lost choices rebuilt from `operations.input->'domain'` + `operation_items` status `succeeded` |
| "Watch … could not run twice in a row: Unexpected token …, \"Done check\"… is not valid JSON" | `~/.local/state/sideshift-watches/state.json` history for the slug, then the run dir's `agent-output.json` `.result` | campaign briefs (12-05): the checker wrote prose or a ```json fence around its verdict and the runtime parsed `result` as JSON. #14329 passes `--json-schema` (`RESULT_SCHEMA` in `scripts/lib/watches.mjs`), so the verdict arrives in `structured_output`. Then `watches.mjs reopen <slug>` and `run --only <slug>` from `<state>/home` |
| "Readout delayed: BigQuery unreachable", log `day N: BigQuery failed (k in a row): ... cannot judge with HTTP 403` | the launch has no run dir yet: read `state.json` history and `log/<day>.log`; dry-run each block as the runner: `CLOUDSDK_AUTH_IMPERSONATE_SERVICE_ACCOUNT=watch-runner@sideshift-d84ee.iam.gserviceaccount.com bq query --dry_run` | pay-shadow launch (12-11): a `bqsql` block read `field_telemetry.drain_volume`; bqsql runs as `watch-runner` (product_analytics only). Fix #15678: make it a `bigquery check` block (operator login; it gets NO `{{day0}}`, so write the release time from `state.json` `launch.day0`), and lint `--bq-dry-run` now dry-runs bqsql as watch-runner. A tick checks out origin/main at its start, so after the merge run `node scripts/watches.mjs run --only <slug>` in `<state>/home` (after `git checkout --detach --force origin/main`); never `reopen` a launch (it wipes day 0) |
| "Readout delayed: BigQuery unreachable", log `... funnel web" cannot judge with HTTP 499` | check log timestamps around the error (120 s = `DEFAULT_TIMEOUT_MS` in `scripts/lib/bigquery-read.mjs`), then run the generated `funnelBq` query as `watch-runner` | creator-mcp-automations (12-14): `funnelBq` (`scripts/lib/launches.mjs`) self-joined per `person_id` across `mcp_tool_call` (1.92B joined rows on Day 1, 14.3B over 3d) and hit the 120 s timeout. Fixed in #16102: window functions over `(person_id, t)` with `person_id IS NOT NULL` (runs in ~1 s; verified 0 mismatches across 78,979 persons on tight windows). Then update `<state>/home` to `origin/main` and `run --only <slug>` |
| a `sql check` "timed out again" or stays thin for weeks while the feature is clearly in use | read the check's exclusion filters against the real rows (replica: which paying campaigns it drops), then `explain` each CTE alone | Adaptive CPM (12-16): the check dropped any campaign with `viewCap`/`viewMinimum`/`maxPayout` (both paying ones set them) and joined all CPM lines to `wallet_ledger` first. #17245: start from curve campaigns (`materialized` CTEs), read terms only for contracts with lines, pick terms like `resolveStoredPaymentStructure` (`campaigns.payment_structure_mode`), cap like `cpmIncrementCents`. Postgres `greatest()`/`least()` skip NULLs: `greatest(0, NULL)` is 0, so guard with `case when … is not null`. Why it sat silent: the runner rescheduled thin forever with no agent; #17249 sends the 7th thin result since the last look (`lookedAtThin`) to the agent |
| a fix is "saved on the watch runner" | `cat <run dir>/fix.patch`, then `open-fix` | the diff in the PR |
| Superwall release watch: "N of M Superwall renewals name `$RCAnonymousID:`", "the 5xx check was not run" | `rc_subscriptions where storeOriginalTransactionId ==` the plan (each holder's `createdAt`), then the plan's `rc_subscription_events` | 12-17: no defect. `pickPlanHolderId` (`webhook-receivers/data.ts`) already ranks a creator record first; at event time only the anonymous SDK-era record held the plan (creator record made by the RevenueCat event 6 s later). A `launch` claim moves it (plan 440003516639206). Never follow `rc_user_aliases` (#9182). 5xx: internal-dashboard `logs_search_webapp` statusCode 5xx per route. Notes added to the watch in #17977 |
| an app watch (`mobile--<slug>`) "day 0 looks wrong", 0 production users fired the event | `~/.local/state/sideshift-watches/state.json` → `launch.platformDay0`; versions per day in PostHog 202481 (`$app_version`, `$os`) | Android shipped 2.39 on 11-11, then the shared version went back to 2.31, so `release: android 2.32.0` matched 2.39. Fixed in #12369: a higher version counts only if first seen on or after the first day 3 users ran the release version |

| accepted-creator accounts watch: reminders sent but "0 lapses", "matches ACCOUNTS_DEADLINE_RELEASE off" | `git show origin/main:lib/campaign-join/accounts-reminders.usecase.ts` (`accountsDeadlineReleaseOn`), PR #12422 body | deliberate hold (11-28): the day-7 end runs only when that Vercel env is `on`; Liam chose to keep it off (only ~11 of 285 brands were seat-capped). Reminder state is Firestore `accountsReminders/<contractId>` (`lastDaySent`, `clockStartedAt`, `lastSentAt`); bells are `users/<uid>/notifications/accounts-reminder-<contract>-<clock>-<day>`. Bells must be `program_update` (#12516): as `handle_approved` every app showed "was approved" |
| a launch readout says an event "carries <prop> on 0 of N events" although the code sends it | grep the prop in the live bundle (`curl` the page, then each `/_next/static/...js`); `read-data-schema` in PostHog 633691; `SENSITIVE_PROPERTY_KEY_RE` in `lib/posthog/client.ts` | signup chooser (11-29): `email_prefilled` was in the prod chunk but the `before_send` privacy filter drops any key with email/token/password/secret/authorization/return_to in it. #12610 keeps boolean values under those keys. Data starts at the deploy, no backfill |

A launch readout ("Day N · At risk") comes from `~/.local/state/sideshift-watches/runs/<slug>-<ts>/`: `evidence.md`
has the guardrail SQL and `result.json` `details` has the daily numbers and the agent's question. Its
"recommendation" can reverse the approved spec. Before you build it, split the guardrail into its parts by day
(numerator and denominator), and split the numerator by listing, for example pool job ids from `spotlight_served`
against all others. Spotlight pool (11-28): applies to listings outside the pool already fell on 11-20 and 11-21,
before the 11-22 launch, and that week had Thanksgiving. So the readout did not prove the cause, and the fill stays
Liam's product call.
Day 7 (11-29): web `gig_apply_completed` has `job_id` (split pool vs other with the job ids from
`spotlight_served`) and `listing_surface` (spotlight/for_you/search/other), but `listing_surface` exists only
from 11-28, so it cannot compare pre-launch. Pool listings had the same ~1.3k-2k appliers a day on 11-18..21
(before launch) as after: no lift from the paid row. Non-pool appliers fell from ~5.4k (11-16) to ~2.7k (11-21)
before launch and stayed ~3.4k-3.9k on 11-23..26. Raw counts mislead (Explore viewers swing): divide by
Explore viewers per day. Then non-pool apply-per-explore was 0.25-0.27 on 11-16..21 and 0.20-0.21 from
11-23; pool listings fell from 0.13-0.17 (11-19..21) to ~0.10. A step on 11-22, when two Explore ranking merges landed
(#11107 tiers + per-creator Spotlight, then #11510 paid pool). The data cannot split those two PRs. Reversing
"nothing unpaid fills the row" undoes the approved spec, so that is Liam's call.
Day 14 (12-07): Liam picked 5 paid + 5 matched on 11-29, live in #12616 (11-30). The readout still said "fill the row back
to 10" (its text was stale). Per-day `bq` on `product_analytics.events_prod` (guardrail SQL grouped by day): 0.234 avg 11-23..29,
0.242 avg 12-01..06, against ~0.30 on 11-19..21. The fill did not move it, so do not build the next row reorder (matched
ahead of paid) on the readout alone. `listing_surface=spotlight` appliers: ~0.8k-1.5k/day since 11-28. Before you build a
readout fix, `git log origin/main -- <file>` the code it names: the fix may already be live.

Attribution redesign day 3 (12-03, "2 of 278 used a new part"): the exposure counted every tab open, and the sidebar v4
(#11504, 11-28) made Attribution a nav item, so tab opens jumped from 42 to 101 a day. Split the seen companies with
`posthog-q.mjs` (`groupUniqArray(company_id)`; the PostHog MCP `execute-sql` timed out three times) against the replica:
`exists(commerce_stores where company_id=…)`. 253 of 278 had no row, so they saw only the existing "Connect a website"
`AttributionNoStore` (funnel-view `setup === 'no_site'`). The prompt already existed: it only lacked events. #13354 adds
`attribution_connect_prompt_viewed`/`_clicked` and moves the watch target to `attribution_funnel_viewed`, min 10.
`db-q.mjs` from a run's `tree/` fails (no data-repos build): use the replica MCP.

Amazon store launch (11-29, "N of M new Amazon stores stuck pending"): split the pending rows before you believe "the
redirect is broken". Join `commerce_stores` (platform 'amazon') to `commerce_oauth_states` on `store_id`. An
unconsumed state with no `credentials_ciphertext` means the brand never came back from Amazon (16 of 22). A row with
credentials and no `provider_account_id` came back and stalled at choosing an advertising profile (5 of 22). The
callback worked for both. #12611 saves the reason in `last_error` and sends `store_connect_failed` (stage, reason).
`store_connect_started` fires when the form opens, so started → connected is far below the rows-based baseline. Shopify's
"2 of 52" is that same mismatch: 0 existing Shopify stores were reinstalled since launch (`shopify_installed_at`), and a
Reconnect click does not fire `store_connect_started`. Vercel logs older than a day answer ExceedsBillingLimitError,
and Cloud Logging has no webapp logs, so check today's attempts with `logs_search_webapp` (route `/api/commerce/amazon`).

Amazon store day 14 (12-07, "fire store_connect_started when sign-in opens"): do not move `store_connect_started`. The pixel
spec and the onboarding card watch read it as the Connect click. #14740 adds `store_connect_submitted` (provider, reconnect).
It fires when Amazon's sign-in URL returns (`startAmazonSignIn`, the one caller of `amazon/connect`) and when a Shopify domain
becomes a store row in `ConnectShopifyStoreModal`. The watch's target and guardrail read it with `reconnect = 'false'`. In the
replica, 23 Amazon stores were pending with no credentials, 1 per company, and none of those companies had a connected Amazon
store. The store list marks them `Finish connecting` (`signInUnfinished`, using the same rule as `findAbandonedConnection`).
That rule excludes a row with an open OAuth state (10 min) or an open handoff link. To test it, start Amazon on the test
brand, leave Amazon's page, then wait for the state to expire. The shared `sideshift_test` local-pg DB can be dirty from
another run: `PATH=/usr/local/bin:$PATH TEST_DB=<name>_test bash scripts/db/create-test-db.sh` builds your own copy.

Connect-store card (#12844, day 3, 12-05, "3 started, 0 connected"): `store_connect_*` events carry no `company_id`. Map
people by `person.properties.email` in PostHog `call execute-sql` (`query-run` is removed), then `find_account`. The 3 starts
were 2 people, and `commerce_stores` had 0 rows for both companies, so there was no `last_error` to read. The internal-dashboard
`postgres_query` refuses `commerce_oauth_states`, so abandonment could not be proven; use the replica MCP for that table.

Pay per install (#12776, day 3, 12-03: "show the connect-your-app row as soon as a no-app brand turns on Commission only"):
the readout's fix was already live. On prod as the Don test brand (no app), Pay step → Commission only → Next shows Rule 1 with
What counts "App install" and the row "Add your iOS app to count installs from creator links. · Add app"
(`[data-results-pay-setup=app-install]`) before Publish (`AppResultPrompt` in ad-performance-section.tsx; sources load once an
install rule exists, `wantsResultsSources`). Check a readout's recommendation on prod before you build it. Clear the test draft after.
Day 14 (12-14, "0 of 22 app-brand campaigns, 8 connected an app; let brands publish with install rule pending"): real 0 on non-test
Postgres campaigns (`is_app_brand` in `campaign-wizard.tsx` checks `appOptions.length > 0`, not `companies.business_type = 'App'`, so
21 of 22 campaigns came from app stores with `credentials_ciphertext IS NULL`; globally only 6 of 70 connected non-test `app` stores across
3 companies had App Store Connect keys, 0 of 52 added since #12776 merged, and 0 SDK-proved; 63 of 70 `results_pay_rule_added` users only
triggered the default UGC Commission only install rule). Two real bugs broke the 8 brands that connected an app from `results_pay`:
(1) `BrandResultsQuery` (`ad-performance-section.tsx`) lacked `refetchOnWindowFocus: 'always'` on `storesQuery` and `resultsPaySourcesQuery`
(global `app/providers.tsx` sets `refetchOnWindowFocus: false` and `staleTime: 3 min`), and never bound the newly added app onto unbound
install rules, so returning to the wizard stayed stuck on `Add app` until restart; (2) `resultsPaySetupUrl` (`results-pay-origin.ts`),
`StoreIntegrationsTab`, and `BrandCommercePanel` (`AddAppForm.onCreated`) opened the iOS SDK `tracking` tab instead of `installs`
(`AppStoreInstallsPanel`). #16083 fixes both (plus `ResultsPayCountingStatus` and `CampaignWizard` `brandAppIds` cache sync). Dropping the
publish gate reverses approved spec Decision 4 (`docs/features/2026-11-28-pay-per-install/spec.md`), so it stays Liam's product call.

Ad permission tracker (#12587, day 3, 12-03: "0 brands saw an ending status"): the status logic was right; the brands never
reached it. Checks: `ad_permission_events` kind `alerted` joined to `ad_identity_bindings` (per-post ends in
`metadata.tiktokCodeEnds`), then `ad_launch_daily_stats` by day for the item's launches. 3 of 4 alerted codes sat on ads whose
last spend was 1-3 cents 5-12 days before; the Ads overview hides a non-live permission on an ad with no spend in 7 days
(`buildLaunchPermissions`), so the `/ads?permission=ending` link showed nothing a day later. The one still spending (NGL) would
show "ending", but its members opened `/analytics` only (`posthog_person_activity` per member uid from
`users/<companyId>/members`). The `/analytics` Ads table (`SharedAdsSpendDrillDown`) shows no permission; only `/ads`
(`AdsSpendDrillDown`) and the post page do. The exposure event had no company: #13350 adds `company_id`. A `ghost-…`
contractor id passes the ask's "on SideShift" check. PostHog `execute-sql` over events timed out here; per-person reads worked.
Day 14 (12-13, "0 asks; ask button hidden when creator not on SideShift"): premise false — joining `ad_permission_events` (`kind='alerted'`)
to `ad_launches` with `launchCreatorId`/`launchJoins` (`lib/analytics/pg/paid-traffic-query.ts`) proved 11 of 11 alerted permissions (40 launches)
had real non-ghost SideShift `creatorId`s, and globally only 1 of 2,628 live `tiktok_post` launches lacked one. Real causes: (1) `sendPermissionAlert`
(`lib/ads/permissions/alerts.ts`) wrote bells only to `users/<companyId>/notifications`, while `GET /api/notifications` reads `users/<auth.userId>/notifications`
and 0 of 1,346 `$pageview`s across the 5 alerted companies were by the company owner uid (0 of 15 bells read, 0 `/ads?permission=ending` visits);
(2) `SpendDrillDownTable` (`components/ads/overview/spend-drilldown.tsx`) kept campaigns/ad groups collapsed even on `/ads?permission=ending` while a
mount `useEffect` fired `ad_permission_status_viewed` over hidden launches; (3) the 68 vs 20 revoked `ad_identity_bindings` were 0 `tiktok_post` / 0
`lengthened_at` (all pre-launch account-level bindings caught in Dec 1/3 reconcile sweeps). #16032 fans out bells via `getCompanyTeamMemberIds`
(`lib/company-team-emails.ts`, keeping `getCompanyTeamEmails` intact for `users-read-ratchet`), switches active company on multi-company bell clicks,
auto-expands `/ads?permission=ending`, and tracks `ad_permission_status_viewed` only when an ad row renders.

Apply completion dip (one-invite-flow day 7, 12-03, "0.60 to 0.46 on Nov 29-30"): completions were flat; starts rose. Split
`gig_apply_started`/`_completed` by `job_id` (completed has no `source`): five listings had thousands of starts, 0 completions. Their
campaigns were `archived` 11-24 (Firestore `programs/<id>.status`) but the listings were reposted 11-29, and every apply wrote
`jobApplyErrors` `job_not_open` (Firestore, query by `jobId`; 4,787 on one listing). `gig_apply_started` fires before every gate
(`job-detail-modal.tsx`). Without those listings the rate held 0.59-0.62. Repost/unarchive never checked campaign status: #13402.
Live listings on archived campaigns (replica: `jobs` join `campaigns` on `program_id`, `posting_status='completed'`, not expired) were
closed with `archiveCampaignListings` (manifest `~/Documents/cs/sideshift/ops-manifests/2026-12-03-archive-listings-of-archived-campaigns.*`),
but one agency's automation unarchived 21 of them 3 min later (Firestore `auditLogs/<companyId>/events`, action `job.unarchived`;
the PG `audit_events` table is empty). #13402 (live 12-03) refuses repost/unarchive with 409 `CAMPAIGN_NOT_ACTIVE`; the 22 left
were closed after it went live. The agency then created new listings on archived campaigns; #13431 (live 12-03) refuses
create and live-edit on archived/paused (draft still passes: `allowDraft`), and the wizard skips a refused listing.
The scripts/posthog-q.mjs is missing from a stale main checkout: run it from a run's `tree/`.

Mobile watches live in `SideShiftApp/sideshift-mobile` `ops/watches/` (cached in `remote-watches/`). Launch
code is `scripts/lib/launches.mjs` + `launch-runner.mjs` on `origin/main`; the main checkout is stale. To re-run a
launch from day 0: `node scripts/watches.mjs reopen <slug>` (clears state), delete the old PostHog dashboard, its 4
insights and the annotation (the runner reuses a dashboard by name, with the old dates), then
`node scripts/watches.mjs run --here --only <slug> --no-agent`: it should print "waiting for release". The
day-0 query must stay one grouped scan of app opens with a LIMIT: every iOS event over 60 days returns 504
after about 10 s, and HogQL returns 100 rows without a LIMIT.

**Sidekick connector launch with connects but 0 tool calls** (HubSpot day 7, 12-06): before you blame the
callback, check that the turn ever saw the connector. Replica `sideshift_ai_executions.turn_config->'historyState'->
'telemetry'->'latency'->'controllerMs'`, daily median of `connectors`. It went from about 120 ms to about 4–6.7 s from 11-30. Vercel
logs showed `[connectors] advertisement failed … TimeoutError` on 8 of 8 turns. Cause: the synchronous toolset build
(`consolidated-tools/scope-reach.ts`, seconds per instance) ran inside the 3 s optional-context deadline. #14516
starts that deadline after the build. A callback is fine when other connectors connect through the same route
(Slack, Notion did). Vercel logs return ExceedsBillingLimitError past about 1 day, so read old turns from that table.
A prompt-only "offer the connector" rule was ignored by the model. Use a deterministic appended line.
Day 14 (12-12, "0 of 2 HubSpot, 0 of 15 Gmail"): `controllerMs` values are cumulative from controller start, so check
`connectors - tools` (about 81 ms on 12-12; #14516 holds, 0 `[connectors]` errors in `field_telemetry.webapp_request_logs`).
Unconsumed starts stay in Firestore `sidekickConnectorFlows` (`consumeConnectorFlow` deletes on callback): all 18 Google
starts (15 Gmail, 2 Calendar, 1 Drive) never reached `/callback`, even for users who connected Slack/Notion in the same minute.
Root cause on `sideshift-d84ee` (`Google Auth Platform → Audience` & `Data Access`): the project hit its lifetime 100/100
unverified OAuth user cap, and `gmail.modify` (restricted), `drive.readonly` (restricted), and `calendar.events` (sensitive;
only `calendar.events.owned` is verified) are unverified, so Google hard-blocks every new external user. HubSpot `/start`
opens HubSpot's OAuth Bridge cleanly (app still unverified: asks installers to type "I accept the risk"); 0 of 8,055
non-test Sidekick user messages across 1,792 companies since launch mentioned HubSpot or CRM, and 0 `sideshift_ai_connector_requests` asked for it.

Before you trust a fix that re-runs a sweep, check that the stuck rows can be rebuilt. For workflow
summaries: each has a `workflow_engine_runs` row with `outcome = 'fired'`.

## Shipping the watch's fix PR

1. Review the diff yourself and run `/code-review` on the PR. Make your edits in the run's `tree/`
   (the branch is checked out there, so a new worktree on it fails), then commit and push.
2. Add a `## Prod change` section to the body (`gh pr edit --body-file`). The edit starts a new
   "Prod change" run. Re-run **that** run if it was cancelled. `gh run rerun` of the old run reads
   the old body and fails again, and it cancels the new run.
3. Run `gh pr ready`, then `gh-approve <pr> --merge`. It exits without merging while checks are still
   pending, so run it again once they are green. The merge hook asks four questions (accounts
   reached, approval, UI, copy-sweep); answer them in chat, then run it again.
   `~/.claude/bin/copy-sweep` is not on PATH.
4. Deploy: the GitHub "Vercel" commit status can stay `pending` after the deployment is Ready. Check
   with `npx vercel inspect <target_url> --scope side-shift`, then prove the result in the data. For
   the workflow fix that was the new cursor row in `workflow_engine_cursors` and a 0 count.

Agency client billing day 3 (12-03, "7 viewed, 0 saved"): the readout's "none opened a modal" was not provable, because no event
existed between `agency_client_billing_viewed` and `_saved`, and `raw_session_replay_events` had 0 rows for all 14 sessions.
`scripts/posthog-q.mjs` is missing from the main checkout: run it from the run's `tree/`. Previews (`*.vercel.app`) send no
PostHog events, so only a unit test can check a new event before deploy. #13401 put Set up retainer / Add fee buttons in the
empty row cells and added `agency_client_billing_action_opened` (action, source button|menu). The Retainer column needed
`minmax(152px,…)`, or at 768-1024 wide the button ran into the next column (the responsive sweep catches it only after the fix:
measure button right vs cell right).

Signup chooser day 7 (12-04, "checkout returns outside the markets 58%"): the drop sits before checkout and before launch. Split
non-market `fl_s1_site`/`fl_s3_confirm`/`fl_s9_approve` (uniq person_id) and `onboarding_checkout_returned` by day and in 6-hour
buckets. s3/s1 fell from ~50% to ~30% at Nov 11 ~01:00 ET, the hour #9575/#9403 (brand-name refusals) merged; s9 fell from ~155/day
to ~65-90/day by Nov 13 (#9892 creator-switch offer, Nov 12). Returns: 9.6/day Nov 5-12, 14.3/day Nov 13-16 (a bump that inflates
the 14-day baseline), 6.5/day Nov 17-26, 6.0/day after launch. `outcome` (launching/not_entitled) did not change. Current
`companies.active_subscription_id` is biased by cohort age (older cohorts have churned): do not compare cohorts with it.

Reddit UGC day 3 (12-05, "0 of 208 savers picked Reddit"): `result.json` had `needs_code_fix` false. The tracking prop
already carried snapchat and linkedin, so this was a discovery problem. The readout's "New" badge shipped in #14508:
`PlatformChip` (`components/campaigns/wizard/primitives.tsx`) takes `isNew`, and `isNewCampaignPlatform` in `lib/platforms.ts`
dates each tag (Reddit until 2027-02-01). On a selected chip, a `bg-white/20` tag on the blue sheen failed contrast (2.4:1).
Use a transparent fill with a `border-white/40` outline. Prod check: `agent-signin.mjs https://app.sideshift.app/campaigns/create`
(not sideshift.app), name the campaign, Continue, then Clear Draft.

SideChat hide comments day 3 (12-10, "0 switched on, 0 hidden"): real 0, not tracking. Workflows are stored in the Firestore
company doc (`users/<id>.integrations.slack.workflows`), not Postgres. Hide runs: replica `workflow_engine_runs` since the
merge, `evidence::text ilike '%hide%'` also matches post captions ("hide their acne marks"), so check each hit's node; the only
real hide nodes were proof (`lQDz…` Dev Testing Liam) and `demo-cluely`. BQ `workflow_hide_comment_switched_on` and
`sidechat_comment_hidden` had 0 rows. The step is reachable from the builder's add-step menu AND a premade template
(`sidechat-hide-comments` in `lib/workflows-builder/premades.ts`), so "only in the add-step menu" is wrong.
Day 7 (12-12, "0 of 485 exposed companies hid a comment"): still real 0 and no bug. Saving an active `sidechat-hide-comments`
workflow on prod (`Dev Testing Liam`) landed `workflow_hide_comment_switched_on` (`platform=server`) in BQ `product_analytics.events`
within 1 s; all 27 companies with `workflow_builder_saved`/`workflow_list_switched` had 0 `sideChatHideComment` entries in Firestore,
and `sideshift_ai_workflow_draft_versions` had 0. All 19 `workflow_builder_check_failed`/`save_failed` events were on DM (`sidechat_*`)
or non-hide workflows (not the 2 replay flags). Exposure/discovery gap: 417 of 485 `workflow_list_viewed` companies had 0 workflows,
only 61 clicked New Workflow and 13 saved any workflow (2 picked `sidechat-hide-comments`, both had 0 campaigns in Postgres), while
303 companies configured SideChat on the campaign wizard (`workflow_sidechat_saved`) where hiding comments is not surfaced (nor in
`WORKFLOW_TIPS` / Ideas tab). `instagram-comment-dm` Cloud Run job is up to date (deployed 12-12).

X SideChat day 1 (12-11, "Tracking broken, 0% list X"): not tracking. #13375 offered X only to test brands and the
`sidechat_youtube_x` grant (`sideChatXAvailable`, `lib/api/instagram-comment-dm/access.usecase.ts`). Replica
`feature_grants where feature_key='sidechat_youtube_x'` had one row, a test brand. A launch readout of "0 offered" means
check the platform's availability gate first. Liam opened X to every brand (#15662, 12-11) and moved the watch's `pr:` to it
before `watches.mjs reopen`: a `release: merge` launch counts day 0 from the `pr:` merge. YouTube stays gated: Google has
verified only `youtube.readonly` and `youtube.upload` for `sideshift-youtube-oauth`, not `youtube.force-ssl` (Gmail from
api-oauth-dev-verification-reply). Without that, every creator's YouTube connect would ask for an unverified scope.
"Dev Testing Liam" reads `isTestAccount` true in Firestore, though the PG `is_test` is false, so it cannot serve as a
non-test control for a gate.
Day 3 (12-14, "3 of 52 offered X, widen the sideChatX flag"): no defect and false premise. `sideChatX` is already on for every
brand with SideChat since #15662 (`app/api/feature-flags/route.ts:78`; PG `features`: `campaign_comment_dm` and `workflows_beta`
both `default_enabled=true`, 0 deny rows), `X_ACTIVITY_WEBHOOK_ID` is set in Vercel prod, and `instagram-comment-dm` is current
(`1482a2fc11`, 12-12). `CommentDmSettings` (`components/campaigns/wizard/comment-dm-settings.tsx:229-230`) only lists X when the
campaign's Requirements (`campaignPlatforms`) include `twitter`: 0 of 21 saved campaigns in `sidechat_platform_offered`, 0 of 24
new campaigns from those 52 companies, and only 2 of 161 global non-test campaigns created in the 3-day window included `twitter`;
the 3 companies offered X were `campaign_id=null` drafts with 0 campaigns in PG, and 0 of 70 active X-campaign companies opened
SideChat setup. Also note: 116 of 174 `workflow_sidechat_saved` events had `workflow_id=null` (ordinary campaign saves with
SideChat off).

## "Tracking broken": DB writes with no success event

Before you call capture broken, check that the writes came through the screen at all (agency client billing, 12-01):
- Read the write rows' `created_by` / `written_by_kind` and the writer's PostHog session around each `created_at`. If the
  screen's `*_viewed` event is missing, or the browser sat on another page (`/admin`), the write came from an agent or a
  script, not the UI. Two writes 3 s apart are never a person filling a form.
- Then save once through the real UI on prod as the test account and query PostHog by `distinct_id`. Browser events
  land about a minute late: query again before you decide one is missing. A hooked `window.fetch` does not see
  posthog-js requests.
- Test agency `liam-test-agency-20260917`: member `liam+pr7474-member@sideshift.app` (Admin, password `sideshift`)
  signs in with the password form in an isolated context. It has no money rights on the clients, so every billing
  write gets 403 "You need permission to move funds…" (a `save_failed`); Statement → Download CSV is the tracked
  action that succeeds (`saved`, action `statement_csv`).

## Reply

The alert is a bot post. If Liam answered it in the thread ("ill take a look"), close it with one untagged
line: what shipped and the number that proves it. Example: "fixed in #12261, the backfill re-ran and
all 279 are grouped now (0 left without a group)". Do not react to the bot message.

Attribution redesign day 7 (12-07, "4 of 23, preselect a step"): a `bqsql` check runs by hand with `bq query --use_legacy_sql=false < file.sql`,
after you replace `{{day0}}`/`{{until}}` and `events_prod` with `` `sideshift-d84ee.product_analytics.events_prod` ``. In a list of companies,
events with no `company_id` form one blank "company" that counts in both seen and used, so 4 of 23 was 3 real companies.
`attribution_row_highlighted` (row clicks, #13488, 12-03) was not in the used list. #14739 fixes both in that watch. The spotlight-pool,
sale-commission, attribution-all-sources and connect-fee-statement watches use the same `DISTINCT company_id` pattern. The readout's
"preselect a step" changes the approved default view (no step picked, so the table ranks by sales). Replays with no clicks do not prove
that brands missed the controls, so that is Liam's product call.

Sale commission day 3 (12-08, "both Whop connections fell to error: key missing a permission"): not the keys. Both stores
(`commerce_stores` platform 'whop') got `updated_at` 51 ms apart at 21:45:22Z, on the first request of one cron run, 5 min after
both had synced; the brands are unrelated. The text was our fallback "This Whop API key is missing a permission.", so the 403 had
no Whop JSON error: Whop's own refusals carry `{"error":{"type":"forbidden","message":…}}` (probed live with `WHOP_APP_API_KEY`).
A refunds cursor "stuck" in `provider_state` is only the ceiling at the oldest watched pending payment, not a 403. #15017: a bare
401/403 is a failed read, and refused stores of every provider are read again hourly and reconnect on a good read. Agents cannot
decrypt store keys (no `META_TOKEN_ENCRYPTION_KEY` in Actions), so a store repair goes through the deployed cron.

Sale commission day 14 (12-18, "97k sales, 0 credited to a creator link; make sign-up tracking part of saving the rule"): the
readout's "not a code defect" was wrong. Its 21 "first sale" companies are mostly brands with a Stripe/Whop connection and no
sales you send rule. List the real rule campaigns from `campaigns.payment_structure` (`jsonb_path_exists(..., 'strict $.** ?
(@.salesFrom == "events")')`), then per campaign: active `contracts.campaign_id`, `creator_bio_links`, `campaign_bio_link_settings`.
Cloum had 234 active creators and 0 links: link in bio was on only with a saved setting or an app-result rule
(`bio-links.usecase.ts` `ensureLink`/`linksFor`). #18478 turns it on for a rule that reads a connected website and opens that site
with `ss`. Rules on Whop/Stripe only, or `setupPending` with no source, still cannot credit anyone: that is the sign-up tracking
product call. `commerce_tracking_links` for bio taps are made lazily on the first tap, so 0 rows there alone proves nothing.

Products hub day 3 (12-08, "0 of 132 acted, connect-store CTA on empty Stores"): no defect. The run's `result.json` checked
`commerce_sample_requests`: no real request was reviewed after day 0, and the first real offers came 12-07, so the 0 is real.
`store_connected` by NY day (bq, `events_prod`, `COUNT(DISTINCT person_id)`) exists only from 11-22; weekdays 7-9, weekends 2-4,
and the "since" window was a weekend (12-05/06: 4, 3; Mon 12-07: 8). The empty Stores view (`BrandCommercePanel`) already shows
every provider with its own Connect/Add button (`EmptyProviderCard`), so the readout's CTA is a product call, not a fix. The
"auth-code modal" replays carry no session id in the run dir; the test brand sees a sitewide "Turn on 2FA" prompt on Products.

Creators-page move (12-08, "guardrail broken 40%"): the guardrail summed `moved_count`/`failed_count` per click, so a
refusal plus its "Move anyway" retry scored a failure and a success, and every recorded refusal was a deliberate server
check (campaign window, payout start date). Liam picked "count per creator". #15240 adds `moved_contract_ids` /
`failed_contract_ids` to `creator_move_finished` and the watch dedups by contract (`LOGICAL_OR(moved)`), counting only
events that carry the ids. `events_prod.properties` is JSON: `JSON_VALUE_ARRAY` works; test a check's logic with a
`JSON "..."` literal CTE in `bq query`. A "watch only" CI test job plans tests and does not run them: run the file on the
Studio (`HEAVY_REMOTE_FORCE=1 heavy npx vitest run <file>` from a sparse worktree holding package.json + lockfile).

Products hub day 14 (12-18, "5 of 64 store-holders acted; open Samples on a one-click offer prompt; drop no-store viewers"): no
defect. `products_page_viewed.has_store` is true for ANY connected store; of the 64, only 14 had a Shopify or Amazon store
(`commerce_stores` platform in shopify/amazon, status connected: the only providers whose `samples` is not 'none' in
`lib/commerce/providers/registry.ts`); the other 50 had App, Pixel, Stripe, Whop or attribution connections. All 6 companies with
sample events were in those 14, so the real rate was 5 of 14 (36%). A sample-capable store with no sample product already gets
`ChooseSampleProductsStep` ("Set up samples", `components/products-hub/hub-states.tsx`) since #13016. The `?view=stores` Settings
visits stopped 12-10 (#15309 redirects them before the event fires; bq by NY day: 0 from 12-11).

Reddit UGC day 7 (12-10, "no Reddit post synced since Nov 30", "show Reddit on the step 2 chips with its pay-per-post
note"): neither was a defect. All 92 Reddit posts sit on "Dev Testing Liam" (`lQDzvcQWJCZRZ12Ks0zpWTzv9xx1`), which
has `is_test=false`, so the watch counts it as the 1 company. Its test campaigns were archived on 11-30 at 10:30Z, and
archived campaigns stop syncing (last `contract_post_metrics.last_synced_at` 05:23Z that day). The real Reddit campaigns
(easyApp, Socialfrog) had only `pending` contracts. A live `reddit-search-v2` call (`X-API-Key`, `author:NASA`) answered
200. Reddit has been a chip on step 2 since launch, with a "New" tag since #14508. Per-platform saves come from BQ
`campaign_wizard_result` (UNNEST(SPLIT(platforms))); Reddit had 2 vs LinkedIn's 3, so visibility was not the gap. Before
you build a readout's UI suggestion, `git log -S` the component: the fix may already be live.

ads-sync freshness watch (12-11, "Meta median/p90 53, app limit hit 100%, stopped Meta reads in 38 runs"): not the hourly budget.
Meta's code 4 / subcode 1504022 refusal is momentary. Each stop came 1-3 min into a run, and full runs followed. Before 12-06 it
came 2-4x/day too, and those runs still read every Meta brand (`ads-sync complete` `meta.companies` 88/88). #14509 (12-06) made
one refusal stop every Meta read for the rest of the run (app 100% for 10 min). The insights header never warned first: 0 `wait`
throttle lines in 7 days. #15685: one refusal waits 60 s, the 3rd in 10 min stops. On the next run Meta was at median 18/p90 18.
Count stops per run with gcloud `textPayload:"stop Meta reads"` and compare `meta.companies` in `jsonPayload.msg="ads-sync complete"`.

Google Ads credit card day 14 (12-11, "single-offer Get started got 0 clicks"): the readout's window mixed two card forms.
Split `ads_new_advertiser_offer_*` by day and by offers per company-day (`ARRAY_AGG(DISTINCT provider)`): the single-offer card
(off-site link) ran alone 11-27..12-09, ~25 companies, 0 clicks; from 12-09 (#15026) every company got the combined card (opens
Settings in-app), 6 of 54 clicked on 12-11. #15657 made the single card open Settings too. The merge hook calls a changed click
target large UI, so it needs Liam's OK. The prod "Vercel" commit status can stay pending after Ready: `npx vercel inspect <target_url>`.

Creator referral links day 1 (12-12, "0 applicants_referred_by_filtered, check /api/applicants/referrers in Vercel logs"):
route and tracking both worked. `field_telemetry.pg_analytics_queries` (`query_name = 'jobs:applicants-referrers'`; quote `` `rows` ``
in BigQuery) and `field_telemetry.webapp_request_logs` answer full-window route health and row counts without Vercel's 24h log cap:
7,147 filter-list calls, 0 errors, 161 of 686 exposed real brands got nonzero rows (23.5%). Note `field_telemetry` (US) and
`product_analytics` are in different BigQuery locations so they cannot be joined in one query. Live prod test on Dev Testing Liam
confirmed `applicants_referred_by_filtered` lands in `product_analytics.events`. #15939 adds `applicants_referred_by_section_shown`
(verified live in `product_analytics.events`), updates the watch context query, and fixes `scripts/lib/launch-runner.mjs` so classic
`sql` blocks in launch watches substitute `{{day0}}` and `{{until}}`.

Request ad access modal day 3 (#15029, 12-12, "3 of 56 companies sent, 5%"): joining the 56 Day-3 `ad_access_request_opened`
(`section = 'accounts'`) companies from BQ `events_prod` against Postgres `contracts`/`contract_social_profiles`/`ad_creator_authorizations`
proved 45 of 56 had 0 eligible candidates (44 had 0 campaigns and 0 contracts, opening from `ConnectedAdsCard` on `/analytics`).
#15934 waits for the first Accounts page to settle and logs `candidates`/`creators` (or `load_failed: true`), filters the watch
target to `candidates > 0` with `last_sent >= first_open`, and filters the Postgres context query with `requested_by_user_id <> creator_id`.
Live prod verification for test accounts reads `sideshift-d84ee.product_analytics.events` (not `events_raw`).

All-campaigns fit tabs day 3 (#15036, 12-12, "make Great fit the first tab shown instead of Newest"): Great fit was already the
default (`applicants.view` defaults to `'great'` in `components/applicants/applicants-view.tsx`). Splitting `applicant_review_ui_exposed`
by first `view` and whether `person_id` visited before launch showed 141 of 183 new users (77%; 141 of 144 without a pre-Nov-24 visit
or prior `All` click) landed on `great`, while 233 of 559 returning users (41.7%) landed on `newest` because pre-#15036
`pinStoredViewToNewest` had written `'newest'` into `filters:applicants.view:v1:<companyId>` and #15036 never bumped the storage version
(returning `great` starters opened from a fit tab at 39.6%, returning `newest` starters at 7.3%; overall only 322 of 742 exposed opened
from any All-campaigns tab). #15938 bumps `APPLICANTS_VIEW_STORAGE_VERSION` to `2` (`lib/applicants/tier-view-state.ts`). Note:
`events_prod.company_id` is a top-level column, not inside `properties`.

Adjust integration day 3 (#13379, 12-12, "tell a connected Adjust store when no callback arrived within a few hours, with callback setup steps"):
no defect and wrong premise. Query `commerce_tracking_links` and `commerce_pixel_events` for the connected Adjust stores before blaming callback
setup: all 3 real connected stores across 2 companies had 0 tracking links and 0 clicks (one company had 0 active contracts and 0 posts despite
wiring SideChat to its Adjust store; the other kept its bio and manual links on its website store with no SideChat workflow). Adjust installs and
chosen events need no Adjust Server Callbacks setup: `lib/commerce/adjust/links.ts` puts signed `install_callback` and `event_callback_<token>`
on every click URL automatically (server callbacks are optional for subscriptions and revenue). Unreported Adjust stores (`firstCallbackAt` null)
already show `Setup required` (`components/commerce/store-status.ts`), and `runAdjustStalenessCheck` (`lib/api/commerce/adjust/staleness.usecase.ts`)
flags stores with >=50 taps and 0 callbacks in 7 days as `Needs attention`.

Ads connect fewer clicks (#14415, 12-12, "0 of 9 X connects verified, all 7 closed as no_accounts"): two real defects. First, #14415
dropped `force_login=true` from `app/api/x/ads/init/route.ts`, so retries after `no_accounts` re-authorized the browser's existing X
session in 8-15 s. Second, all 7 real verified Snapchat rows in `ad_connections` had `verified_at` NULL (vs 854/854 across the other
7 providers), causing the watch's `verified_at is not null` check to under-count Snapchat. #15977 forces X login via `xShouldForceLogin`
(`lib/ads/providers/x/connect/store.ts`) after any `NO_ACCOUNT_REASONS` or `cancelled` outcome (keeping 1-click on first try and after
`connected`) and stamps/clears `verifiedAt` across all four Snapchat write paths (`snapchat-connections.usecase.ts`,
`snapchat-assets.usecase.ts`, `AdConnectionGrantPatch`). Also note: `refreshSnapchatDiscovery` does not yet reconcile an in-flight token
refresh via `readSettledSnapchatConnection`, so its first `compareAndSwapConnection` after an expired access token refreshes can miss.
Follow-up (12-15, "7/96 verified, 24/96 on picker, wave of 54 new single-user workspaces"): zero picker defects in #14415. Three causes:
(1) 27 of 98 rows (28%) were test accounts (`is_test=true`, `Enterprise QA (test)`, `lQDz...`) because the watch did not filter them;
(2) #15592 (merged Dec 10 23:02Z) opened all 5 platforms from 13 beta brands to every brand, bringing 59 rows from unsubscribed zero-campaign
signups (`billing_status IS NULL AND active_subscription_id IS NULL`, 1/59 verified = 1.7%, matching TikTok 1/29 = 3.4% for that cohort;
non-test subscribed/paid brands rose 4/13 = 30.8% -> 5/12 = 41.7%); (3) real bug in `lib/api/ads/snapchat-oauth.usecase.ts` (`:103`, `:147`)
and `lib/ads/utils.ts` (`PLATFORM_SIGN_IN_PENDING.snapchat`): Snapchat created pre-OAuth rows as `status = 'pending_asset_share'` instead of
`'pending_auth'` (12/19 Snapchat rows had no token vs 0/1,418 across all other providers), leaking abandoned consent rows into
`/api/ads/connections` and Brand Home `homeAdAccountTasks` (`lib/brand-home/ad-attention.ts:54`) and inflating `on_picker` by 11 rows.
#16932 switches pre-OAuth Snapchat rows to `pending_auth`, hides pre-OAuth/no-token Snapchat rows in `isListedConnection`, and updates the
watch SQL (excluding test accounts, scoping SQL 1 to subscribed brands with null-safe `is distinct from` and `jsonb_typeof`, counting
tokened Google/X `pending_auth` and Reddit `pending_asset_share` rows under `on_picker`); all 12 legacy no-token Snapchat rows were
repaired to `pending_auth` via `compareAndSwapConnection` (`2026-12-15-repair-snapchat-pending-auth.json`, 0 left).

Brand v4 sidebar day 14 (#11504, 12-12, "21.4% vs 25%, move Posts and Attribution out of Business into Manage"): no defect and wrong
premise. The watch target omitted `Creators` (`/analytics?tab=creators`, 16,554 picks), which was an Analytics page tab right before
#11504 (`e0cd19cb41a~1:components/nav-main.tsx` line 368); counting all 7 promoted tabs gives 28.2% (69,219/245,655). Two days after
launch, #12650 intentionally hid `Disputes` unless a pending dispute needs response (dropping Disputes from 160/day to ~35/day). Even on
the 6-tab list, share rose from 20.8% (week 1) to 22.0% (week 2; 24.4% Dec 11, 23.3% Dec 12). Compare Analytics tab opens before vs after
by summing `analytics_page_viewed` + `analytics_tab_selected` (`analytics/page.tsx` fires `pageViewed` on mount and `tabSelected` on tab
switches): `Posts` grew +12% brands (1,601->1,792; direct entries +64%) and `Attribution` +79% brands (488->874; opens +96%) in Business,
while `Payouts` below them got 9,116 picks and `Ads` in Manage got 4,588 (same as `Posts` 4,536). Viewport height (<750px vs >=900px) had
no drop in Posts/Attribution share (2.05% vs 2.11%, 0.72% vs 0.81%).

Link in bio QR codes day 3 (#14573, 12-13, "replays show stalled downloads; put QR on creator list or campaign page"): no defect and
false-positive Vision replays. `QRCodeSVG` in `components/links/link-share-actions.tsx` renders synchronously with no loading state;
live prod downloads on `Dev Testing Liam` (`00PEViipK1JGQ3Vhjnj9` / `f86SfH1Br1HMxeAjlOC2`) fired instantly and landed
`bio_link_dialog_viewed` + `bio_link_qr_downloaded` (`side` brand/creator, `png`/`svg`) in `product_analytics.events`. All 20 sessions
sent to PostHog Vision (`GET /api/projects/633691/vision/requests/?reference=2026-12-06-bio-link-qr-launch`) were passive `side=creator`
contract-modal opens (18 `ineligible`, 2 `succeeded`); decompressing the `blob_v2` `cv: 2024-10` latin1-gzip rrweb snapshots for both
sessions proved neither clicked any QR button — both clicked contract tabs and `makeCtaButton` (`Check posts` / `Checking...` spinner in
`contract-detail-modal.tsx:1578`), which masked-text Vision misread as a stalled QR download. Low brand reach (6 of 139 bio-link brands
visiting `/campaigns/:id`, while 1,263 brands visited `/analytics?tab=creators` where default All-campaigns has no `Link in bio` row item)
is a discovery/UI placement call, not a bug. `3,752` non-bot `link_events` bio views is normal steady-state (~900–1,400/day since Nov 24);
only 74 of 1,051 active bio-link companies have a connected store (2 bio-link orders in the last 30 days).

Simple pixel setup day 3/7 (#14403, 12-13, "2 of 13 recorded", "builder detection missed 18 of 20 sites", "keep waiting state / lead with builder-free CTA"):
both readouts misread their own events and suggested UI that already shipped (`WebsiteSetupFlow` already stays on "Waiting for your first visit" polling every 3 s and already leads "Add the code" with "Copy AI prompt" and "Email to my developer" above the builder picker). `website_pixel_first_event` is emitted server-side with `distinct_id = company_id`, so the person-keyed `funnel` block dropped 4 of 6 recording companies (team members / sub-account users): real conversion after taking the code was 6 of 13 (46%), not 2 of 13 (15%). `website_setup_viewed` fires on step 0 before a domain is saved: 22 of 40 companies never saved a website (13 un-onboarded with 0 campaigns and no sub, 3 connected Whop/App instead, 6 closed step 0). On `website_site_checked` (`purpose = 'detect'`), `result = 'not_found'` means the snippet is not yet on the page, not that builder detection failed — `properties.builder` matched 13 of 19 scanned sites (68%). One real bug found by fetching non-recording sites: a Framer brand pasted curly quotes (`src="“.../commerce/pixel.js”"`) and `checkStoreSite` (`lib/api/commerce/site-check.usecase.ts`) falsely reported `installed_no_event` because it only checked `codes.has(store.pixelCode)`. #16006 adds `bad_quotes` (linear `tokensAround` scan in `site-check.usecase.ts`, unified `SiteCheckResult` in `lib/commerce/types.ts`, inline red error in `parts.tsx`) and updates `ops/watches/2026-12-05-simple-pixel-setup-launch.md` to score mature saved-website cohorts (`store_connected` `provider = 'custom'`), add a company-level funnel, and filter `%.test`/`%.example%`/disconnected rows in Postgres.

Campaign created popup day 7 (#12295, 12-13, "97/178 acted, 95/178 listed in 24h; make List default and confirm before skip"):
`List on Marketplace` was already the primary blue CTA (`variant="ds-blue"`). Joining all 178 `campaign_created_popup_viewed` `program_id`s from BQ `events_prod` against Postgres `jobs` (filtering out auto-created `residual->>'inviteOnly' = 'true'` jobs, camelCase `inviteOnly` not `isInviteOnly`) and `contracts` proved real 24h listing was 106/178 (59.6%; 112/178 = 62.9% ever) vs 50.5% baseline, and all non-test campaigns rose 65.7% -> 67.0% pre vs post launch. Two real bugs caused the undercount and friction: (1) `JobEditorModal` (`components/modals/job-editor-modal.tsx`) never emitted `marketplace_job_published` on create, dropping 13 of 111 published listings (making `edit_listing` look like 7/20 instead of 13/20 in 24h, 15/20 ever); (2) shell gates (`PlanWelcomeGate`, `OnboardingCallGate`, `CardDeclinedGate`, `TrialRecapGate`, plus `useWinSurfaceClear` / `dwell-overlay.ts`) did not know about page-local `CampaignCreatedWelcome`, so `plan_welcome_shown` interrupted 7 of 178 popups (4 of 9 `no_choice` popups, all 4 of whom listed 2.5-26.6h later). Of the 72 `skip_list` popups, 32 (44%) ran direct-invite/contract campaigns and 26 (36%) still listed later (24 within 24h), so a skip-confirm dialog stays a product call. #16033 emits `marketplace_job_published` from `JobEditorModal` and holds shell/dwell gates via `lib/campaigns/campaign-created-welcome-state.ts` while `?created=1` / `CampaignCreatedWelcome` is active.

Attribution redesign day 14 (#12265, 12-13, "9 of 45 = 20%, 1 of 45 opened a creator or video; make each row open attribution directly"):
wrong premise and client-side exposure bug. `FunnelView` (`components/analytics/attribution/funnel/funnel-view.tsx`) fired `attribution_funnel_viewed` whenever `figures` loaded, even when `funnelIsEmpty(figures)` was true (No activity screen before #13184, outdated-pixel prompt, or empty 0-row funnel beside Channels after #13184). Cross-checking all 45 `seen` companies against Postgres (`commerce_touches`, `instagram_comment_dm_deliveries`, `commerce_order_credits`, `commerce_conversion_credits`, `commerce_app_*`, `ad_launches` + `ad_launch_daily_stats`) at exact view timestamps proved 34 of 45 (76%) had zero creator funnel activity when they viewed; of the 11 with data, 5 (45.5%) used a new part vs 25% target. Only 2 companies had multi-creator conversion funnels (one opened creators 3x and videos 4x; the other viewed Dec 3 before #14742 added ad videos to `By video`). `By video` post rows already open `AttributionLinkModal` on click with a chevron, and `By creator` opens `CreatorDetailModal` via `CreatorOpenTarget` and expanded groups while keeping row click for funnel highlighting (#13488) and expansion. #16035 gates `attribution_funnel_viewed` on `setup === 'ready' && !funnelIsEmpty(figures)` and aligns both attribution watch docs.

Submission formats day 3 (#15217, 12-14, "11 of 1,650 web (0.7%), Postgres 24 of ~8,100, 0 text-post events; ship capability header on iOS/Android"):
two watch-measurement defects plus false mobile premise. (1) Both `bqsql check` queries in `ops/watches/2026-12-09-submission-formats-launch.md` read `content_submission_completed` without excluding `daily_task_submit_link_flow` (707 link submissions) and `resubmit` (163 revisions) — 870 of 1,650 (52.7%) never see the format picker; real new-upload web adoption was 11/780 (1.41%, 4 creators) in day 0–3 (15/1,026 = 1.46%, 8 creators through day 4, plus 4 `script_created` `source='submit_flow'` concepts) and guardrail 246/day vs 220/day baseline (including pre-launch `video_upload`). (2) Postgres `video_submissions` had 0 real non-test text posts (all 4 were test/demo rows: 3 `spacex-demo-*` seed rows on `Dev Testing Don` + 1 on `Brand Two Test`, `F5CB1BAcYMNUA1aJXmG2CNQFH9G2`); real non-test new-format total was 16 of 8,092 (11 `long_form`, 5 `carousel`, 0 `text`, 9 creators). Only 5 of 198 picker-viewed campaigns (64 of 8,093 = 0.8% of submissions) even included X/LinkedIn. (3) Native iOS (`SubmissionsServiceProtocol.swift`) and Android (`SubmissionsApi.kt`) both post to `/api/video-submissions/complete` (~87% of Postgres volume: ~7,055 vs 1,038 web `videos->0 ? 'width'`), and `x-sideshift-capabilities: submission-formats-v1` is a crash-safety gate (`lib/submissions/client-formats.ts` — old iOS decodes `SubmissionsListData.items` all-or-nothing), so mobile needs full native composers/decoders, not just the header. #16107 excludes link/resubmit sources with `NOT IN` in both watch checks (preserving `video_upload`), updates the Postgres/mobile checker notes, and adds `format: submissionFormatOf(submission)` to `submission-page.tsx` resubmit completion events.

Journey attribution day 7 (#13184, 12-14, "38 saw Attribution with data, 13 reached Channels or People, 1 opened a journey; add sample journey or 'View journey' on People rows"):
tracking inflation, not a slow or broken People list. `AttributionContainer` (`components/analytics/attribution/attribution-container.tsx`) emitted `attribution_viewed` with `state='ready'` whenever `stores.data.stores.length > 0` (even for empty, app/Amazon-only, or pending/disconnected stores) and emitted `attribution_area_selected` even when `site.setup === 'no_site'` (causing all 7 PostHog Vision replays to be `no_store` ineligible sessions; Vision/recordings API uses Keychain key `sideshift-watches-posthog-runner`, and `events_prod.session_id` is a top-level column). Cross-checking all 38 Day-7 `ready` users against Postgres `commerce_stores`/`commerce_orders`/`commerce_conversions` proved 26 of 38 (68.4%) — and 7 of 12 People openers (58.3%) — had 0 orders and 0 conversions in the 90-day lookback at view time. Of the 12 users with real 90-day data (below `min_users: 30`), 7 of 12 (58.3%) reached Channels or People (above the 40% target), and 1 of 5 non-empty People viewers (20.0%) opened a journey; `EXPLAIN ANALYZE` on `people-query.ts` ran in ~98 ms on an 81k-order account and `field_telemetry.webapp_request_logs` had 0 errors on `/api/analytics/attribution/*`. #16263 emits `state='no_events'` when a store has 0 non-app 90-day orders/conversions, adds `has_data` and `can_view_channels` (waiting on `useFinancialsAnswer()` to settle) to `attribution_viewed`, gates `attribution_area_selected` on `site.setup === 'ready'` with `has_data` (leaving `use-attribution-site.ts` untouched so brands with zero orders/conversions keep the Creators funnel), and updates `ops/watches/2026-12-02-journey-attribution-launch.md` to filter `seen` and `reached` to `has_data='true'` and `can_view_channels='true'`. Verified live on `app.sideshift.app` via `product_analytics.events`.

Signup chooser brand intent day 3 (#15628, 12-15, "19 brand-intent picks outside markets; check ?prompt= and ?source=academy; core returns fell 9.2 to 7.0/day"):
no defect in #15628. Both landing-page links sent their params cleanly during Dec 11–14 (`components/landing/campaign-job.tsx:139` `?prompt=`, `components/landing/academy/academy-page.tsx:65` `?source=academy`) and landed 24 `brand_intent=true` `role_picked` rows from `sideshift.app` (20 outside, 4 core). PostHog marketing project `267410` (`cta_clicked` uses `properties.path`/`properties.cta`; `landing_signup_clicked` uses `properties.section`/`properties.control`) proved volume was tiny: 21 `use_cases`/`Build My Campaign` clicks + 17 `/academy` `Start learning: sign up` clicks over 4 days vs 58,417 homepage CTA clicks (`Launch your campaign` 36,853 + `Start Free Trial` 21,564, which intentionally sent bare `/signup?interval=monthly`). Core-market `onboarding_checkout_returned` did not drop: the Day 3 window (Dec 11–13) was Fri–Sun and the 4-day follow-up (Dec 11–14) was 50% weekend vs 29% in the 21-day baseline; same-DOW core returns were 20 Fri–Sun (vs 15 Dec 4–6, 14 Nov 20–22) and 28 Fri–Mon (vs 29 Dec 4–7, 28 Nov 20–23), core `paywall_purchase_completed` Fri–Mon was 46 (vs 40), outside `returned/pw_checkout` held (6.6% weekday / 4.7% weekend vs 6.9% / 5.5% pre-21d), and Postgres `billing_subscriptions` (`stripe-live-%`) had no outage (95 Fri–Mon vs 107 prior wk; 0 server/Stripe errors in `onboarding_checkout_failed`). Separately, `SideShiftApp/landing-page#334` + `#346` merged 2026-12-15 06:29Z replacing `/` with `<OfferPage lane="brands">`, removing `LandingCampaignJob` (`?prompt=`) from `/` and routing homepage CTAs to `/try-free` -> `/signup?cohort=brand`, which skips the chooser (outside `signup_layout_viewed` jumped to 923 vs 263 `brand_picks` in the first 7h post-deploy). Note: in BigQuery `events_prod`, JSON keys starting with `$` require `STRING(properties['$referrer'])`, not `JSON_VALUE(properties, '$.$referrer')`.

Ads rows launch day 3 (#15781, 12-15, "0 launch_uploads_as_ads MCP calls, 14 missing test events, help customer connect Meta"):
tracking on production worked, and the named customer (`gcCEcwFigygIYFEUs1BwLi1qKq02`) had already verified Meta (`94a99517-5417-4309-8d86-198aceb462fa`) and launched ads via Claude MCP (`ads_launch`) using tag mode. The 16 `Dsc8SfHt` `ad_launch_audit` rows with 0 BigQuery events carried `request.surface = "api"` and multi-provider calls (`tiktok`/`linkedin`/`snapchat`/`google`) that only existed on open PR #16725's Vercel preview (previews set `isProductionSender = false` in `lib/posthog/first-party.ts`, bypassing `app.sideshift.app/_sx` and BigQuery). Real defect: remote MCP defaults to the consolidated surface (`isMcpConsolidatedEnabled()` in `lib/mcp/config.ts`), which exposes `ads_launch(flow="meta_uploads")` (logging `mcp_tool_call` with `tool = 'ads_launch'`, never `launch_uploads_as_ads`). #15781 updated `lib/mcp/tools/ads.ts` (`launch_uploads_as_ads`) but left `lib/sideshift-ai/consolidated-tools/namespaces/ads.ts` (`meta_uploads`) omitting `rows` from its description, hard-requiring top-level `destinations`, and refusing any call without `tag`/`campaign_id`. #16879 fixes `ads_launch` `meta_uploads` (using `Object.prototype.hasOwnProperty.call(spec, 'rows')` so `scope-reach.ts`'s freeform `Proxy` stays valid), adds end-to-end consolidated MCP dispatch tests, and updates `ops/watches/2026-12-11-ads-rows-launch.md`. Verified live on `app.sideshift.app/api/mcp` landing both `mcp_tool_call` (`ads_launch`) and `ads_rows_launch_checked` in `product_analytics.events_clean`.

Triple Whale sales source watch (#11099, 12-15, "2 connections, 1 stale because reporting is off and sync idles"):
no sync defect. The stale row was `lQDzvcQWJCZRZ12Ks0zpWTzv9xx1` (`Dev Testing Liam`, `companies.is_test = true`, connected 12h before #11099 merged with `reporting_enabled = false`, `attribution_settings.reporting_source = 'platforms'`, 0 Triple Whale sales rules); the sole non-test row (`PlMGSmHTJOYG9QzdbemHiKgPIJB3`, `SideShift`) synced cleanly (`last_synced_at` 1h prior, 0 errors). When `reporting_enabled` is false and no campaign or ad-launch contract names the tool (`source = 'attribution_tool'`), `syncAttributionCompany` (`lib/api/ads/attribution-tools-sync.usecase.ts:242-251`) intentionally writes `last_attempt_at` and returns `idle` without touching `last_synced_at`. #17072 updates both `2026-11-28-triple-whale-sales-source.md` and `2026-11-21-callix-sales-source.md` to `left join companies` excluding `is_test`/`%(test)%`, treat active error-free idle rows with fresh `last_attempt_at` as healthy (checking `campaigns`/`contracts` JSONB via `jsonb_path_exists`), wrap `bool_and`/stale comparisons in `coalesce(..., false)` so `NULL` timestamps never slip past `bool_and`, and add `or c.status <> 'active'` to Callix's `where` clause to match its Goal.

AppsFlyer day 7 (#15009, 12-16, "3 of 4 connected stores have 0 creator links; send the brand to create links or auto-create one per
active creator"): no defect and false premise. App-link stores (`linkKind: 'app_link'`: app, adjust, appsflyer, singular) get creator
links made automatically on each video approval (`prepareApprovalTrackingLink`, `lib/api/commerce/tracking.usecase.ts`, when it is the
brand's one link store; Adjust has 14 `source='approval'` links, proving the path), plus SideChat links. Replica: the 3 linkless brands had
0 video approvals since connecting; 2 had 0 active contracts, 1 had 1 active contract with 0 submissions. The 4th had 5 SideChat links and
13 `commerce_pixel_events` `event_type='click'` (no `event_name` column), sync clean (`provider_state->'appsflyer'->'lastSync'`).
Auto-creating per active creator would have made 1 link. Split linkless stores by `contracts.status='active'` and approvals before building.

## Store-connect launches (Shopify) stall before any store row

Proved 2026-12-16 on the onboarding "Connect your store" watch (#12844): 4 of 4 Shopify `store_connect_started`
left no `commerce_stores` row and no `commerce_shopify_connection_requests` row. Real brands cannot use one-click
Shopify OAuth: `hasShopifyAppReviewAccess` (`lib/api/commerce/auth.ts:23`) opens it only to
`SHOPIFY_APP_REVIEW_USER_ID` while the App Store listing is in review, so everyone else gets "use your own Shopify
app" (Client ID + secret). The store-owner link (`connectShopifyFromRequest`) takes the same own-app credentials,
so reordering the choices does not remove the step. A watch agent's "put the owner link first" is a guess: check
those two tables before you build it. Run `scripts/bq-q.mjs` from a worktree off origin/main; write SQL with
`$."$current_url"` paths in a heredoc file, since `$` breaks in inline shell quoting.

Creators-page move day 14 (#12886, 12-16, "bulk opened -> submitted 80% drop; add an event when the bulk campaigns read fails"):
not a failing read. `field_telemetry.webapp_request_logs` (columns `logged_at`, `level`; `status` is null) had 3 error vs 9,213 info
lines on `/api/contracts/history` since 12-05. `creators_roster_action_chosen` (action `move`, `surface='selection_bar'`) carries
`selected_count`: most "bulk" opens were 1 creator. The row menu offered Move only when `activeContracts > 0`, the selection bar for
any selection, so ticked invited/ended creators got a "nothing to move" window; 5 of 18 bulk opens came from one company with 0
campaigns (replica `companies` + `contracts`). #17232 shares `hasContractToMove` (creator-row-menu.tsx) with the bar and adds
`creator_move_sources_loaded`. On 12-16 from ~05:20Z every GitHub Actions run in the SideShiftApp org was `startup_failure`
(githubstatus clean, `gh` lacks admin:org): check `gh run list --limit 3` on main before waiting on CI.

Callix sales source (12-16, "only real connection in error, code timeout, never synced"): message "Callix took too long to respond."
is `toolFetch`'s 30 s per-request limit (`lib/ads/attribution-tools/shared.ts`), not the run deadline ("took too long to answer").
Cron started 04:20:22Z, error 04:21:07Z with ~225 s of budget left: the first 35-day pull asked Callix for 31 days in one
`GET /ads?groupBy=day`. #17230 asks 7 days per call and halves a range that times out. Connections in `error` are retried every
run (`listAttributionConnections` lists all rows), so no repair is needed after deploy. Brand keys are encrypted; agents cannot probe Callix.
If every PR shows only `startup_failure` runs (run path `BuildFailed`, also in other org repos), the GitHub Actions page reads
"Your account's billing is currently locked": only the org owner (`gh api "orgs/SideShiftApp/members?role=admin"`) can fix it.

Attribution all-sources day 14 (12-16, "make the connect prompt name App install and Ads, make the Ads row send source=ads"): the Ads
row already sends `source: 'ads'` (its `group` row gets `source` from `adsRow`, `attribution-funnels.usecase.ts`); null-source
`attribution_creator_opened` events are clicks on a creator's name (`NameCell` → `onOpenCreator(creator, null)`), by design. The real
defect: `useAttributionSite` returned `no_site` for any brand with no `commerce_stores` and no link activity, though ad results need no
store. Prompt viewers (BQ `attribution_connect_prompt_viewed`, 694 companies) joined to the replica: 5 real brands with no store and
creator purchase ads saw the prompt instead of their Ads results. #17727 adds `fromAds` to the Store order event name (same
`loadFunnelAds` read, 90 days, stripped from share links) and gates on it; prompt now "Connect your website or app". App-install ads
still need a connected app (spec). `db-q.mjs` refuses any SQL with `e'` in it (an id or `'..._type'` ending in e): use `chr(101)`/`like`.

Creatives on Ads Overview day 14 (#12924, 12-17, "20 has_ads companies never shown Creatives, 631-ad one suspicious"): before you
suspect the breakdown query, check the viewer's seat. `/ads` Overview mounts Ad Performance only when `canViewAnalytics`
(`ads-hub.tsx`) and `canViewFinancials` (`paidShareAllowed`, `analytics-dashboard.tsx`) hold; the 631-ad company's only viewer
was an Employee seat with `permissions.analytics: false` (Firestore `users/<companyId>/members/<uid>`) and never called
`/api/analytics/paid-breakdown`. Prove which read ran with BQ `field_telemetry.pg_analytics_queries` (`query_name =
'paid-breakdown-pg'`, `route`, `params_raw`, `company_id`): `/api/ads/paid-breakdown` is the hub's own read, `/api/analytics/...`
the dashboard's. A window with no delivery shows the empty card, not Ad Performance. #18253 adds `ad_performance` to
`ads_page_viewed`, reports the empty Overview as `creatives: 0`, and the watch excludes both. BQ JSONPath for `$`-keys:
`'$."$current_url"'`; `TIMESTAMP('…')` around literals in BETWEEN.

Creator API keys day 14 (12-17, "1 of 200 managers saw the page, show it on the roster"): the only link to `/account/api-mcp` was
the Manage Account tile (`git grep account/api-mcp origin/main`). #18291 adds "API & MCP" to the roster header's More actions menu
(manager Home and Creators), only for `talentManagerOnly` in their own login (`useIsOwnLogin`; the key route grants the manage scope only to
`talentManagerOnly`, `creator-api-keys.facts.ts`), with `creator_api_keys_entry_opened` (source roster) and `?from=roster` so Close goes back.
The test creator login is not a manager (`/talent/roster` says "not available"): check roster UI on `/dev-talent-home-preview`. Adding
`useIsOwnLogin` to the roster pulls `@/firebase/config` into tests that render it: mock `@/hooks/use-linked-accounts` there.

Creators one-roster day 14 (12-18, "open the Creators page in the last-used campaign scope, or make the picker prominent"): the
first is already live. The Creators page saves the Campaigns pick per company on the device (`usePersistedFilters('creators')` in
`hooks/creators/use-creators-data.ts`) and a bare `/creators` restores it. #16726 (12-15) moved the picker from over the table into
the Filters drawer on purpose, so "prominent" reverses a 3-day-old layout choice: Liam's call. The readout's side note was the real
find: `resend-invite` had 90 picks, 12 completions. Reproduced on prod (Dev Testing Liam, campaign `h7OyelLAALLeu7vZYGAB`, row
menu → Resend invite): "The contract document changed. Refresh it before sending the invitation." Since #13625 the app sends
`pdfParams` with no `fileUrl`, and the stored-document check in `send-campaign-invite.usecase.ts` refused any contract that had a
PDF. #18479 resends the stored PDF. `field_telemetry.webapp_request_logs` has `status` NULL for this route, so a refused send
does not show there: reproduce in the browser instead.

Signup chooser brand intent day 7 (#15628, 12-18, "mark brand intent from brand landing-page referrers"): not doable. In `events_prod`, `role_picked` `$referrer` from the marketing site arrives as the bare origin `https://sideshift.app/` (63,532 picks outside the markets Dec 11-18, 12% brand), so a referrer rule would put brands first for all homepage traffic and break the 18% guardrail. Since landing-page #334/#346 (12-15) the brand CTAs send `/signup?cohort=brand`, which skips the chooser (`lib/signup-declared-intent.ts` ~line 91). Outside-market `fl_s1_site` rose from ~200 to ~600 a day, and `onboarding_checkout_returned` outside the markets was 23 over Dec 15-17 (7.7/day, above 6.5). The day-7 miss comes from Dec 11-14 (13 returns over 4 days, a weekend included). When `scripts/bq-q.mjs` fails on a missing `@google-cloud/bigquery` in a bare worktree, use the `bq query --use_legacy_sql=false` CLI.

MCP Meta tag launch watch (#13041, 12-18, "12 real launches, 6 failed (50%), every failure is platform-side"): wrong premise — 3 of 6 real failures were two Meta preflight bugs in SideShift. (1) `fetchMetaAdAccountState` (`lib/meta/ad-account-status.ts`) treated any absent `funding_source` with a numeric `account_status` as "no payment method", falsely blocking active spending ad accounts (`ad_account_ad_daily_stats` proved spend on both failure days) connected by Advertiser-only Meta tokens (Meta omits `funding_source` without `MANAGE`). (2) `INHERIT_ONLY_GOALS` (`lib/meta/objectives.ts`) rejected existing `OUTCOME_APP_PROMOTION` ad sets optimizing for app events (`OFFSITE_CONVERSIONS`, `VALUE`, `APP_INSTALLS_AND_OFFSITE_CONVERSIONS`). #18937 checks `user_tasks` for `'MANAGE'` before flagging no payment method, allows joining app-event ad sets while recording their conversion event via `metaLinkedGoal` (`quick-launch.ts`, `batch-launch.ts`) and keeping new `create_ad_structure` ad sets on `APP_INSTALLS`, and excludes `companies.is_test` in `ops/watches/2026-12-02-mcp-tag-launch.md`. Note: `withKeyLaunchLimits` logs API-key single-ad launches only; OAuth single-ad MCP launches are not in `ad_launch_audit`.
