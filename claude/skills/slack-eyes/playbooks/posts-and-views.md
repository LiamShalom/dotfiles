# Posts and views

Use when: a creator or brand says posts are missing, not counted, "not updating", double counted, or paid
while deleted; a post count or view total does not match another screen (day panel, country map, profile,
leaderboard, API, shared link); a ghost handle still shows on the leaderboard; or the Posts tab filter
misbehaves. The message often names no post: read the screenshot and the thread before you decide.

Facts below were checked on `origin/main` and the read replica on 2026-11-17. Code moves: if a file or
name here no longer matches, fix this file (step 7 of the skill).

## The rule for this topic: find one post, then find where the customer looked

In 11 runs on 11-16 and 11-17, the post was often in the data (alloy, ecom degree, mise twice). The cause was
how it is counted or where the customer looked: a chart-day tab, a hashtag filter, a country map, a share-link
filter. Three runs posted wrong or extra replies first: ecom degree posted four corrections about scrape
freshness before it found the tab; laka asked "what is the issue?", then said "7 is right", then corrected twice.
Get one post (link, handle and day, or the screenshot row), run checks 1 and 2, and only then reply.
Say nothing about scrape freshness until check 4 shows it. Never promise a next step that needs Liam's
decision (openart: the reply promised an API path and had to be edited).

## How it works

- `posts` is one row per (`company_id`, `platform_post_id`). The handle is `posts.creator`. It has no
  contract column. `contract_posts` links a post to a contract (`removed_at`, `removed_reason`). Views per
  contract are in `contract_post_metrics`; handles of a contract in `contract_social_profiles`
  (`retired_at`); chart deltas in `post_daily_stats` (`delta_views`, `effective_date`).
- The creator on a contract is `contracts.contractor_id`. `contracts.creator_id` is set on 921 of 754,529
  contracts from the last 60 days: never use it. A ghost-handle contract has `is_ghost_handle` and, nearly
  always, `contractor_id = 'ghost-' || id`.
- **Every active contract with a handle collects that handle's posts**, even a second contract of the same
  creator at the same company (`blockPostWrite`, `services/scrape-contracts/src/pipeline/process-contract.ts`).
  So a creator on an old and a new campaign is counted on both. This is by design. Ending the old contract
  with "Keep posts for payouts" sets `pause_new_posts`, which stops it.
- **Filters** (`applyPostFilters`, same file): reposts are dropped; required hashtags, keywords and the
  campaign date window apply. A link submission skips all three. **Warmups**: the first N posts per platform
  after a creator joins are skipped (`campaigns.payment_structure->>'warmupPosts'`, or the contract's own;
  `packages/campaign-eligibility/src/warmup.ts`). The scraper logs "Skipped N warmup posts".
- **Deleted**: the scraper marks a post deleted after 2 not-found checks that are at least 24 hours apart
  (`DELETION_CONFIRM_THRESHOLD` in `packages/campaign-eligibility/src/posts.ts`; `nextNotFoundCount` in `services/scrape-contracts/src/pipeline/process-contract.ts`). Payouts
  skip a deleted post only if the campaign has "Drop deleted posts from payouts" on
  (`campaigns.setting_auto_exclude_deleted_posts`, default off; `lib/payouts/pure-cycle-generator.ts`).
- **Cadence** (`lib/scrape-schedule.json`): full runs at 05:00, 13:00, 21:00 UTC; discovery of new posts at
  01:00, 10:00, 17:00 UTC. A post that went up after a company's last sync shows at the next run.
  Runbook: `docs/runbooks/scrape-cadence.md`.
- More traps: `.claude/skills/investigate-slack-issue/references/evidence.md` ("Known traps and fingerprints").

## Symptom → cause → proof

| What they say | Cause (proved in a past run) | Proof |
| --- | --- | --- |
| Instagram trial reels tracked although "Track Instagram trial reels" is off (ugc study program: trial reels still tracked, 11-19) | Before #11128 the setting only skipped the extra `instagram-trial-reels` scan; the regular reels-tab listing (`instagram-profile`) returns trial reels with no marker. Since #11128 (merged 11-19) the scraper checks each new IG reel against the profile grid (`instagram-user-posts-v4`) and does not save one the grid leaves out; already tracked ones stay | `campaigns.setting_track_trial_reels`; Firestore `contractsv2/<id>.excludedPosts` = the posts the brand excluded; those ids are absent from the creator's grid (POST `instagram-user-posts-v4` `{handle}`, ids `<id>_<owner>` or `POLARIS_<id>`). Crawlzo's trial scan returned `profile_grid_pages: 0` on 11-19, so it proves nothing |
| A post is missing from a campaign (laka: marlen ig post count) | The post is on the platform but the contract has no link row: the caption lacked the campaign hashtag (it carried another brand's), or a warmup, repost or date window | Check 2: `not_on_contract` > 0 for that post. Fix: row menu "Add posts" on the campaign page (`add-creator-posts-dialog.tsx`); a link skips the filters. Check the live profile before you say a count is right |
| "TikTok posts not showing", no post named (alloy market) | The creator posted after the company's last sync; the brand's in-app Sidekick also gave a wrong platform split | Check 4 (newest `last_synced_at`); `sideshift_ai_tool_invocations` (`tool_name`, `result_summary`) for what Sidekick's tools returned. A contract with `live_handles = 0` has nothing to scan |
| Posts "not updating today" (rachel) | A scrape run started late; the company's posts had older `last_synced_at` than other companies | Check 4. `gcloud run jobs executions list` and a `gcloud logging read` both timed out in 2 runs: do not use them |
| Double counted (hive scales: crystal) | One creator, two live contracts at the company (an old campaign kept) | Check 3: `also_on_another_contract` > 0. Reply: not a bug; remove her from the old campaign with "Keep posts for payouts"; do not pay the duplicate row |
| Ghost handle still on leaderboard (ecom degree) | The leaderboard counts link rows with `removed_at IS NULL` and does not filter by contract status (`lib/analytics/pg/top-creators-query.ts`, line 310). A ghost cancelled through the generic cancel route kept its links | Check 5: cancelled ghost with `live_links` > 0. The ghost delete route `app/api/programs/ghost-handles/delete/route.ts` wipes the posts. Fix for cancel: PR #10622, open on 2026-11-17; check its state |
| A post is not in the chart day panel (ecom degree: mike post missing) | Gained views listed only posts that were not uploaded that day; the post was on the Published tab. PR #10645 (merged 2026-11-17) now lists same-day posts under Gained views | Day mode: `hooks/analytics/useDayPosts.ts` (`activity` = earned views, `published` = uploaded that day), `lib/analytics/pg/day-posts-query.ts` (takes `reportTimezone`). Compare `posts.uploaded_at` with the clicked day |
| Country views differ from profile views (mise) | The map splits all views of posts uploaded in the range by the handle's audience profile; the profile Views card is views gained in the range, old posts included | Check 6. Code: `lib/analytics/pg/audience-by-country-query.ts` (header), `analytics-metrics-query.ts` |
| Paid post shows "not counted", no reason (mise: posts show not counted) | A late post paid alone wrote `cycle-fill` placeholders mid-history. Fixed by PR #10547, merged 2026-11-16 | Check 7. Reason codes: `lib/creator/creator-cycle-posts.ts` (`not_counted_unknown` = no reason on record) |
| Creator's "A post on X was not counted: …" chat message does not say which video (cheaterbuster: rejected video notice no link, 12-05) | The chat notice (`lib/api/post-reasons/notice.usecase.ts`, `deliverOne`) sent only the line and the brand's note. PR #14458 (merged 12-05) adds each post's `postPage` (up to 5, then "and N more") | Firestore `postNotCountedDeliveries` where `companyId` = the brand: `postIds` + `contractId` name the post; `contractsv2/<contract>/posts/<id>.postPage` is its public link (set on IG, YT, TikTok, FB). Notices sent before the deploy have no link: look them up this way |
| Deleted videos still paid (la viral studio) | The campaign setting is off, or the post is not yet flagged (needs 2 checks, 24 hours apart) | Check 8. Reply with the setting's place: campaign settings step, "Drop deleted posts from payouts" |
| API misses agency views (openart) | An API key sees its own company. `?scope=agency` works only for a parent agency key, else 403 (`lib/api/agency-scope.ts`). The missing views were in another agency's account | Compare `post_daily_stats` by `company_id` / `agency_id` |
| "Stopped tracking her Instagram", handle still connected (olive: instagram stopped tracking) | The handle has scrape error `PROFILE_AGE_RESTRICTED` (contractsv2 `socialProfiles[].scrapeErrorCode`), so its reels come only from owner captures in `creator_video_insight_snapshots` (`addOauthReels`). The `instagram-insights` job crashed (signal 11) 11-13 to 11-16; #10512 fixed it, full capture again 11-17 ~19:00Z. New reels land at the next scrape after the capture | Captures per day for the creator's `oauth_account_id` (gap = the cause) and globally (`count(distinct oauth_account_id)` by `capture_date`, platform). Match snapshots to posts by `post_page ilike '%/'||shortcode||'/%'`: `posts.platform_post_id` is not `provider_video_id` or `shortcode` |
| "Views are still not there" plus a screenshot of the creator's own Instagram grid (melaxin: instagram views missing) | She meant her reels get low views on Instagram itself (149-260 each in the screenshot). It was not a tracking problem; Matt clarified this in the thread. Her reels were also not stored because their captions had no campaign hashtag | Read the numbers in the screenshot first. If it shows the platform's own app, ask "low views on instagram, or missing on sideshift?" before you run checks. Account and warmup advice belongs to the campaign team, so do not promise it for them |
| X posts stay at 0, handles connected (mosaic: x posts not in analytics, 11-21; sideshift-support: x campaign not tracking, 12-12) | Crawlzo `twitter-profile-v4` returns 200 OK with `main: []` while `profile_demographics.statuses_count > 0` and `protected` is false (repeated Crawlzo regressions: 11-13..11-27, 12-10..12-11, and 12-11 22:00Z..12-12 at 44-56% empty), while `twitter-details` and X API v2 still return the tweets. Turning on `include_replies` does not help | Check hourly empty rate in BigQuery `sideshift-d84ee.lake_raw.scrape_capture_files` (`endpoint='twitter-profile-v4'`, `statuses_count > 0`, `protected IS NOT TRUE`, `ARRAY_LENGTH(main) = 0`). Verify live tweets via X API v2 `GET /2/users/<oauth_provider_subject_id>/tweets` (app bearer from `X_ADS_CONSUMER_KEY`/`X_ADS_CONSUMER_SECRET`) + Crawlzo `twitter-details`. Escalate regressions in #crawlzo-sideshift (C0AMAS3TD6Z) tagging <@U09QLHGEZBL> with `request_id`s. Backfill eligible posts immediately via `POST /api/programs/creators/add-posts` with Liam's staff token (uses `twitter-details`) |
| Opening an uploaded video (paid-ads payout → Uploads → post) shows an XML `AccessDenied` page (sideshift: payout upload open post, 11-21) | An upload post (`platform: 'upload'`, id `vs_<submission>_v<n>`) keeps the private storage URL in `url`, and the post modal's poster linked it. Fixed by PR #11589: uploads play the signed `uploadedVideoUrl` from `/api/contracts/metrics` and never link `url` | The Loom frame shows `storage.googleapis.com/.../video-submissions/...`. On a preview, `/api/contracts/metrics` posts with `vs_` ids carry a signed `uploadedVideoUrl` (206 video/mp4) and their `url` returns 403. Test-brand paid-ads contracts with uploads: `0RZjU5vneaU8wAfO0fVK`, `zYzmFoAujBZ5FKzdRhp7` (their uploads are in closed cycles, so open the modal through the modal store, not a payout row) |
| Creators "report issues with tracking"; creator app shows "Cycle 1 · Ends today", Behind, N posts left, $0, while posts are tracked (baton: creator tracking issues, 11-23) | The campaign has "Require manual approval for payout" on (`campaigns.setting_require_manual_approval_for_payout`, Firestore `settings.requireManualApprovalForPayout`) and no post is `approved`. `filterPostsByApprovalGate` (`lib/payouts/pure-cycle-generator.ts`) drops every post, so a first-post campaign stays `waitingForPost` and the card falls back to period start = end = now, 0 delivered (`lib/creator/creator-campaign-money.ts` default `cycleResult`) | `count(*) filter (where p.approval_status='approved')` per campaign on `contract_posts` join `posts`. Brand fix: Campaigns → Submissions → "Payout approval" → "Approve for payout" (bulk via the select-all box), or turn the setting off. Reproduce the creator card with `getCreatorCampaignDetail` run locally (`PG_ALLOW_PRODUCTION=1 node --conditions=react-server --env-file=.env.local --import tsx`, stub `ports.updateCreatorLastActive`): `cycle.status: "waiting"` |
| Instagram photo or carousel shows 0 views, Instagram shows thousands (elevenlabs: cpp photo post 0 views, 11-24) | Photos have no public view count (`posts.content_type='photo'`; Crawlzo `instagram-post-v4` has `video_view_count: null`; `packages/crawlzo/src/metrics.ts`). Their views come only from owner insights, which the `instagram-insights` job reads only for an OAuth account bound to a live contract profile (`services/instagram-insights/src/campaign-eligibility.ts` `profileBindsAccount`), and the scraper copies them only onto a profile with OAuth proof (`ownerRefreshScopeWhere`, `boundOauthAccounts`). The creator had connected Instagram from the account page, but nothing was on the contract (0 `contract_social_profiles` rows; only the join `handle_requests` row) | `creator_social_oauth_accounts` by username (status available, grant connected with `instagram_business_manage_insights`); 0 `creator_video_insight_snapshots` for that `oauth_account_id`. Repair: `submitCreatorHandleRequest` (`lib/api/internal-creator/my-gigs/handles.usecase.ts`) with `{action:'add', programId, contractId, platform, handle, oauthAccountId}` as the creator; on a campaign with `brandReviewsProvenAccounts` it lands `pending` (and notifies the brand), then `approveHandleRequestCore` with the request. The first light run (hourly at :05) after that loads the account. Run scripts with plain `node --conditions=react-server --env-file=.env.local --import tsx` in a current worktree; `heavy` queued 17-24 deep and the Studio was unreachable |
| Creator "can't pin" old viral videos and the brand's campaign card shows only newer posts (olive: creator viral posts missing, 11-25) | The brand moved her contract (`/api/programs/move-creator`, forced) into a campaign whose `startsAt` is later than her posts. A forced move accepts that posts outside the target window are removed (`lib/campaigns/move-creator-validation.ts` `removablePostCount`), and the scraper's `cleanupPostsOutsideDateWindow` (`services/scrape-contracts/src/pipeline/process-contract.ts`) stamps them `removed_reason='repo_delete'`, `removed_by='scraper'` hours later. Pins and campaign results read only `contract_posts.removed_at IS NULL` (`lib/analytics/pg/creator-my-gigs-query.ts`). A data restore does not hold: the next deep scrape removes them again | contractsv2 doc: `migratedFrom` (`programId`, `initiatedBy`), `payoutStartsAt`; `programs/<new>.startsAt`; `contract_posts` grouped by `removed_at` minute for the contract. Her own featured videos (`users/<uid>/topPosts`) can still be pinned: the pin API takes portfolio posts. Public read of what her profile shows: `curl https://app.sideshift.app/api/public/portfolio/<uid>` (`campaignResults`, `experiences`, `topPosts`) |
| Paid views far below the TikTok dashboard, organic too high, often on new boosts (mise: paid views stale, 11-24 and 11-26) | The ads-sync job (Cloud Run, every 30 min) fell behind. It read every enabled TikTok ad on each visit (most stopped spending) and read a brand's ads one at a time, so a big brand's new ads were read once at import and then about once a day. Fixed by #12276 (merged 11-26): ads idle for more than 3 days are read every 12 hours, and a brand's ads are read in parallel | `ad_launches.latest_spend_snapshot_at` for the creator's ads (stale = cause), `ad_launch_daily_stats` per post. `gcloud logging read 'resource.labels.job_name="ads-sync" AND jsonPayload.msg="ads-sync complete"'`: `deadlineSkipped` and errors "<company>: deferred N TikTok campaign(s)". One-off repair: call `syncAdCampaignSpend` per stale ad from a script, then `scripts/ads/reconcile-paid-views.ts --company <id>` (dry run first). Double-pay check: `payout_line_items` with `component<>'fixed'` on the boosted `platform_post_id`s |
| Facebook posts "not tracking", page listed on the campaign Accounts tab (dr melaxin: facebook posts not tracking, 11-29) | The Page has `scrape_error_code PROFILE_RESTRICTED`, so its reels come only from the owner's Facebook login. That grant was `disconnected` (only the creator's Disconnect, `DELETE /api/internal/creator/social-oauth`, or account deletion writes that). The Accounts tab lists `contract_social_profiles`, not the login, so "it was never disconnected" is what the creator sees there. After a reconnect, the 15-minute owner refresh did NOT add the new Facebook reels (its logs show only Instagram); full runs (05/13/21 UTC) do | `creator_social_oauth_grants` status and `status_changed_at`, `creator_social_oauth_states` for the connect times, snapshots per `oauth_account_id`. Repair without waiting: `gcloud run jobs execute scrape-contracts-ts --project=sideshift-d84ee --region=us-central1 --tasks=1 --update-env-vars=CONTRACT_ID=<id>,PLATFORM=facebook,HANDLE=<page id>,SHARD_TOTAL=1,SHARD_INDEX=0 --wait` (22 s; log "N Facebook reel(s) from OAuth insights") |
| Facebook reels "not tracking", creator posts from a personal profile (pagepilot: creator fb views not tracked, 12-02) | Crawlzo `facebook-profile` on the profile id skipped from 11-11 to 12-02, and a logged-out Reels tab showed the same gap, while `facebook-details` returned each missing reel live. A personal profile (professional mode "Digital creator" included) cannot be connected: the creator's facebook grant in `creator_social_oauth_grants` had 0 `creator_social_oauth_accounts`, because Meta shares only Pages | Page the listing with `{profile_id}` + `cursor`, compare with `facebook-details` on reel links from the profile's posts feed. Fixed by #13153 (merged 12-02): every `facebook-profile` listing sends `include_videos: true` (Crawlzo added it after the escalation), so videos off the Reels tab are listed. If a profile still skips reels, compare listings with and without it. Repair one account now: `gcloud run jobs execute scrape-contracts-ts ... CONTRACT_ID,PLATFORM=facebook,HANDLE=<id>` (row above). Reply advice: post from a Facebook Page and connect it (always recommend connecting; never "make it public"). Escalate any listing gap in #crawlzo-sideshift (C0AMAS3TD6Z) tagging Zayaan (<@U09QLHGEZBL>) |
| Instagram reels "not tracked" for weeks; a link submission failed "No post data found - video may be private or deleted" while the reel is live (orchard: instagram reels not tracked, 12-02) | The reel is age-restricted: Crawlzo `instagram-post-v4`, `instagram-details` and `instagram-counts` (`{url: <shortcode>}`) all answer `POST_AGE_RESTRICTED`, and the paged `instagram-profile` listing leaves it out. Crawlzo said 12-01 that details/counts read these; on 12-02 evening even their own example DfJPSRThQ3i was walled again (escalated in #crawlzo-sideshift). #13193 (`addUnlistedPostsFromPages`) re-reads only posts already in `posts`; a never-ingested link submission goes through `handleLinkSubmissions`, which after 30 days retries only once a week (`single-video-backoff.ts`). The campaign's other reels lacked its hashtags. Separate cause, fixed by #13313 (12-03): `instagram.com/share/<code>` links failed (`REQUEST_FAILED`); the scraper now follows their 302 to `/reel/<code>/` | Sweep: `contracts.link_submissions` jsonb (`scrapeSuccess='false'`, no `posts.link_submission_id` match), then probe each URL. Rerun now: `gcloud run jobs execute scrape-contracts-ts --tasks=1 '--update-env-vars=^@^CONTRACT_ID=<a,b>@SINGLE_VIDEO_BACKOFF_DISABLED=1@SHARD_TOTAL=1@SHARD_INDEX=0' --wait` (logs "behind a login wall" for walled ones; harmless) |
| Instagram app (logged in) shows far more views/likes than SideShift; SideShift equals Meta insights (rips/punt: ig reel 81.2K vs 3.7K, 12-03) | SideShift stores Meta's media-insights `views`, which Meta documents as **organic only**: views and likes from ads or boosts, and from Facebook, are left out (Meta's `total_views` counts them, and only on Facebook Login, not our Instagram Login connections). The logged-in app shows the all-surfaces count (Crawlzo `instagram-counts` `play_count` = the app's number; the logged-out `ig_play_count` = insights `views`). For daniellashaba it was 13-20x higher on many reels, Rips and non-Rips alike. Not Facebook cross-posting (`has_shared_to_fb: 0`), not a paid partnership or collab (`is_paid_partnership: false`, `coauthor_producers: []`), and none of ~80 Rips ads in the Ad Library carried her caption. The gap came as one jump and then stopped growing. Which non-organic source it was stayed unproven | Control first: `instagram-counts` on 5-8 other creators' reels from `creator_video_insight_snapshots` (normally within ~1% of `views`). Then check `has_shared_to_fb`, `is_paid_partnership`, `coauthor_producers` in `instagram-user-posts-v4`, and search the Ad Library. Reply with the real reason ("we report Meta's organic views; Instagram's in-app count also counts paid/boosted and other non-organic views, and on this creator's account that is X times organic across her reels"). Do not reply "a separate play count". Only the creator's own Insights screen (organic vs ads split) proves the source |
| Snap views far below the creator's in-app Snapchat insights, "stopped tracking snap" (natural write: snap views mismatch, 12-03) | Snap hides the creator's Spotlights from logged-out web (Crawlzo `snapchat-profile` gives `posts: []`, `snapchat-details` NOT_FOUND), so counts came from Snap's Public Profile API under SideShift's own login, which lags (49,405 vs 143,943). A creator who connected Snapchat (`contract_social_profiles.oauth_product='snapchat'`) has fresher counts under their own login in `creator_video_insight_snapshots.provider_metrics->'lifetime'` (`SPOTLIGHT_VIEWS`); #13425 made the scraper raise views to them. Check that first: is the Snapchat profile OAuth-connected, and do owner `SPOTLIGHT_VIEWS` exceed `posts.views`? `VIEWS` counts more than Spotlight views; do not pay on it | Scrape log: `gcloud logging read 'resource.labels.job_name="scrape-contracts-ts" AND "<contract id>"'` (dashboard log tool finds nothing); look for "Raised views on N Snapchat post(s)". Prove on prod without writes: `gcloud run jobs execute scrape-contracts-ts --region=us-central1 --tasks=1 --update-env-vars=DRY_RUN=1,CONTRACT_ID=<id> --async`. Posts the public listing over-counted (stored above owner) stay high: lowering paid views is Liam's call |
| Post Tags filter on a share link lists only a few products (melaxin: post tags filter missing options, 11-27) | The share doc has no `showProductCheckTags: true` (fail-closed, `lib/share-auth.ts`), so the link offers only manual `posts.analytics_tags`; the AI product tags ("<Product> · Used/Shown/Mentioned", `post_product_checks`) are hidden. Melaxin has about 15 links; only `5NbZvz7E5ybfsXgzHHL1` had it on | Find the link: `logs_search_webapp` route `/api/share-analytics/context`, text = a companyId, a few minutes before the message; its `companies` list matches one `shares` doc (`companyIDs`). Read it with the sideshift-firestore MCP (the dashboard tool refuses `shares`). Fix: set `showProductCheckTags: true` on that doc (dashboard Share Links → AI product tags, or a one-field firebase-admin update), then `curl /api/share-analytics/context?shareID=<id>` and read `postTagOptions` |
| Analytics shows 0 for one creator tag, another tag works; "Post activity couldn't load" (habiba: creator tag shows 0 views, 11-30) | The page turns a tag into creator ids and puts them in every GET URL (`creatorIds=`). A tag of 1,193 creators is about 37 KB; Vercel answers 414 above about 14 KB, before the app runs, so no app log line exists. PR #12782 keeps only tagged creators on the roster (creator options). A tag with more than about 400 creators who are all on the roster still breaks until tags resolve on the server | Members per tag: `creator_tag_memberships` by `tag_id`, joined to `contracts` on `contractor_id` + `company_id`. Repro without auth: `curl -o /dev/null -w '%{http_code}' 'https://app.sideshift.app/api/analytics/metrics-comprehensive?companyId=x&creatorIds=<1,193 random 28-char ids>'` = 414, 199 ids = 401. In the browser the requests show 414 in the network list |
| Agency says a top post "is not detected" and analytics views dropped; post is live (ugc world: hidden melaxin posts, 12-07) | The post was stored and linked, but `posts.hidden_from_analytics=true`. A staff account had hidden 364 posts of the client sub-account in bulk (`hidden_from_analytics_by` = one user id, `hidden_from_analytics_reason` null = a manual hide; `creator_removed` = a removal, a workflow hide writes the company id as `by`). The handle's contract was on the agency's client sub-account, not the channel's agency account | Decode the IG shortcode to its numeric id (base64 alphabet `A-Za-z0-9-_`) = `posts.platform_post_id`; find the company via `contract_social_profiles` join `contracts` by handle. Then `group by hidden_from_analytics_by, date_trunc('hour', hidden_from_analytics_at)`. Vercel logs older than ~1 day return ExceedsBillingLimitError. Ask whoever hid them before you unhide |
| Brand says videos it "did not approve" appear in its top posts, often several from one creator (canva cora: unrelated creator videos, 12-11) | Tracking stores every post on a creator's connected handle uploaded on or after the campaign `starts_at`, with no approval step (`posts.created_by` null, `last_writer_kind` cloud-run-job). A creator who joins late gets her older posts from inside that window imported at once | `contract_posts` join `contracts` on the post ids gives the contract; `contractsv2/<id>.socialProfiles` shows the OAuth-linked handle. Fix = hide the posts (`POST /api/posts/set-analytics-hidden` with Liam's staff token, see below); no dashboard action exists. Do not name the creator in a Slack Connect reply |
| LinkedIn posts all show no views / a dash in Top Posts (elevenlabs: linkedin views, 12-11) | LinkedIn publishes no public view count, so the scrape stores 0. Since #15777 (merged 12-11, Liam's decision) a post whose creator connected LinkedIn on the contract takes the creator's impressions (`creator_video_insight_snapshots.provider_metrics->>'impressions'`) as `posts.views`, kept past 48h, in totals and pay, no brand approval needed. Posts of creators who never connected stay at 0 | `contract_social_profiles` with `oauth_product='linkedin'` and an `oauth_grant_id` = connected; count `posts.views > 0` for `platform='linkedin'`. Fill now: `gcloud run jobs execute scrape-contracts-ts --tasks=1 '--update-env-vars=^@^CONTRACT_ID=<ids>@SHARD_TOTAL=1@SHARD_INDEX=0' --wait` (73 contracts took 0→90 posts with views). Do not cite LinkedIn's 48h storage rule as a blocker |
| Creator rejoined a campaign (often from a second SideShift account) and prior posts on her handles are missing from Analytics (12-12) | `posts` is company-scoped (`company_id, platform_post_id`), so Delete-mode removal (`hideContractPostsFromAnalytics`) stamped `posts.hidden_from_analytics=true, hidden_from_analytics_reason='creator_removed'` even when another active contract held those posts, and rejoining never cleared `creator_removed` hides. Fixed by PR #15935 (merged 12-12): removal skips posts still linked to another active non-ghost contract, and handle approval/add/edit + contract activation restore same-campaign `creator_removed` hides without touching brand manual hides (`reason IS NULL`). | `posts` joined to `contract_posts` on the active contract: `hidden_from_analytics=true AND hidden_from_analytics_reason='creator_removed'`. Also check prior expired contracts on the same campaign for older handles (e.g. a second TikTok handle) not yet added to the new contract. Repair: `postsDomainRepo.setHiddenFromAnalytics` (`hidden: false, at: null, by: null, reason: null`) + `patchPosts` GCS cache patch; never clear `hidden_from_analytics_reason IS NULL`. |
| Instagram reel shows a sudden 30-50% view drop on one day (`post_daily_stats.delta_views` deeply negative) then recovers on the next scrape (12-14) | Crawlzo `instagram-profile` temporarily returned `ig_play_count` instead of `play_count` (IG+FB combined), dropping views below `COLLAPSE_ARBITER_RETAIN_RATIO` (`0.02` in `services/scrape-contracts/src/pipeline/process-contract.ts`) so the drop was written and recorded as a negative daily delta; the next full run restored `play_count` and healed `post_daily_stats` (unless a separate rescrape updated `posts.views` first, causing `computeDailyPayload`'s unchanged check to skip healing `latestDailyDelta`). | BigQuery `lake_raw.scrape_capture_files` (`endpoint='instagram-profile'`) comparing `view_count` across consecutive runs + `instagram-counts` (`comment_count / comment_rate` reveals `ig_play_count` vs `play_count`). Escalate in `#crawlzo-sideshift` (`C0AMAS3TD6Z`) tagging `<@U09QLHGEZBL>` with `request_id`s. |
| Live TikTok posts with the required campaign hashtags are skipped, while other posts on the same handle track normally (12-14) | Crawlzo `tiktok-profile` and `tiktok-details` return `caption: ""` and `hashtags: []` on live videos containing a TikTok-moderated hashtag (observed 15/15 on `#codigodescuento`, where TikTok web's `__UNIVERSAL_DATA_FOR_REHYDRATION__` still has `desc` but drops that tag from `textExtra`); `applyPostFilters` then drops the posts for missing hashtags. | BigQuery `lake_raw.scrape_capture_files` (`endpoint='tiktok-profile'`) shows the post present with `caption: ""` and `hashtags: []`, while fetching the live TikTok page's `__UNIVERSAL_DATA_FOR_REHYDRATION__` shows the full `desc` and hashtags. Backfill via `POST /api/programs/creators/add-posts` (link submissions skip hashtag filters), escalate in `#crawlzo-sideshift` (`C0AMAS3TD6Z`) with `request_id`s, and advise using an unmoderated hashtag variant (e.g. `#codigodedescuento`). |
| Creator's authenticated handles track 0 posts on a per-creator campaign even though posts carry the required hashtag added later (12-14) | Before PR #16220 (merged 12-14), adding hashtags/keywords to a contract's existing non-empty list wrote the old narrower list into `contracts.requirements.previousTrackingRules` with `until` = edit time (`lib/contracts/tracking-rules-history.ts`), so `trackingRulesForPost` (`packages/campaign-eligibility/src/post-filters.ts`) rejected pre-edit posts using the newly-added tag. PR #16220 stops writing redundant non-empty broadenings and lets `trackingRulesForPost` apply the current list across contiguous trailing broadenings. | Check `contracts.requirements` (`hashtagRequirements`, `keywordRequirements`, `previousTrackingRules`) alongside `campaigns.payment_structure_mode = 'per-creator'` and `creator_video_insight_snapshots` / BigQuery `lake_raw.scrape_capture_files` (`subject_ref`, partition `dt`). Re-sync one contract immediately with `gcloud run jobs execute scrape-contracts-ts --region=us-central1 --tasks=1 --update-env-vars=CONTRACT_ID=<id>,SHARD_TOTAL=1,SHARD_INDEX=0 --wait`. |
| Instagram reel shows 100k–1M+ in the IG app (matching its Facebook twin) while SideShift tracks ~1–3k views and pays no IG bonus (12-15) | Auto-crossposting IG Reels to Facebook causes Instagram's in-app count (`instagram-counts.play_count`) to show **IG + FB combined** plays and comments, while `instagram-post-v4` (`video_play_count`) and `instagram-profile` / `instagram-user-posts-v4` (`ig_play_count`) report **Instagram-only** views (note: `instagram-user-posts-v4` can still report `has_shared_to_fb: 0` on auto-crossposted reels). SideShift intentionally tracks IG-only views on Instagram and FB views on Facebook so the same Facebook views are not paid twice. | Match each IG reel to its FB twin uploaded 2–4 seconds later with the identical caption; compare `instagram-counts.play_count` and `comment_count` against `instagram-post-v4.video_play_count` + `facebook-details.view_count` (exact sum) and IG `edge_media_to_comment.count` + FB `comment_count` (exact sum). Check `payout_line_items` on the FB twins to confirm bonuses were already paid (or in the current open cycle). |
| Re-invited creator shows handles in her profile drawer but `Accounts: —`, 0 post activity, and $0 owed on `/creators`, with posts since rejoin missing (12-15) | The creator was previously removed under legacy Pay & Cut (`is_ghost_handle=true`, `converted_from_creator=<uid>`, keeping her handles), then rejoined via an auto-accept invite link on a `linkSubmissionsEnabled` campaign (`accept.usecase.ts` sets `handleRequired=false`), activating a fresh contract with 0 handles (`activated_at`/`payout_starts_at` null). Until 12-14 her old ghost kept scraping post-rejoin posts, which `ops:pause-removed-creator-ghosts` (#16072/#16129) then paused and removed (`removed_reason='posted_after_creator_removed'`). Before PR #16696 (merged 12-15), `lib/analytics/pg/creator-detail-query.ts` still showed the superseded converted ghost's handles under that campaign on the profile rail, masking the 0-handle active contract. | Query `contracts` by `contractor_id` and `converted_from_creator` for the company+campaign: new active contract has 0 `contract_social_profiles` rows while the converted ghost has the handles and `contract_posts.removed_reason='posted_after_creator_removed'`. Repair via `contractsDomainRepo.setContractHandles` (CT19) setting `countPostsFrom` = new contract `acceptedAt` (avoids double-importing/double-paying pre-removal posts) + `setPayoutStart` (CT37) (`payoutStartsAt`/`activatedAt`), then run `gcloud run jobs execute scrape-contracts-ts --tasks=1 '--update-env-vars=^@^CONTRACT_ID=<id>@SHARD_TOTAL=1@SHARD_INDEX=0' --wait` (clears `posts.removed_at` via `refreshPostFromScrape`). |
| Payouts "dropped overnight", one platform's views "stopped counting", brand says no settings changed (brazil ult: facebook views stopped counting, 12-17) | Not tracking: the platform was added to the deal later (`terms_versions` seq 1 `requirements.platforms` / `paymentStructure.postsByPlatform` without it, a later `update-campaign` row with it). #17677 (merged 12-17, owner's rule) pays a post only on a platform in the deal on its upload day (`lib/payouts/platforms-of-the-day.ts` `offDealPostIds`); posts before the add earn $0. Companies in `PLATFORMS_OF_THE_DAY_HELD_COMPANIES` keep the old reading | `terms_versions` rows per contract; uploads of that platform before the add's `created_at`. Before/after money: a read-only script calling `calculateCompanyOwed(db, company, now, {programId, countVideoReviewDeliverables: true})` twice, the second after `PLATFORMS_OF_THE_DAY_HELD_COMPANIES.add(company)` (`PG_ALLOW_PRODUCTION=1 node --conditions=react-server --import tsx`, ~2 min); the first total equals the dashboard `owed_to_creators` figure |
| Creator's profile Experience card shows 0 views / 0 posts for an old campaign she was paid on (sideshift-support: experience posts not syncing, 12-18) | The brand removed her with the old "delete" mode (`contracts.cancel_reason = 'Creator permanently deleted from program'`). Before the posts PG mirror, that wipe hard-deleted the Firestore posts and left no `posts` / `contract_posts` rows, so `creatorCreditedPost` (`lib/analytics/pg/creator-credited-post.sql.ts`, which still credits `contract_wipe` rows) has nothing to count. No raw captures in `lake_raw.scrape_capture_files` either. About 1,350 paid, cancelled contracts (1,118 creators, 2025-10..2026-11) are in this state | `wallet_ledger` `contract_payout` completed on the contract + `payout_line_items` `platform_post_id`s (the only surviving list of the posts), 0 `contract_posts` rows, Firestore `contractsv2/<id>/posts` count 0. Search the contract handles from `contract_social_profiles`, not the creator profile handle. Rebuild needs a live re-fetch per post id: a backfill decision for Liam |
| Posts tab filter drops campaigns on a share link (brand501) | Already fixed by PR #10629 | `gh pr list` and `git log` on `app/(public)/(share)/share_posts/page.tsx` before you fix anything; test on the live share link |

### Checks (read replica: `mcp__cloud-sql-postgres-read-replica__execute_sql`)

Load the tool with ToolSearch `select:mcp__cloud-sql-postgres-read-replica__execute_sql`. In headless runs
(hive scales, olive) it was not found. The shared bridge still answers: POST JSON-RPC (`initialize`, then
`tools/call` `execute_sql`) to `http://127.0.0.1:47801/mcp` with `Authorization: Bearer` + the first line of
`~/.config/mcp-shared/token`, and the `Mcp-Session-Id` header from the initialize reply. It reads OAuth and
insight tables that the dashboard refuses. Spawning `mcp-shared-cloudsql.sh` over stdio hung in olive. Then use `postgres_query` (internal-dashboard); it refuses `information_schema` ("System
catalogs are available only through schema tools"): use `postgres_describe_table`, or `postgres_search_schema`
with a `search` argument. Find the creator with `find_account` (the contract's `contractor_id`).

1. The creator's contracts, live links and live handles:
   ```sql
   select c.id, c.status, c.campaign_id, c.pause_new_posts, c.is_ghost_handle,
     (select count(*) from contract_posts cp where cp.contract_id=c.id and cp.removed_at is null) live_posts,
     (select count(*) from contract_social_profiles p where p.contract_id=c.id and p.retired_at is null) live_handles
   from contracts c where c.contractor_id = '<creator id>' order by c.created_at desc;
   ```
2. Posts of the contract's handles and whether each is on the contract:
   ```sql
   select p.platform, p.platform_post_id, p.uploaded_at, p.views, p.last_synced_at, p.deletion_status,
     p.hidden_from_analytics, p.is_repost, p.is_link_submission, p.hashtags,
     cp.contract_id is not null on_contract, cp.removed_at link_removed, cp.removed_reason
   from posts p left join contract_posts cp on cp.company_id=p.company_id
     and cp.platform_post_id=p.platform_post_id and cp.contract_id='<contract id>'
   where p.company_id=(select company_id from contracts where id='<contract id>')
     and lower(p.creator) in (select lower(handle) from contract_social_profiles where contract_id='<contract id>')
   order by p.uploaded_at desc limit 30;
   ```
   Then campaign rules: `select payment_structure->>'warmupPosts', setting_auto_exclude_deleted_posts, pause_new_posts
   from campaigns where id='<campaign id>'`, and `contracts.payment_structure` for a per-creator warmup.
3. Same post on more than one live contract of the creator:
   ```sql
   select cp.contract_id, ca.name campaign, c.status, c.pause_new_posts, count(*) live_posts,
     count(*) filter (where exists (select 1 from contract_posts o where o.company_id=cp.company_id
       and o.platform_post_id=cp.platform_post_id and o.contract_id<>cp.contract_id and o.removed_at is null)) also_on_another_contract
   from contract_posts cp join contracts c on c.id=cp.contract_id left join campaigns ca on ca.id=c.campaign_id
   where cp.company_id='<company id>' and c.contractor_id='<creator id>' and cp.removed_at is null group by 1,2,3,4;
   ```
4. Freshness of the company's posts, and which runs started:
   ```sql
   select platform, max(last_synced_at) newest_sync, count(*) filter (where last_synced_at > now() - interval '6 hours') synced_6h
   from posts where company_id='<company id>' and deletion_status is null and uploaded_at > now() - interval '14 days' group by 1;
   select execution, allowed, created_at from scrape_run_admissions
   where execution like 'scrape-contracts-ts-%' and created_at > now() - interval '30 hours' order by created_at desc;
   ```
   `allowed = false` means the overlap guard skipped that run (`services/scrape-contracts/src/run/overlap-live.ts`).
5. Ghost contracts of a campaign with live links:
   ```sql
   select c.id, c.handle, c.platform, c.status, count(*) filter (where cp.removed_at is null) live_links
   from contracts c left join contract_posts cp on cp.contract_id=c.id
   where c.campaign_id='<campaign id>' and c.is_ghost_handle group by 1,2,3,4 order by live_links desc;
   ```
6. Views gained in a range, split by post age (the profile Views card), and the handle's audience:
   ```sql
   select pds.platform, sum(pds.delta_views) gained,
     sum(pds.delta_views) filter (where p.uploaded_at >= '<from>') on_new_posts,
     sum(pds.delta_views) filter (where p.uploaded_at <  '<from>') on_old_posts
   from post_daily_stats pds join posts p on p.company_id=pds.company_id and p.platform_post_id=pds.platform_post_id
   where pds.company_id='<company id>' and lower(p.creator) in ('<handle>') and pds.effective_date between '<from>' and '<to>' group by 1;
   select platform, handle, locations_source, locations from creator_audience_profiles where handle in ('<handle>');
   ```
7. Cycle placeholders: `select reason, excluded_at, count(*), min(uploaded_at), max(uploaded_at) from
   contract_excluded_posts where contract_id='<contract id>' group by 1,2 order by 2;` Rows with
   `platform_post_id like 'cycle-fill_%'` are placeholders. Other reasons: `cycle-skip`, `video-exclusion`, `rejected`.
8. Deleted posts and the setting, per active campaign of the company:
   ```sql
   select ca.name, ca.setting_auto_exclude_deleted_posts drop_deleted, count(*) filter (where p.deletion_status='deleted') deleted_posts
   from campaigns ca join contract_posts cp on cp.campaign_id=ca.id and cp.company_id=ca.company_id and cp.removed_at is null
   join posts p on p.company_id=cp.company_id and p.platform_post_id=cp.platform_post_id
   where ca.company_id='<company id>' and ca.status='active' group by 1,2;
   ```
   Posts we never saw: fetch the live profile (`lib/crawlzo.ts`) and compare (laka did).
9. A creator lists posts "not paid" and every one is stored and linked: run the engine's per-post reason, the one the
   creator app shows (espa ai: 4 posts not counted, 12-03). In a worktree on origin/main after `npm run build:packages`,
   a script in `scripts/` that imports `./_server-only-shim` and calls `explainContractPosts('<contract id>')`
   (`lib/creator/explain-contract-posts.server.ts`), run with `PG_ALLOW_PRODUCTION=1` plus both
   `CLOUD_SQL_INSTANCE_CONNECTION_NAME` and `CLOUD_SQL_REPLICA_INSTANCE_CONNECTION_NAME` (investigate-slack-issue
   repair.md). Without the two names every PG read times out and the map comes back empty. It takes about 15 minutes.
   Codes seen there: `crosspost_duplicate` (counted once through the twin), `waiting_for_brand_review` (campaign
   `setting_require_manual_approval_for_payout` on, `posts.approval_status` null).

### What to reply

- One reply. Name the post (day, platform) and the number you see; say where to click or what to change.
- Missing for a filter reason: name the rule (hashtag, warmup, date window) and give the "Add posts" path.
- Not a bug (double count, country map, tab): say what each number counts, and the brand's fix path.
- Ask for a post link only when the message names none and checks 1 and 2 find nothing wrong.

## Paid-ads card says "N posts left" with approved videos (checked 2026-11-30, afina)

- On a paid-ads campaign the delivery is the approved file, not a social post. Approved submissions enter
  the cycle as posts with platform `upload` (`lib/payouts/video-review-deliverables.ts`, `video_submissions`
  keyed by `program_id` and `contract_id`, status `approved`/`library`).
- With `payment_structure.postsByPlatform` set (e.g. `{instagram: 10}`), `platformDelivery`
  (`lib/payments/content-terms.ts`) counted only posts on a target platform, so files counted 0 and the
  creator card read "10 posts left" / Behind. PR #12661 counts files toward the targets when a cycle is
  delivered as files only (`deliveredAsFiles`); beside social posts they still count nothing.
- Proof without prod keys: an engine test through `calculateContractOwed` + `creatorCyclePostCounts` on the
  campaign's terms (`__tests__/lib/creator/paid-ads-upload-cycle-progress.test.ts`).
- Not fixed: paid-ads campaigns with `paymentBasis: 'posts'` file uploads under platform `upload` in
  `pure-cycle-generator.ts` `postTargetPlatform`, so their post-count cycles never close.

## Payout approval queue full of already-paid posts (fliki: clear paid posts from review queue, 12-02)

- Turning on "payout approval" (`settings.requireManualApprovalForPayout`) mid-campaign puts every post with no verdict
  in Video Reviews › Payout approval, cycles already paid included. The queue is `posts.approval_status IS NULL`
  on the campaign's `contract_posts` rows (`lib/video-reviews/awaiting-approval-pg.ts`).
- Paid = a `payout_line_items` row for the post joined to a `wallet_ledger` row with status `completed`.
  Crosspost twins show as `fixed` lines with `crosspost_excluded` and $0: they were in the paid statement too.
- The gate also drops unapproved posts from cycle math (`filterPostsByApprovalGate`), so approving paid posts
  restores the pre-gate terms. Leave posts in no payout for the brand to review.
- Since #13304 (live 2026-12-02), switching the setting off→on approves those paid posts itself
  (`lib/payouts/approve-paid-posts.ts`, verdict author `system:paid-before-approval-gate`, large campaigns continue
  via `POST /api/cron/approve-paid-posts`). Hand repair is only for campaigns gated before that, or a run that logged
  `approve_paid_posts_incomplete` / `approve_paid_posts_continue_failed`.
- No dashboard action approves posts. Repair: a tsx script calling `postsDomainRepo.setApprovalVerdict` +
  `upsertPosts` with `PG_ALLOW_PRODUCTION=1` and both Cloud SQL names (investigate-slack-issue repair.md);
  copy in `~/Documents/cs/sideshift/ops-manifests/_approve-paid-posts-fliki.ts`.

**Posts wiped when a creator was removed or cancelled (`contract_posts.removed_reason = 'contract_wipe'`)**, so a cycle
shows 0 posts and the creator cannot dispute (hype: restore wiped posts, 12-07):
- The wipe (old "remove creator and delete posts", `deleteAllUnderContract`) deleted the Firestore docs under
  `contractsv2/<id>/posts` but kept every field in Postgres. Removal on main now hides posts from analytics instead.
- Repair: Actions workflow `restore-wiped-contract-posts.yml` (from main) with `contract`, `removed_at` (the stamp, ms;
  each 400-post page has its own) and `expect` (the count). Dry run first, then `execute=true`. It rebuilds the docs
  with `postFromRows` and revives both PG tables. Rows removed for other reasons (`repo_delete`) are not touched.
- Check after: PG `cp.removed_at` and `p.removed_at` null for the count; Firestore count of the posts subcollection.
- Many contracts (trolto: restore ghost history, 12-09, 38 contracts): the workflow's concurrency group allows one run
  at a time (~4 min each), so dispatch them in a loop that waits for each run to finish (`/tmp`-style `gh workflow run` +
  `gh run view` poll). One dry run first is enough: `expect` refuses a wrong count. Stamps per contract:
  `select contract_id, min(removed_at), count(*) ... group by 1`. Cancelled ghosts are not scraped (`archived` skip), so
  restored posts on them take no new posts and stop refreshing.

**Ghosts that keep taking a removed creator's new posts ("why does an expired ghost still take posts", trolto 12-09)**:
- Before #12614 (11-30), Pay & Cut and "Keep analytics" turned the creator into a ghost handle that kept tracking by design
  (the old success text: "Analytics will continue tracking"), `expire_reason = 'Creator cut - paid out and removed'`,
  `pause_new_posts = false`. The scraper treats only 'Creator removed' as a removal
  (`packages/campaign-eligibility/src/contract.ts`), so it keeps them eligible and flips most back to `active`. About 7,000
  such ghosts exist (12-09); that is what those brands were promised, so do not pause them platform-wide. Since #12614
  every removal is `expired` + `pauseNewPosts`.
- Freeze one brand's ghosts (keep posts, stop new ones): the brand's own route `POST /api/programs/ghost-handles/pause-new-posts`
  `{programId, ghostUserId: contractor_id}` (refuses cancelled). "Remove a post" for a brand = `POST /api/posts/set-analytics-hidden`
  `{postId, companyId, hidden:true}`. Both accept Liam's staff token: `with-test-secrets node` + `~/session-board/scripts/test-signin.mjs staff`
  (`.value.stsTokenManager.accessToken`), Bearer to `https://app.sideshift.app`. Under Mac load the sign-in took ~10 min, so run it
  in the background with a long timeout.
- Remove a converted ghost and wipe all its posts from analytics (eromify: removed creator still tracked, 12-12): pre-#12614
  `keepAnalytics` removals also left `status = 'active'`, `is_ghost_handle = true`, `converted_from_creator` set, `expire_reason` null,
  `pause_new_posts = false`. In Analytics -> Top Creators they render under the creator's name as non-clickable rows (`top-creators-table.tsx:777`,
  `c.id.startsWith('ghost-')`); on the campaign page they live in Ghost tracking (`ghost-search-query.ts` matches `contractor_name` even though
  the row renders only handle chips and `Unattributed`). Brand self-serve path: campaign -> Creators tab -> Ghost tracking -> search their name ->
  `⋮` -> "Remove tracking record" (`DELETE /api/programs/ghost-handles/delete`). For large post counts (1,700+ posts / 6,000+ daily stats,
  which can exceed Vercel's 90s timeout), call `deleteGhostHandle` (`lib/api/campaigns/creators-handles/ghost-handles-delete.usecase.ts`) from
  a `sideshift-setup` worktree script with `PG_ALLOW_PRODUCTION=1` and both Cloud SQL connection names (`repair.md`); it cancels `contractsv2`
  and wipes Firestore + PG (`contract_posts.removed_reason = 'contract_wipe'`).

## Video download fails ("Could not resolve video URL")

- The red toast "Could not resolve video URL" comes only from `app/api/download-video/route.ts`: the single-video
  download (the post detail download icon, the download card link, the share page). It is not the bulk Download videos
  window, which writes rows to `operation_items` (`tenant_id` = company).
- Before PR #15683 (breathefree, 12-11) that route tried only the stored CDN link (`posts.video_url`; Instagram's
  expires at the hex `oe=` timestamp) and a fresh Crawlzo lookup. It ignored SideShift's own copy
  (`posts.video_copy_url`, a public `storage.googleapis.com/sideshift-d84ee.appspot.com/post-videos/<company>/<platform>/<id>.mp4`).
  Since #15683 it tries the saved copy first, as the bulk download does. Check a copy exists with
  `gcloud storage ls -l <gs:// path>`.
- Live check on a preview: `agent-signin.mjs <preview>/posts`, then fetch `GET /api/download-video?postId=…&companyId=…`
  from that tab over raw CDP (the chrome-devtools MCP did not list the tab). A 200 `video/mp4` whose length equals
  the object's size proves the saved copy was served.
