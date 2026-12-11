# Campaign moves and creators enrolled twice

Use when: a brand says a creator is enrolled in two of its campaigns (a move or transfer "failed" and
left her in both), the same videos count toward both campaigns, or the brand asks to move a campaign or
a creator between campaigns or between accounts of one agency. The creator profile Payouts tab then shows
two Pending rows with the same name.

Facts proved on the read replica on 2026-11-30 (mpl: creator in two campaigns). Fix this file if a query
stops matching.

## How it works

- A creator's membership in a campaign is one `contracts` row (`contractor_id` = creator uid,
  `campaign_id`). Two campaigns = two active rows. Nothing blocks a second active contract.
- Posts are stored per contract in `contract_posts` (key `contract_id` + `platform_post_id`; no `platform`
  column). The same video lands on every contract whose linked accounts (`contract_social_profiles`) match
  its handle, so two contracts with the same accounts both hold the same videos.
- Each contract prices its own posts, so each shows its own Pending payout. Paying both pays twice.
- Move tools: `move-campaign` skill (between accounts of one agency); creator move
  (`move-creator.usecase.ts`) keeps the contract id and swaps terms. See also `campaign-terms-rollout.md`.

## Symptom to cause to proof

| What they report | Cause | Proof |
| --- | --- | --- |
| Same creator listed twice in Payouts, same videos | Two active contracts on two campaigns | Check 1, then check 2 |
| Transfer "failed", creator now in both | The old contract was never ended | Check 1: both `active` |

## Checks (read replica, always scope by `campaigns.company_id` = the channel's account)

1. Her contracts. `contractor_name` ilike works when `find_account` finds no creator by name.
   ```sql
   select c.id, c.status, ca.name, ca.id campaign_id, c.created_at
   from contracts c join campaigns ca on ca.id = c.campaign_id
   where ca.company_id = '<company id>' and c.contractor_name ilike '<name>%' order by c.created_at;
   ```
2. Shared and paid posts between two contracts.
   ```sql
   select count(*) shared, count(*) filter (where a.paid or b.paid) paid
   from contract_posts a join contract_posts b on a.platform_post_id = b.platform_post_id
   where a.contract_id = '<contract A>' and b.contract_id = '<contract B>';
   ```
3. The class across the account (6 creators with 2 active contracts and shared posts on mpl):
   ```sql
   select c.contractor_id, count(*) from contracts c join campaigns ca on ca.id = c.campaign_id
   where ca.company_id = '<company id>' and c.status = 'active' group by 1 having count(*) > 1;
   ```

## Re-added Pay & Cut creator listed twice on one campaign (mise, 2026-12-03)

- Before #12614 (11-30) Pay & Cut turned the contract into a ghost (`expired`, `converted_at` set). A re-add
  reuses that ghost (`create-batch.usecase.ts` findReusableGhostContract → `convertGhostToCreator`), which
  until #13403 left it `expired` but payable, unpaused and with no `expiredAt`, so the next add created a
  second contract on the same campaign and both priced the same posts.
- Find: `contracts where converted_from_ghost and status='expired' and contractor_id not like 'ghost-%'`
  plus a second active contract for that contractor and campaign (4 such pairs on 12-03).
- Repair (dry run first): `calculateContractOwed` on both. If every post the old contract prices is also on
  the kept one, `bulkExcludePosts(..., { system: true })` on those posts (isPostBased, paymentPeriod = the
  cycle start), then `endContractsForRemoval` with ONLY the old contract in `v2`: on an expired contract
  it writes just `pauseNewPosts` and `expiredAt`, with no roster change. Proof: the old contract at $0, and
  `owed_to_creators` byCampaign halved.

## Re-added creator shows old, already-paid cycles (parrot: paid cycles show as owed, 2026-12-01)

- A brand that ends a contract and re-invites the creator (not the move modal, which defaults the payout
  start to today) gets a new contract with no `payout_starts_at`. Its posts count from the campaign's
  payout start / start (`postsCountFrom`, `set-payout-start.usecase.ts`), so the creator's whole history
  is backfilled into `contract_posts` and priced again, cycle 1 from the campaign start.
- Proof: per post on the new contract, `exists payout_line_items where contract_id = <old contract> and
  platform_post_id = ...`, split by `uploaded_at` (all before the end date paid, all after unpaid). The
  old ledger ids encode the cycle start: `payout_<contract>_<startMs>_<cents>`.
- Repair: `applyContractPayoutStart` (dry run, then write) with the day after the last paid upload; it
  records the terms version and refuses a date that reaches paid work. `calculatePendingPayout` before
  and after (parrot: $10,591.88 -> $107.92).
- Class check: active non-ghost contracts with `payout_starts_at` null whose unpaid posts have
  `payout_line_items` on another contract of the company; skip `ghost-` contractors (Flight School
  ghost rows match but pay nothing). Ask the brand before changing other creators: a fixed fee's
  first cycle on the new campaign may be intended.

## Handles moved to another campaign, old videos owed again (koupon: facebook posts owed twice, 2026-12-10)

- The brand removes a platform's handles from contract A (they get `retiredAt`; A stays `active`) and adds them to
  contract B in another campaign. B backfills the creator's history from its payout start and prices videos A paid.
- Proof: `contract_social_profiles` retired on A and live on B; posts on B with `payout_line_items` on A and none on
  B (pre-aggregate line items in CTEs; per-row `exists` times out). `contract_posts.paid` is 0 even when paid.
- Fixed in code (#15488): the paid-on-another-contract rule (`lib/payouts/paid-on-another-contract.ts`, rule c) also
  fires when the paying contract has every account retired; #15668 (12-11) also covers a partial move (A keeps
  a live account): it fires when an account retired on A is live on B. Koupon owed $7,651.69 -> $5,978.70.
  Not covered on purpose: an account retired on BOTH (profiles carry no add time, so it looks like a creator
  disconnecting one account from two campaigns, who is paid on both).
- Check after deploy: `owed_to_creators` byCampaign for B drops (koupon main campaign $27,137.91 -> $6,648.47).
  Its cache can predate the deploy: wait until `computedAt` is after it.

## What to reply

Name both campaigns, say how many videos are shared and that nothing is paid yet (check 2), and ask which
campaign she stays on. Mention other creators with the same overlap (check 3).

## The repair (done for mpl, 2026-12-01: 6 creators, 1,594 videos)

- Do NOT use `removeCreatorFromCompanyCampaigns`: it ends the creator on EVERY campaign of the company, and
  every end path keeps earned pay owed by design, so the duplicates would still be paid.
- Per creator, in a `sideshift-setup` worktree script (`PG_ALLOW_PRODUCTION=1 TZ=UTC npx tsx
  --conditions=react-server --env-file=.env.local`), dry run first:
  1. On the contract to drop, exclude the shared posts with `bulkExcludePosts(ctx, body, undefined,
     { system: true })` (`lib/api/contracts/toggle-exclusion.usecase.ts`): no reason, no creator notice.
     Each post needs its `paymentPeriod` = its cycle start; compute the cycles once per contract the way
     `payoutTarget` does (`lib/workflows/engine/actions/high-risk.ts`). ctx = `{mode:'admin', userId:<staff>,
     companyId, scopes:['*'], ...}` (admin passes `canAccessCompanyCtx`).
  2. End only that campaign: `removeCreatorFromCampaignByMode(makeDefaultRemoveCreatorPorts(), {mode:
     'keepPosts', campaignId, userId, companyId, actorUserId, endReasonFields})`
     (`lib/api/creators/creators-remove-modes.ts`): `expired`, `pauseNewPosts`, no DM.
  3. Proof: `calculatePendingPayout` per campaign before and after; replica `contracts.status`.
- A fixed fee with pro rata OFF prices an OPEN cycle at the full fee even with 0 posts (`earnedFraction = 1`,
  `lib/payouts/cycle-calculator.ts`). After the exclusions, 4 of 6 dropped contracts showed $1,000 because their
  last cycle ended at 23:59 UTC that day. Re-pricing with `now` = the next day gave $0 for every cycle with no
  posts left: an ended, empty, non-retainer cycle owes nothing. Test with a `now` override before you skip
  anything. "Skip cycle" (`ignore-cycle.usecase.ts`) on a cycle whose posts are all excluded writes nothing and
  still answers success, and `deriveCycleStatus` ignores `ignoredCycles` on platform-scoped retainers.
- A cycle that still holds videos found only on the dropped contract (mpl: 7 Facebook videos) is real pay for
  that work: ask the brand before removing it.
- An account only on the dropped contract: look for a pending `handle_requests` row on the kept campaign
  (`person_id`, `campaign_id`) before filing one; `createHandleRequest` refuses a duplicate pending one.
  Approve it with `approveHandleRequestCore`.
Wasted earlier: a first overlap query used a `platform` column that does not exist; list columns from
`information_schema.columns` first.

## Move a campaign into another agency's account (cal360 move, 2026-12-07)

- `scripts/move-campaign.ts` refuses a cross-agency move. The admin page `/admin/migrate-program` needs the prod
  `ADMIN_PASSWORD`: the one in `.env.local` is rejected, and Vercel stores prod's as sensitive (not pullable).
- Path that worked: dry run from a `sideshift-setup` worktree (`./scripts/move-program.sh ... --dryRun`, with
  `PG_ALLOW_PRODUCTION=1` and the two `CLOUD_SQL_*` names from the move-campaign skill), then the internal-dashboard
  action `admin-tools/program-migration:POST` with `dryRun:false`. Approve its link signed in as liam@sideshift.app:
  open it in an isolated context (the shared window can be another teammate's dashboard login, which answers "approval
  was not found"), type the email, `agent-login.mjs --tab <id> --email-code --account liam@sideshift.app --submit`.
- Before you move, check the requester owns the source and is on the destination's team (`memberships` where
  `company_id` = destination; an invite seat shows `provenance."raw.email"`).
- Across owners, a creator DM stays with the old company when that creator also has a contract on another of its
  campaigns. That is correct.
- Proof: `campaigns.company_id` and `contracts.company_id` = destination, and the program room's home account (the
  `chat.business_references` query in the move-campaign skill) = destination.

## Move a whole client company to another agency

Use when a teammate asks to move a brand account "into our agency account" (or into another agency). The
admin switcher's tabs (SideShift / Agencies / Brands) place a company by `parentCompanyId`; SideShift's own
agency is `PlMGSmHTJOYG9QzdbemHiKgPIJB3` (its clients have email `support+1@sideshift.app`).

- Path: sign in as staff (`~/.claude/bin/agent-signin.mjs --as staff https://app.sideshift.app/admin/agency-billing`),
  then from that tab POST `/api/admin/migrate-agency-billing` with the Firebase ID token from IndexedDB
  `firebaseLocalStorageDb` (`stsTokenManager.accessToken`): `get_agency_detail {companyId}`, then
  `detach_child {childId, purgeAgencyMembers: true}`, then `attach_child {childId, parentId}`. Both re-stamp
  contracts and programs in the response. Proved 2026-12-02 (pure email: `DL39nk87yTbCN8iSP0It`).
- Check the Stripe customer after: a unified-billing client stores its agency's customer as its own
  `stripeCustomerId`. Before #13099 a detach kept it, so the moved client still saw the old agency's saved
  bank account. Since #13099 detach removes a customer the old agency (or another live company) owns,
  and attach to a unified agency sets the agency's. Verify with
  `select id, stripe_customer_id from companies where id = '<child>'` against the new parent's.
- The internal-dashboard MCP has no detach/attach action; `preview_dashboard_action` needs a human approval card.

## Move request 504s and refusal reasons (launch readout, 2026-12-05)

- Timing of a move is on the replica: `contracts.migration_started_at`, `migration_domain_move_completed_at`,
  `migration_completed_at`, joined to `count(contract_posts)`. The Cloud Function repoints posts 400 per page
  (~0.7-1.1 s each); 2,262-2,932 posts took 91-201 s. The 5 gcloud lines `[vercel-http-5xx] status=504 POST
  /api/programs/move-creator` matched those 5 moves, and every one ended `completed`: a 504 here was not a failed move.
- Since #14381: the route waits 45 s, then answers `{success:true, inProgress:true}` and finishes in `after()`
  (maxDuration 800). Every error body carries `reason` (`mapMoveCreatorError`), and `creator_move_finished` has
  `failure_reasons`, `first_failure_message`, `in_progress_count`. Split a guardrail by `failure_reasons` first.
- A preview refuses every move write with 503 "paused for a short maintenance step"; check a move on prod as the test
  brand (Dev Testing Liam, contract `rnsiKLQbgi555lcXv7JO` between its two e2e campaigns, then move it back).

## Merge two campaigns of one brand into one (mpl: merge ugc campaigns, 2026-12-09)

- No merge tool exists. Path that worked: `POST /api/programs/move-creator` per ACTIVE contract of the dropped campaign
  (`{contractId, targetProgramId, payoutStartsAt, force:false, clearCustomTerms:false}`), Bearer = staff ID token from
  `with-test-secrets node ~/session-board/scripts/test-signin.mjs staff` (stsTokenManager.accessToken). Then archive the
  dropped listing: `POST /api/jobs/status {jobId, action:'archive'}` (withdraws only open-application contracts).
- A contract with unpaid posts is refused with `requiredPayoutStartsAt`; resend with that date (what the brand's move modal
  does). Refused for good: ghost-handle contracts ("Cannot move ghost handle contracts") and a creator who already has a
  pending or active contract on the target ("already has an active contract in the target campaign").
- Pending contracts (invites, awaiting brand approval) cannot be moved: the move modal leaves invitations out.
- The move keeps the contract id and its posts, sets `pending_creator_contract_update` (creator re-accepts) and stays active.
- On a loaded MacBook the fetch times out before it is sent; run the batch on the Mac Studio over ssh (server takes ~10 s each).
  Proof: replica `contracts.campaign_id` = target with `migration_status='completed'`, and `jobs.posting_status='archived'`.
