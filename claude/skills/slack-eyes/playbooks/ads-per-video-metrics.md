# Ads: per-video metrics and conversion columns (Ads tab, Home Ad performance)

Use when: a brand or agency says the Ads or Creatives table is missing a column (hook rate, hold rate),
or that a conversion ("Start trial", "Conversion events", "Cost per result") shows 0 or a dash while
Meta Ads Manager shows the events. The count is often only in a screenshot of the Ad performance card
or the per-ad table.

Facts below were checked on `origin/main` and the read replica on 2026-12-08. Code moves: if a file or
line here no longer matches, fix this file (step 7 of the skill).

## How it works

- **Which account.** Ads connected by a brand live on the company that holds the `ad_connections` row
  (`select company_id, provider, status, meta_ad_account_id from ad_connections where company_id in (...)`).
  An agency's client sub-account is a separate company: check `companies.parent_company_id` and
  `memberships` of the sub-account for the reporter's seat before you pick the channel's account.
- **Where the numbers come from.** Ads that SideShift imported from Meta Ads Manager (`ad_launches.id`
  starts with `external_meta_`, `metadata.provenance.source = external_partnership_import`) store daily
  rows in `ad_launch_daily_stats` (`actions` jsonb = Meta's `[{action_type, value}]` list). The
  per-account table `ad_account_ad_daily_stats` was EMPTY for such a company: use `ad_launch_daily_stats`.
- **What counts as "Start trial".** `lib/ads/meta-commission-events.ts` maps `start_trial` to
  `start_trial`, `offsite_conversion.fb_pixel_start_trial`, then `start_trial_total` (same for `subscribe_total`).
  Meta reports StartTrial, Subscribe, Schedule, SubmitApplication, Contact etc. ONLY in the insights
  `conversions` field (`start_trial_total`, `start_trial_website`), never in `actions`. Since #15372
  (2026-12-10) the daily sync asks for `conversions` and `metaActionsWithConversions`
  (`lib/meta/daily-insight-fields.ts`) adds those entries to the stored `actions`. Commission payouts
  (`lib/ads/providers/meta/report.ts`) still read only `actions`: a Start trial commission still pays 0.
- Hook and hold rate columns: `attentionColumns()` in
  `components/analytics/dashboard/widgets/paid/paid-metric-columns.tsx`. `PaidCreativesTable` is shared
  with the Home paid-creatives widget through a `hiddenColumns` list: a new column leaks onto Home unless
  added there (a past review caught it). A PR for it needs a `## Prod change` section.

## Symptom, cause, proof

| Symptom | Cause | Proof |
| --- | --- | --- |
| "Start trial" 0 while Meta shows trials (jigsaw, 2026-12-08) | Before #15372: the sync never asked Meta for `conversions`, where the standard StartTrial lives. Do NOT ask the brand for a custom event first: an Events Manager "Start trial" row is the standard event | after #15372 the action-type query shows `start_trial_total` rows (7 for Dec 7-9 on the first sync). Still 0 after a sync = really no trials, or a custom conversion (`offsite_conversion.custom.<id>`) |

## Checks

1. Which action types did Meta give us for the company, and how many?
   `select a->>'action_type' t, sum((a->>'value')::numeric) v, count(*) n from ad_launch_daily_stats s, jsonb_array_elements(case when jsonb_typeof(s.actions)='array' then s.actions else '[]'::jsonb end) a where s.company_id='<id>' group by 1 order by 2 desc limit 40`
   A `start_trial` or `offsite_conversion.fb_pixel_start_trial` row with a value means the column should
   count it: then look at the selected event and the date range in the UI instead.
2. Do rows exist and how far do they reach?
   `select count(*), min(stat_date), max(stat_date), sum(spend_cents)/100, count(actions) from ad_launch_daily_stats where company_id='<id>'`
3. Custom events show as `offsite_conversion.fb_pixel_custom` (generic, no name) and
   `offsite_conversion.custom.<customConversionId>` (one per custom conversion). Only the latter can be
   picked by id. The id's name is in the brand's Meta Events Manager, not in our data: ask the brand.
4. Imported ads carry no stored optimization event (`metadata.promotedObject` null), so the table's
   event label is the picker's choice, not the ad's own setting.

## Reply

- Say what Meta sends and what the column counts, in one line, then ask for the event's name or id in
  Meta Events Manager. Do not promise a custom-event picker until the code shows it exists for imported ads.
- Tag the reporter once; later replies untagged.

## Status filter vs row badge (2026-12-15, PR #17075)

- The Ads tab "Ad status" filter (`components/analytics/AnalyticsFilterBar.tsx`) buckets each launch with
  `launchStatusBucket` (`lib/ads/report/status-bucket.ts`): `paused_adset` / `paused_campaign` (Meta
  `latest_effective_status` ADSET_PAUSED / CAMPAIGN_PAUSED) go to Paused even when `lifecycle_status` is `active`.
- Before #17075 the row badge read `lifecycle_status`, so those rows said Active under Paused. Now the breakdown sends
  `statusBucket` per launch and `badgeLifecycleStatus` (ad-delivery-rows.ts) drives the badge, sort, creative list and
  CSV Status column. Spend in the table is for the picked date range, so a paused ad still shows earlier spend.
- Count by state: `select lifecycle_status, latest_effective_status, count(*) from ad_launches where company_id='<id>' group by 1,2`.
