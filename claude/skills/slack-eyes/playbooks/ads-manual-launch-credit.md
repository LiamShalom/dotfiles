# Ads launched outside SideShift: credit to creators

Use when: a brand launched ads by hand in Meta Ads Manager or TikTok (not through Push Ad / the ad
builder) and the creators see "Not running as an ad yet", spend is not credited, or the brand asks to
"re-run the import", "match these ads to submissions", or how to link an existing ad to a submission.
Often a CSV of ad ids and `sideshift=<submission id>` ad names comes with it.

Facts below were proven on 2026-11-19 (pudgy penguins: manual meta ads not credited, PR #11246).

## How it works

- Nothing reads the `sideshift=<id>` tag in an ad name. SideShift writes it on its own launches only.
  An ad made outside SideShift is linked by the automatic external-ad scan
  (`/api/cron/external-ads-auto-link`, each company every 6 h) in one of two ways:
  - it runs a tracked creator post (whitelist or partnership boost): matched by the post;
  - it runs one uploaded video: registered in `ad_video_matches`, and the video matcher
    (`/api/cron/ad-video-match`, every 5 min) compares footage with the company's approved submissions,
    then queues a link job. A link job writes an `ad_launches` row; spend credit follows from it.
- The link path never accepts a source a brand names. An automatic link must equal the footage match
  (`source_unverified` otherwise). So enqueueing link jobs with a source from a CSV fails: do not try it.

## Checks, in order

1. Are the ads known at all? `select state, last_error, matched_source from ad_video_matches where
   company_id=… and external_ad_id in (…)`, and `ad_launches where external_ad_id in (…)`. No rows means
   the scan never saw them.
2. Run the scan dry run for the company:
   `PG_ALLOW_PRODUCTION=1 npx tsx scripts/ads/external-ads-auto-link-dry-run.ts <companyId>` (from a
   worktree after `~/.claude/bin/sideshift-setup`). Each connection prints `ok` or `FAILED <error>`.
   `Meta pagination exceeded the safe page limit` meant the account had more than 5,000 ads; fixed by
   #11246 (incremental reads, then 30/7/1-day windows).
3. Read the creatives (Graph `/act_<id>/ads` with `filtering=[{field:"ad.id",operator:"IN",…}]`,
   fields `creative{branded_content,source_instagram_media_id,video_id,object_story_spec{video_data},…}`).
   Partnership ads that upload the file (`branded_content` set, no `source_instagram_media_id`) were
   dropped before #11246.
4. `no_match` with `detail.matches = 1`: footage matched but `resolveOwnedCreatorVideo`
   (`lib/ads/creator-video-source.ts`) refused the owner. "This creative is not ready for promotion"
   = submission not approved, or the contract's `contractorId` is not the submission's `creatorId`.
   A contract the brand ended is converted to a ghost handle (`contractorId: ghost-<id>`,
   `convertedFromCreator`, `endedBy: company`): those ads are not credited, by design.

5. Linked (`ad_launches.source_contract_id` null, `source_submission_id` set) but 0 `adPerformanceAccruals` docs
   (query by `launchId in [...]`, doc id `<launchId>_<YYYY-MM-DD>`): the creator chip reads accruals, so it says
   "Not running as an ad yet". Check when the contract last booked (`contractId ==`, look at `updatedAt`). A whole
   contract stuck means the cron throws for it: the cron logs only error counts, so run
   `syncCompanyAdPerformanceAccruals({ companyId, campaignsById })` from a script (`readAccrualCampaigns` +
   `accrualCampaignsByCompany`, `PG_ALLOW_PRODUCTION=1`) and read `errors`. 2026-11-25 (pudgy): "Meta omitted the
   requested attribution buckets" = one view-through-only day under a `7d_click` rule (Meta drops a bucket whose
   value is 0); the read covers the ad's whole life, so the contract failed every run. Fixed by #12244.
6. `/api/cron/meta-ads-accruals` timed out (504 at 300 s) on every run on 2026-11-25: check
   `logs_search_webapp route=/api/cron/meta-ads-accruals` before blaming one contract.

## Linked to the wrong one of a creator's near-identical edits (openart, 2026-12-02, PR #13319)

- Sign: two ads share one `ad_launches.source_submission_id` though Meta runs two videos. Proof: the ad's
  `ad_video_matches` row has `detail.matches > 1` and `detail.best.id` is not `matched_source`. Before #13319
  `decideMatch` took the OLDEST matching edit; now the closest footage wins (frames, length gap, bits apart).
- Links are sticky: an already-linked ad is never relinked, so old rows need a repair. 12-02: up to 93 ads in
  9 companies fit the sign (upper bound: exact-footage ties also show it).
- Repair, in this order (all from a worktree script with `adLaunchesData(...).update` and
  `adVideoMatchesData(...).record(adKey, {...matched, matchedSource}, now, videoRef)`):
  1. launch row: `sourceSubmissionId`, `sourcePlatformPostId`, `creativeThumbnailUrl`, `metadata.provenance.sourceReference`;
  2. match row `matched_source`;
  3. the launch's pending `adPerformanceAccruals` days: `videoKey: post:<new id>`, `sourceSubmissionId`. Write them in
     `runAccrualTransaction` → `accrualMutationContext(tx).resolve(rows)` → `.apply(creatorRostersDomainRepo.bookAdPerformanceDay, accrualScope(row), id, asCreatorRostersFields({...}))`.
     Skip this and the accrual sync fails the WHOLE contract with "Commission video identity changed for an existing ad"
     (`lib/ads/ad-performance-video-cap.ts` `forLaunch`). Only pending days; reserved or paid days need Liam.
  4. run `syncCompanyAdPerformanceAccruals` for the company and check `errors: []`.

## Repair after a fix deploys

- Failed link jobs block the automatic retry for 24 h (`externalAdLinkJobState/<companyId>`, `jobs` and
  `failedAt`). Remove only the failed jobs you caused, in one Firestore transaction, then run
  `autoLinkExternalAdsForCompany(companyId, { drain: true })` from a script.
- Link jobs run on production code: running them before the fix deploys fails them again.

## "Ready" but "hasn't approved your brand for partnership ads yet"

- The picker's "Ready" (`components/ads/promote-utils.ts` `isAdReady`) reads the code status of the video's OWN
  platform (Spark for TikTok, partnership code for Instagram; uploads always ready). On a Meta build it does not
  mean the video can run as the creator.
- "Run as the creator" needs the creator's approval of that Meta ad account (`lib/ads/meta-run-as-identity.ts`
  `metaOwnCreatorIdentity`). Count them: `ad_creator_authorizations` by `status` for the company (read replica;
  `pending_creator_approval` = Setup's "awaiting approval").
- Since #11619 (merged 2026-11-22) the picker shows a blue "Partnership" tag on Meta builds for videos whose creator
  approved the ad account, Ready or not. A saved code alone gets no tag: it allows a boost, not run-as.

## Launched videos still "Ready", and whitelist ads that reuse a SideShift upload (jigsaw, 2026-12-01)

- The picker's Launched bucket counts `ad_launches` by `source_platform_post_id` only (`lib/ads/post-status-overlay.ts`,
  Video Reviews rows keyed by the submission video's post id: the submission id for its first video, `<id>#v2`…).
  A launch with `source_submission_id` set and an empty post id never counts. Find them:
  `select company_id, source_platform, count(*) from ad_launches where source_submission_id is not null and coalesce(source_platform_post_id,'')='' group by 1,2`.
  Snapchat rows there are keyed by asset id by design; leave them. #12786 (12-01) makes new Meta launches record it.
- Repair: check each submission in Firestore (`videoSubmissions/<id>.videos`) has one video and the row's
  `creative_source_video_url` is that file (several submissions can share one storage folder), then
  `adLaunchesData(ctx, companyId).update(id, { sourcePlatformPostId: <submissionId> })`. Prove with
  `fetchAdPostStatusOverlay(companyId).statuses[<submissionId>].metaLaunches.total > 0`.
- The same empty post id also hides the upload from the matcher's "launched upload" rule (`listLaunchedAdVideos`): an
  external ad whose `ad_video_matches.video_ref` equals a SideShift launch's `external_video_id` matches without footage.
  Hook variants that share body footage get `no_match` (3 of 5 frames) until that rule can see the launch.
- Re-check chosen ads now (rows wait days): run `runAdVideoMatch({ companyId }, deps)` with `claimDue` wrapped to return
  only those `ad_video_matches` rows; it records, queues and drains the links. Footage keys fail locally
  ("Unauthorized" from the key route), so only the launched-upload rule works from a laptop.
- "Meta gives no readable copy of this video." on a Page-owned video: the reader tried only the first 25 Page tokens
  of the user's `/me/accounts`; an agency login has 100+. #12857 tries the owner Page (`from` on the video) first.
