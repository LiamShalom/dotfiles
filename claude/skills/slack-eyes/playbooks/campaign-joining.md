# Campaign joining, handles and holds

Use when: a creator is stuck on "Adding accounts" or never goes live, a brand cannot add or edit a
creator's handles, a brand wants creators to skip a platform, applicants show no handle, a creator
who was not hired has handles, a handle removal did not apply, a brand wants to add a creator to an
ended or archived campaign, or one account connect landed on several campaigns. Facebook and
Instagram connect errors are in `facebook-oauth.md`.

Facts checked on `origin/main` (277e351dbb) and the read replica on 2026-11-17. If a file here no
longer matches, fix this file (step 7 of the skill).

## The rule for this topic: read the contract's own rows, then answer once

Five of ten earlier runs posted a wrong line first, and one query would have stopped each: a
campaign-wide workaround before the per-creator route was read; "the removal worked" from an approved
request, not the handle row; a team member's id read as a creator invite; "an ended campaign cannot
take invites" (true for email invites only); a Facebook guess before the missing platform was read.
Run checks 1 and 2 before any reply, and name a platform only after check 2 shows it missing. Use the
read replica (`mcp__cloud-sql-postgres-read-replica__execute_sql`): the dashboard `postgres_query`
refused some of these tables and joins in three runs, and Firestore paths in five. Read code with
`git show origin/main:<path>`. `timeout` does not exist on this Mac.

## How it works

- **Sign first, accounts after.** Every listing signs at apply, and the brand's Accept is the hire
  (`isOpenListing`, `lib/campaign-join/open-listing.ts`). There is no setting to change this. An
  applicant, and a creator who signs a brand's invite, sign with no accounts. The contract waits as
  `status='pending'`, `activation_blocked_by='accounts'` (UI label "Adding accounts",
  `components/campaign-details/contract-lifecycle.ts`) until each required platform that has a
  sign-in has a live account (`resolveAccountsRequirement`, `lib/campaign-join/accounts-gate.ts`,
  #10411, live 2026-11-16).
- **Any one platform or every platform** (checked on origin/main 2026-11-24, `resolveAccountsRequirement`):
  the rule is `every` for each listed sign-in platform whose post target (contract `postsByPlatform`
  over the campaign's) is above 0. `any` applies only when every listed platform asks 0 posts, or the
  campaign was saved with `requirements.accountPlatformsRule: 'any'` (editor offered it 11-21 to 11-23).
  Read the contract's `payment_structure.postsByPlatform` before saying how many accounts it needs
  (spacexsi 11-24: a first draft said "one is enough"; tiktok 2 / instagram 2 needs both). A held
  contract is re-checked only on an account link or handle approval; release old holds with workflow
  `release-accounts-holds.yml` (`gh workflow run ... -f execute=false -f company=<id>`, then `execute=true`).
- **"No option to add Facebook anymore" (plutus, 2026-11-23):** since #11502, under rule `any` the Get
  ready popup (`get-ready.usecase.ts` `shownPlatforms`) lists only linked platforms plus `needed`, so once
  one account is linked the others drop off. PostHog `open_campaign_get_ready_shown.providers` shows it
  per open. The invite page's "Add other handles" still offers every listed platform. A brand that wants
  every account sets Requirements > "Creators need an account on" > Every platform; held creators then
  wait for all of them and the accounts sweep ends the hold on day 7 (`accounts-reminders.usecase.ts`).
- **Live with fewer accounts than listed** (`x ads: prompt for remaining handles`, 11-25): a contract
  went live the second its first (proven) account was approved (`contracts.activated_at` = the
  `handle_requests.reviewed_at` of that account) while the campaign listed two more. A live contract is
  never re-held. Since PR #12209 the web creator campaign popup (Overview) shows "Add your other accounts"
  for listed platforms with no live account, with an Add accounts button, and the Add accounts window
  starts on a missing platform. iOS/Android show nothing. Run `resolveAccountsRequirement` in a
  `scripts/tmp-*.ts` with the contract and campaign fields to see the rule it gets today.
- **Required platforms** are the campaign's `requirements.platforms`, or the contract's own list when
  Customize set `platformsOverride` (`resolveRequirements`, `lib/payment-structure-utils.ts`). A
  creator can add only listed platforms: others fail with "Platform X is not required for this
  campaign" (`lib/api/contracts/accept-helpers.ts`).
- **Campaign added a platform, one creator's pickers still show the old list** (no contact: snapchat/facebook
  missing, 12-04): that contract has `requirements.platformsOverride: true` (replica
  `contracts.requirements->'platformsOverride'`), so `resolveRequirements` uses its own list instead of the union.
  Both the brand handle dropdown and the iOS/web add-account picker read the resolved list. Cause: before #13953
  every Customize / invite-terms save stamped the pin even when platforms were untouched (`buildPerCreatorTerms`
  passed no baseline). `terms_versions.overrides` shows when the pin first appeared. Repair: a `scripts/tmp-*.ts`
  calling `updateContractForCompany(adminCtx, contractId, { platforms: <campaign platforms> })`: equal to the
  campaign set deletes the pin, regenerates the PDF and asks the creator to accept the update. The stored
  `postFrequency` may change to the `postsByPlatform` total; the effective value was already that total
  (`agreement_versions.terms`), so pay does not change.
- **Brand handle adds (Edit handles) and their target** (`resolveHandleAddTargets`,
  `lib/api/campaigns/creators-handles/joined-contracts.ts`): since #11893 a brand add on a SIGNED held
  contract (`brandMayAddHandlesWhilePending`, e.g. `pending`/`accounts` with `inviteAccepted`) is filed and
  approved as a handle request. Unsigned invites and applications awaiting Accept are refused.
- **"Saved a handle but the panel still says No handles yet"** (soundmap: can't add handles, 12-09): the
  creator was removed (contract `expired`, "Creator removed - posts kept for payouts") and signed again.
  Before #15304 the add preferred any joined contract, so it wrote to the EXPIRED one; the editor shows only
  live/pending contracts' handles (`lib/handles/campaign-handle-rows.ts`). Proof: Firestore
  `contractsv2/<old id>.socialProfiles` holds the new handle with a fresh `lastActiveAt`, and the new contract has
  no `handle_requests` row. Repair: `deleteHandle` then `addHandle` as the brand member in a tmp script
  (`~/Documents/cs/sideshift/ops-manifests/soundmap-handles-1209/`).
- **Skip a platform for one creator:** the creator row menu shows Customize on a held contract
  (`isEditableContract`, `lib/contracts/contract-lifecycle.ts`). The sheet "Customize for <name>" has
  "Campaign terms" and "Contract". On Campaign terms, go past Pay, then untick the platform on
  Requirements. A terms save re-checks the hold (`lib/api/contracts/held-release.ts`, #10610, live
  2026-11-17). Removing a platform from the campaign also releases held creators
  (`campaigns-leftovers-update.usecase.ts`), but then nobody can add it.
- **Invite-link sign-ups are decided on Applicants, not Requests** (#10964, live 2026-11-19):
  `Filters → Campaign → Invites → Signed invites` (at the bottom of the Campaign dropdown, not under
  the individual campaign name), or direct URL `/applicants?jobId=invite-link`
  (`components/applicants/applicants-job-picker.tsx:66`, `applicants-view.tsx:300`). Connecting
  OAuth socials in Settings while a signed invite still has `awaitingBrandApproval: true` does not
  attach them or create Requests rows (`attachConnectionToHeldContracts` in
  `lib/campaign-join/attach-account.ts` only attaches to `activationBlockedBy: 'accounts'`). Also note:
  Postgres `contracts.open_application_job_id` is not mirrored (null on open applications too); check
  `job_applications` and Firestore `contractsv2.openApplicationJobId` to separate listing applications
  from invite-link sign-ups. Handles added after the accept go through the campaign's review rule.
  Direct invites (auto-accept on) and handle requests stay in Requests. The creator row's "Review
  request" opens `/applicants?jobId=invite-link` (`campaign-creator-actions.tsx:1098`).
- **The Join row's accounts are a preview, not part of the request.** The Requests tab shows a
  pending join row (`platform` null) with the creator's connected accounts (#10528, #10713). Approving
  it approves the contract only: `approve-core.ts` skips `applyHandleRequestToProfiles` for a join.
  Each account then arrives as its own `handle_requests` row that the brand approves or rejects one by
  one (`juno: approve single accounts`, 2026-11-18: join approved 11-17, typed account rows 9-27 h
  later, each reviewed by a brand member). Before sign-first, the apply itself made one row per
  platform. So "we can only approve or decline the whole bundle" is answered by: accept the join,
  then decide each account. Exception: on OAuth platforms a proven account auto-approves (next line).
  A brand asking to bring back accounts-at-apply for its campaigns: Liam said no on 2026-11-18 (juno
  thread). SideShift pushes creators to link (OAuth) accounts, not typed handle requests: a linked
  account needs no handle request, and tracking survives a handle change. Do not build a per-campaign switch.
- **A proven handle is approved with no brand review** once the brand chose the creator and the
  creator signs in to the account: `reviewed_by` is empty and it is approved in the same second
  (`lib/handle-requests/creator-proven-approval.ts`, #9845).
- **Typed handles after Accept (rule in `createHandleRequest`, `lib/handle-request-utils.ts`):** from
  11-18 (#10483) to 11-20 12:40 ET (#11315), every typed handle of an accepted creator auto-approved.
  Since #11315, typed handles on invite-link sign-ups, accepted applications and live contracts go to
  the brand again. Only proven accounts (OAuth or ad grant) and typed handles on a direct invite the
  brand sent still auto-approve. A typed handle on a direct invite is approved before the background
  existence check runs (`verifyHandleInBackground`), so a handle that does not exist can still pass.
  Answer "is this new" from `git log -L` on that block and the live prod commit (mise, 11-20).
- **`reviewed_by` like `invite_<hash>` is a brand team member's account**, made from a team invite
  (`inviteProvisioningUid`, `lib/api/team/team-invite-claim.ts`). It is not a creator invite.
- **Handle removal.** Approval retires the handle (`retired_at` on `contract_social_profiles`); an
  edit retires the old one (`applyHandleRequestToProfiles`, `lib/handle-requests/approve-core.ts`).
  Before #10602 (2026-11-17) an approved removal changed nothing. Check 4 shows what is still live.
- **Wrong account on a contract.** Live contract: the brand's Edit handles changes the handle or
  platform in place; its delete shows only when the creator has more than one handle
  (`components/campaign-details/handle-editor.tsx:273`). Pending (held) contract: the brand cannot
  edit. A creator `remove` request (`POST /api/internal/creator/my-gigs/handles`) has no contract
  status gate, never auto-approves (`creator-proven-approval.ts` skips `remove`), and its approval
  retires the handle at any status (`approveRemovalCore`, `approve-core.ts`). Only iOS has a remove
  screen (`ManageHandlesCoordinator.swift` mode `.remove`); the web creator modal only adds or
  replaces (`manage-handles-modal.tsx`). Fastest fix: retire the handle for them as a repair. Worked on
  2026-11-17 (`plutus: remove wrong creator account`): a script calls `createHandleRequest({actionType:
  'remove', notifyBrand: false})`, then `approveHandleRequestCore` with the same request fields, with the
  primary PG flags from `repair.md`. Loading the imports took about 10 minutes, so run it in the
  background. The dashboard `postgres_query` refuses `contract_social_profiles`, so check
  `contractsv2/<id>.socialProfiles[].retiredAt` in Firestore instead.
- **Held on `ad_authorization` (partnership ads).** What the app gets: run
  `getCreatorAdAuthorizations(creatorId, {contractId})` in a script, with the iOS header
  `x-sideshift-capabilities: social-oauth-any-provider,ad-authorization-x` and the PG flags from
  `repair.md` (without them the readiness read is refused and `brandReady` comes back false). Which
  row still holds it: `resolveAdAuthorizationGate` (`lib/ads/creator-auth-activation.ts`); TikTok
  counts as done when the connect has `biz.spark.auth`. The creator's iOS build: PostHog
  `execute-sql` on `events` where `distinct_id` = creator id, `properties.$app_version`/`$app_build`.
  On 2026-11-19 (`plutus: remove wrong creator account`), Vercel log search timed out or returned
  `ExceedsBillingLimitError` even for same-day windows. Use the Vercel MCP `get_runtime_logs`
  (project `prj_7XAyuxYeC5acULBSrmnOB5lkd9f5`, team `team_5b6u1x436MeurtU4qBa1Y1lC`, 1-day retention).
- **"Turn on partnership ads" opens an Accounts tab with no ads section (iOS ≤ 2.30):** the section's
  load sat on an empty SwiftUI `Group` and never ran; fixed in mobile PR #400 (ships with the next iOS
  release). Workaround that works now: the creator opens
  `https://app.sideshift.app/ad-authorization/<contractId>` and taps Approve. List the brand's held
  contracts with `activation_blocked_by = 'ad_authorization'` and give one link per creator.
- **Ended and archived campaigns.** An email invite is refused one day after the end date
  (`send-campaign-invite.usecase.ts`). Creating an invite link checks no end date
  (`createCampaignInvite`); redeeming it fails if the link is expired or used up
  (`invite-token-post.usecase.ts`). Accepting a contract on an archived campaign fails: "This campaign
  is no longer available" (`accept.usecase.ts`). Un-archiving restores the contracts the archive ended
  (`expire_reason` "Campaign archived", `lib/api/contracts/campaign-archive.ts`). Since #13100
  (live 2026-12-02), archiving also rejects every pending handle/join request on the campaign
  (`handle_requests.rejection_reason` "Campaign archived", no creator notice), so they leave Requests.
  Un-archiving does not reopen them. Since #13340 (live 2026-12-03) the billing/suspension offboarding and
  archive-all do the same, and the brand archive rejects before its per-contract loop (big archives 504 at 90 s).
  Old backlog cleared 12-02/03 (`~/Documents/cs/sideshift/ops-manifests/reject-archived-pending-requests-*`).
- **Account connect.** The follow-up `/connect/select` adds the account to the campaign it is sent,
  else to the campaign of the same provider's connect that finished in the last 15 minutes
  (`select.usecase.ts`, #10563, live 2026-11-16). A pick of an earlier-connected account with no
  fresh sign-in can still add it to every waiting campaign.

**Which iOS code runs.** The App Store build is not always `main`: check
`curl -s 'https://itunes.apple.com/lookup?bundleId=com.SideShift&country=us'` for the version, then find the
branch whose `Version.xcconfig` has that `MARKETING_VERSION` (2.30 shipped from `creator-release-polish`, PR #359,
while `main` said 2.39). `~/sideshift-mobile`'s working tree can be months old: read with `git show origin/<branch>:<path>`.

## Symptom → cause → proof

| What they report | Cause | Proof |
| --- | --- | --- |
| "Adding accounts", creator says all is done | A required platform has no live profile | Check 2 against the required list in check 1 |
| Brand cannot add or edit a held creator's handles | Edits on `pending` are refused by design; adds on a signed held contract work (#11893); an add that "does nothing" went to an older ended contract (fixed #15304) | Check 1 for every contract of the creator on the campaign, then `socialProfiles` of the ended one |
| Applicant row shows no handle | Sign at apply; accounts come after Accept | Check 5: row with `contract_signed_at` set |
| Creator who was "not hired" has handles | A team member pressed Accept | Check 5 status `Accepted`; check 3 `reviewed_by` |
| Removed handle still tracked, "already on this campaign" | Approved removal not applied (before #10602), or a re-add | Check 4 |
| One connect appears on 3 or 4 campaigns | `/connect/select` sent no campaign | Check 3 by handle: one row per contract, seconds apart, `reviewed_by` empty |
| Brand: creator's profile panel shows no handles or videos, "last payment on X" (kamile, 11-26) | Creator left the campaign (contract expired, `endedBy creator`, `endReason creator_left_fit`); posts kept | Firestore `contractsv2/<id>` endedBy/expiredAt; replica `contract_posts` max(`last_paid_at`), max(`uploaded_at`), count `removed_at` |
| Creator add says "@handle is already on this campaign." but the contract has no such account (kayla: handle already on campaign, 11-29) | Before #12586, `ownContractHandleStatus` (`my-gigs/handles.usecase.ts`) counted an approved `requestedHandles` row with no live profile as on the campaign. A brand delete (`handles-delete.usecase.ts`) splices the profile and leaves that row. Since #12586 the re-add files a request | Firestore `contractsv2/<id>`: approved `requestedHandles` row for platform+handle, no matching `socialProfiles` entry. The screenshot names no platform: compare both arrays per platform before asking |
| Cannot invite a creator to an ended campaign | Email invites stop after the end date | Check 6 |
| Invite link sign step: "The contract document could not be loaded." (canyon: invite contract won't load, 11-23) | `preview-pdf` answers 200 with no URL; the reason is only in its log line `[previewContractPdf] Contract preview is unavailable { reason }`. 11-23: Snapchat in an ad-spend-share rule tripped the Snapchat attribution check (fixed #11831) | `logs_search_webapp` route `/api/contracts/<contractId>` (contract from `contractsv2` where `contractorId` + `programId`); a search by invite token never shows it |
| iOS: contract link in a chat flashes a "Preparing your contract" skeleton and closes, held contract | iOS 2.30 (`creator-release-polish`, not `main`) closes the sign sheet and opens the campaign page on the Home tab without switching tabs (`showGetReady` → `.openCampaignFromActivity`); fixed in mobile #382 | Webapp logs per tap: `GET contracts/{id}` 200, then `GET jobs/{programId}` 404 from the hidden page. Workaround: creator taps the Home tab |

### "Creators are asked for handles before they're accepted" (adworkly, 11-30)

Check how the creator joined before you answer. Creators a brand invited directly are accepted the
moment they sign, so the "Add your accounts" prompt goes to creators who are already hired. Don built it
so because those creators often forget their accounts. Only open-listing applicants wait for the brand's
Accept (`awaitsBrandAcceptance`). An earlier run told Jadon "it doesn't mean they're accepted" without
checking, and Don corrected it in the thread. On iOS 2.30 the prompt does not say this clearly; the next
iOS release fixes that (Don).

### "Most creators can't add their accounts" with no example (adworkly, 11-30)

Vercel log search with a status filter on the handles routes timed out every time. Use PostHog instead:
iOS project 202481 events `social_connection_started/_completed/_failed` (props `platform`,
`error_message`), web project 633691 `open_campaign_account_connect_failed` (`stage`, `error_code`,
`provider`). Filter iOS by `distinct_id` in the brand's applicants (`contracts.contractor_id` via
`campaigns.company_id`); campaign ids are not on the iOS events. On 11-30 almost every failure was
"User cancelled the Authorization" (the creator closed the sign-in), steady for 14 days; 151 of 161 of
one agency's applicants who started TikTok finished it. Compare against the daily trend before calling
it a bug, and ask for one creator plus a screenshot. The `instagram/deauthorize` 500 ("Invalid JWT
Signature") is Meta's server callback, not a creator screen.

### Checks (read replica)

1. The contract, its hold and the required platforms. `contracts.contractor_id` is the creator
   (`creator_id` is empty on most rows). Get the creator id with `find_account`.
   ```sql
   select c.id, c.status, c.activation_blocked_by, c.requirements->'platforms' as contract_platforms,
          ca.requirements->'platforms' as campaign_platforms, ca.status as campaign_status, ca.ends_at
   from contracts c join campaigns ca on ca.id = c.campaign_id
   where c.contractor_id = '<creator id>' and c.campaign_id = '<campaign id>';
   ```
2. The live accounts. Missing = required platforms not in this list.
   ```sql
   select platform, handle, connection_status, oauth_verified_at, retired_at
   from contract_social_profiles where contract_id = '<contract id>' order by created_at;
   ```
3. The requests. In two contracts checked, the row with a null `platform` was the join request (made
   at apply; `reviewed_at` was the Accept time). For one connect on many campaigns, filter by
   `lower(handle) = lower('<handle>')` instead of `contract_id`.
   ```sql
   select campaign_id, platform, handle, action_type, status, requested_at, reviewed_at, reviewed_by
   from handle_requests where contract_id = '<contract id>' order by requested_at;
   ```
4. Approved removals whose handle is still live (last 6 days). Rows after 2026-11-17 mean #10602
   did not cover the case: read them.
   ```sql
   select r.contract_id, r.platform, r.handle, r.reviewed_at from handle_requests r
   where r.action_type = 'remove' and r.status = 'approved' and r.reviewed_at > now() - interval '6 days'
     and exists (select 1 from contract_social_profiles p where p.contract_id = r.contract_id
       and lower(p.platform) = lower(r.platform) and lower(ltrim(p.handle, '@')) = lower(ltrim(r.handle, '@'))
       and p.retired_at is null);
   ```
5. The application. Common statuses: `Waiting Review`, `Viewed`, `Accepted`, `Declined`,
   `Rejected`, `Contacted` (read the row; there are others).
   ```sql
   select job_id, status, applied_at, contract_signed_at, contract_id, last_updated
   from job_applications where creator_id = '<creator id>' order by applied_at desc;
   ```
6. An ended campaign: test `status` and `ends_at`, not `archived_at` alone, and list the contracts.
   ```sql
   select id, status, ends_at, archived_at from campaigns where id = '<campaign id>';
   select id, contractor_id, status, expire_reason from contracts where campaign_id = '<campaign id>';
   ```

### What to reply

- **Held, creator missing a platform:** name it (check 2). The creator connects it from the campaign
  and the contract goes live by itself. Do not offer a brand handle bypass: Liam refused it.
- **Skip a platform:** Customize per creator (steps above). Offer the campaign-wide edit only when
  every creator should skip it, and say it blocks that platform for all.
- **Applicants with no handle:** by design. A brand can message applicants from the Applicants page
  before it accepts.
- **"Not hired" creator has handles:** say who accepted and when (checks 3 and 5). Not a bug.
- **Removal not applied:** if the request is older than 2026-11-17, say it was a bug that is now
  fixed. Do not blame the brand, and do not write "a bug on our side" to a customer.
- **Ended campaign:** the brand restores it (status to active, `changeCampaignStatus`), then makes a
  new single-use invite link for the creator. Before a restore, list the contracts with
  `expire_reason` "Campaign archived" (check 6): the restore reactivates those. Do not promise a
  manual contract or payout: that is a customer-data and money write.
- **Brand asks to "bypass" a creator outside the campaign's countries** (invite modal shows "Outside
  campaign countries", or the creator's verified ID country is not in `requirements.verifiedResidenceTargeting`):
  no code change. Grant a per-creator exception with the staff script, dry run first:
  `npx tsx scripts/set-campaign-residence-exception.ts --company=<id> --campaign=<id> --creator=<uid> --actor=aHvxZwk6eYczQLCfCu5aDms9ysY2 --action=grant --reason="..."`
  then the same with `--execute`. The verified country is `users.withdrawalApprovalCountry`; pick the
  account with `withdrawalApprovalProfileStatus` approved when two users share a name. The invite
  modal then shows "Manually approved", and the send (`send-campaign-invite`, `create-batch`) and the
  creator's accept modal honor it. It is per campaign: a wrong campaign id was an earlier mistake here.
  When the creator is already on the campaign, `--contract=<contract id>` alone resolves company, campaign
  and creator (find it with `contracts.contractor_name ilike` on the brand's `company_id`; `find_account`
  by a creator's name returns nothing). Proof it took: `evaluateCampaignResidenceEligibility` returns
  `bypassed: true` (dealseek: kyc bypass camila, 11-25).
  Creator not on the campaign yet and the brand sends only a profile screenshot: find the uid by handle in
  `handle_requests.person_id` (`handle ilike`) or `creator_social_oauth_accounts.username`; `social_accounts` and
  `contract_social_profiles` held nothing for it (appscale: brazil creator exception, 11-28).

## Join requests in Messages (elevenlabs: handle approval missing in chat, 2026-11-19)

- Since #10036 (11-13) a creator can accept before adding accounts. That writes a `handle_requests` row with `platform`/`handle` null: a join request. The chat profile panel on the right shows it as a "Join request" card with Approve/Reject while `status='pending'` (`dm-creator-context.usecase.ts`). No card means nothing is pending: check `handle_requests.reviewed_at` against the screenshot time.
- The header's "Handles Awaiting Review" was cached per page and did not clear after an approval until reload. Fixed in #11102: `use-creator-status.ts` re-reads on the `refreshPendingRequests` window event. Sidekick decisions still fire no such event, and the inbox rail dot refreshes only every 2 min or on focus.
- `reviewed_by` = `invite_<40 hex>` is a team member uid from `team-invite-claim.ts`, not a campaign invite.

## "Can we stop non-US creators before they post?" (melaxin, 2026-11-20)

- Answer: campaign setting "Require a verified country" (`components/campaigns/wizard/residence-requirement-field.tsx`). When it is on, apply (`creator-apply.usecase.ts:117`), invite accept (`accept-invite.usecase.ts:442`) and brand add (`contracts/create-batch.usecase.ts:740`) refuse a creator whose Whop KYC is not verified in a listed country.
- State per campaign: Firestore `programs/<campaignId>.requirements.verifiedResidenceCountries` (empty or absent = off). Read it with `select_fields: ["requirements"]`. A dotted `requirements.verifiedResidenceCountries` select silently returns nothing, which looked like "off" and led to a wrong reply and a correction.
- Turning it on for a live campaign: the campaign page then shows a country verification banner with "Review creators" (`campaigns/[id]/page.tsx:3826`, shown whenever the requirement is on). It lists current creators by verified-country status. Existing contracts stay as they are (`docs/features/campaign-country-requests.md`). The automatic verify request to existing creators needs `CAMPAIGN_COUNTRY_REQUESTS_ENABLED=1`, which was not set on production `sideshift-web` on 2026-11-20 (`vercel env ls production --project sideshift-web --cwd /tmp`).
- Stay on the channel's account. Several companies can share a brand name (one per agency, plus SideShift's managed one), and each is a separate customer. Find the channel's account by team membership (`users/<companyId>/members` holds the reporter's email), then query by that `company_id` only, never by `company_name`. `campaign_manager_campaigns` misses some campaigns: list the account's campaigns from Postgres `campaigns` where `company_id` = the account, and confirm a "done" with `updated_at` there. Never post another same-named account's campaigns, settings or creators in the channel (melaxin 11-20: a run did, and Liam had the posts removed).
- Turn the country gate on from a script (melaxin, 2026-11-20): in a fresh origin/main worktree, call `updateCampaign` (`lib/api/campaigns/campaigns-leftovers-update.usecase.ts`) with ctx `{mode:'admin', userId:<staff uid>, companyId}` and input `{companyId, requirements:{verifiedResidenceCountries:['US'], verifiedResidenceTargeting:{mode:'include',includedCountries:['US'],excludedCountries:[]}}}`, run with `PG_ALLOW_PRODUCTION=1 npx tsx --conditions=react-server --env-file=.env.local`. It returned `updateKind:null` and empty `regenerate`: residence fields are non-material (`lib/campaign-change-summary.ts` NON_MATERIAL_REQUIREMENT_FIELDS), so no contract regenerates and no creator is asked to re-accept. The main checkout was 2,888 commits behind: use a worktree.

## A brand asks to remove (kick) a creator from its roster

Proved 2026-11-19 and 2026-11-23 (`afina: remove creator`). Do it the way the brand's own Remove
button does: a throwaway `scripts/tmp-*.ts` in a `sideshift-setup` worktree that calls
`removeCreatorFromCompanyCampaigns` (`lib/api/creators/creators-remove.usecase.ts`) with a payload for
the company owner uid (`users/<companyId>`), `mode: 'keepPosts'`, `endReason: 'creator_content_issue'`
(for quality or missed-deadline kicks). Import `db` from `@/utils/firebase/admin`. Run with
`env PG_ALLOW_PRODUCTION=1 npx tsx --conditions=react-server --env-file=.env.local <script>` without
`--apply` first (prints the creator's active campaigns), then with it. Check on the replica: the
`contracts` row is `expired`, `ended_by company`, `expire_reason` "Creator removed - posts kept for
payouts", its `contract_posts` stay. The creator gets one summary DM. Delete the script after.

## A creator on the campaign is missing from its group chat (openart: creator missing from program chat, 2026-11-25)

- The chat room is `chat.conversations` with `kind='program'` (title = campaign name). A creator's row is in `chat.conversation_memberships` joined through `chat.principals.source_principal_id` = creator uid. Note: `membership_id` differs from `principal_id`. The grant is `chat.membership_grants` with `source_type='program_entitlement'`, `source_id` like `24:program-participation-v120:<campaignId>28:<creatorUid>`. Who removed it: `chat.conversation_events` with `aggregate_id` = membership id (`actor_principal_id` null = the system).
- A chat grant needs BOTH an active contract AND the creator on Firestore `programs/<id>.creators.approved` (`addCreatorToCampaignChannelTargets` → `creatorHasCurrentCampaignContract`). Compare `contractsv2` where `programId` + `status=='active'` with that list: the creator with an active contract but not on the list is the stuck one.
- Cause seen: a direct invite that activates with no handle (paid-ads campaign, `requirements.platforms: []`) never wrote the roster in `accept.usecase.ts`. Fixed in #12231. A creator who left (`endReason creator_left_fit`) and was re-invited before that stays out.
- Repair: a throwaway script in a `sideshift-setup` worktree calls `addApprovedCreatorToRoster` (`lib/campaigns/campaign-roster.server.ts`), then `addCreatorToCampaignGroupChat` (`lib/campaigns/group-chat-utils.ts`; it re-activates a membership the system removed). Run with `PG_ALLOW_PRODUCTION=1 CHAT_CONVERSATION_HMAC_KEY="$(gcloud secrets versions access latest --secret=msg-prod-conversation-hmac --project=sideshift-d84ee)" CHAT_CONVERSATION_HMAC_KEY_VERSION=1 CHAT_ENVIRONMENT=prod NODE_OPTIONS=--conditions=sideshift-src npx tsx --env-file=.env.local <script>`. Without `PG_ALLOW_PRODUCTION=1` the mirrored roster write refuses and nothing is written. Check: membership `state='active'` on the replica. The nightly reconcile cron runs with `allowReactivation: false`, so it never brings back a removed member.

## "The eligible countries list doesn't open" (creators: eligible countries won't open, 2026-12-01)

- Download and tile the reporter's videos first (`ffmpeg -i x.mov -vf "fps=1,scale=500:-1,tile=4x2" -frames:v 1 t.png`): they show which element the creator clicks.
- The Explore card line "Verified country required · N eligible countries" (`components/jobs/gig-card.tsx`) is static text; clicking it only opens the job window.
- In the job window (`components/modals/job-detail-modal.tsx`), the apply bar lists countries only to a creator who must verify. Since #13031 an "Eligible countries" card under "What you'll do" (`GigEligibleCountries`, folded `<details>` past 3 countries) shows to eligible or bypassed creators and to a brand's listing preview. The public `/jobs/<id>` page shows the same card to an eligible creator.
- To see the eligible view on prod as the unverified test creator, navigate with an initScript that patches `fetch` for `/api/internal/creator/residence` to `residenceBypassed: true`. Job ids come from the Explore feed: `/jobs/<campaignId>` is often "Job Not Found".

## Discover "Invite" fails: "fixedAmount and cpmRate must be positive numbers for mixed payment type" (getmypermit, 2026-12-02)

An invite whose campaign has no open public listing creates or reposts a hidden invite-only job
(`lib/api/recruit/invite-campaigns.usecase.ts` `resolveCampaignInviteJob` -> `upsertJob`), so it runs the job pay
validator (`lib/api/jobs/schema.ts` `validateJobUpsert`). The job's `cpmRate` came from the TOP tier by `minViews`; a
campaign whose top tier is a $0 cap (e.g. 1M+ views = $0) got `cpmRate ''` and every invite 400'd. Fixed in #13101
(`headlineTierCpm` in `components/campaigns/wizard/form-to-backend.ts` skips $0 tiers). Check first:
`campaigns.payment_structure->'tiers'` for the campaign, and whether its public job (`jobs` where `programId`) has expired.
Same text for `perPostRate` means a per-post hybrid with a missing base.

## A creator says submissions appeared that she never made

Check `account_switch_events` (replica) for `account_user_id = <creator uid>` first. A `started` row names the SideShift operator (`operator_email`) who switched into the account from the app; `action` rows list every request made in that session (`path` /api/video-submissions/complete, /resubmit). Office IP 38.104.167.241. In iOS PostHog (202481), a second `$device_model` on the account at that IP, next to her own device in another city, is the same session. Proved on weeve: unknown screen recordings (12-02).

## Brand sees tracking, creator app shows "No posts yet" (made this: creator sees no tracking, 12-04)

The brand "attached" her handles as placeholder contracts: `contractsv2.isGhostHandle: true` with `contractorId` = her uid. They track posts for the brand and pay nobody. The creator app skips them (`my-gigs/campaigns.usecase.ts` and `listSiblingContracts` in `my-gigs/data.ts` filter `isGhostHandle`), so it shows her own contract, held `activation_blocked_by='accounts'`, with no posts. Check: in `contract_social_profiles` join `contracts` on `contractor_id`, active contracts with posts and no grant, then Firestore `isGhostHandle` on them, then `handle_requests where contract_id=<her contract>`. Signed-in requests (`oauth_account_id` set) can still sit `pending`: on a campaign type that verifies accounts with the "verified accounts need approval" setting on (`brandReviewsProvenAccounts`, `lib/campaign-join/accounts-gate.ts`), the brand approves them in Requests. After approval her contract goes live and the placeholders end (`lib/api/contracts/placeholder-handover.ts`). Posts stay on the placeholder unless the brand uses "Convert ghost to creator". The creator `contract_posts` table holds posts per contract (`posts` has no contract_id).
Follow-up (same job): after the brand approves, the placeholders expire, but her contract stays `pending` / `activation_blocked_by='accounts'` while `contractsv2.requirements.platforms` still lists a platform with sign-in (here facebook). The leaderboard lists only `status='active'` contracts (`my-gigs/leaderboard.sql.ts`), so "I don't see myself in the ranking" means it is still held. Facebook tries that never return show in `logs_search_webapp` (creator id as text) as `client_returned_without_connecting` / `returned_from_popup_without_authorizing`: she closed Meta's window.

## Creator signed an invite on iOS 2.30, sees "Signed, waiting on the brand", and brand sees no approve button (story-tale-sideshift: signed creator waiting on accounts, 12-14)

- Check `contracts.status`, `activation_blocked_by`, `awaiting_brand_approval`, `invite_accepted` and Firestore `contractsv2/<id>.inviteLinkAutoAccept`. On an auto-accepted invite link (`inviteLinkAutoAccept: true`, `activation_blocked_by = 'accounts'`, `awaiting_brand_approval` null), the creator is ALREADY accepted and waiting to connect their required accounts — there is nothing for the brand to approve yet.
- **iOS 2.30 bug (`origin/creator-release-polish`):** after signing with `acceptWithoutHandles: true`, `AcceptContractCoordinator.swift:1737` re-reads via `ContractsService.getCampaignInviteContract(id:)`. Even though `GET /api/internal/creator/campaign-invites/[contractId]` returns `invite.contract.activationBlockedBy`, `ContractsService.swift` never decoded or mapped `activationBlockedBy`, so `fresh.isHeldForCreator` was always `false` and iOS 2.30 showed `"Signed, waiting on the brand"` instead of opening account setup. Fixed for the next iOS release in `SideShiftApp/sideshift-mobile#550` (and 2.31+ also reads `result.isHeldForCreator` directly from the accept response). **Server-side fix for live iOS `<= 2.30` (12-15, `SideShiftApp/sideshift-monorepo#16881`):** `POST /api/internal/creator/contracts/[id]/accept` (`lib/api/contracts/accept.usecase.ts`, `accept-application.ts`, `accept-helpers.ts`, `client-capabilities.ts`) reads `X-SideShift-App-Version` and returns `status: 'active'` + `handlesNeedApproval: false` in the HTTP response (keeping persisted DB `status: 'pending'` + `activationBlockedBy` intact) for `ios` `< 2.31` on creator-held `acceptWithoutHandles: true` accepts/replays/retries, routing iOS 2.30 to `"You're in"` (`Find it on Home`) instead of `"Signed, waiting on the brand"`.
- **Immediate creator action for anyone who already signed before #16881:** close the finish screen and open the **Home** tab (`GET /api/internal/creator/my-gigs/get-ready`, `MyJobsCoordinator.swift:396` auto-shows Get ready) or `app.sideshift.app/my-campaigns` on web — the campaign card is already there with "Add an account to start". Once they connect their accounts, any handle requests needing review appear in Requests.
- **Web `/creators` label:** before `SideShiftApp/sideshift-monorepo#16103` (12-14), the company Creators page flattened every `status='pending'` row to `Invited` (`lib/creators/roster-status-label.ts`). Since #16103, `/creators` and CSV export project `contracts.activation_blocked_by` via `activationHoldLabel` (`Adding accounts`, `Waiting on ads access`, `Awaiting signature`), matching the campaign Creators tab.
- **Web `/messages` header and contract history label (`sideshift-tapcook: chat status contract sent`, 12-14):** before `SideShiftApp/sideshift-monorepo#16184` (12-14), `/api/contracts/history` (`lib/api/contracts/history-helpers.ts`) and `/api/contracts/creator-statuses` (`lib/api/contracts/creator-statuses.data.ts`) omitted `activationBlockedBy`, so `ChatHeader` showed `Contract Sent` (making brands think the creator had not approved the contract) and `ChatContractHistoryDialog` / `ContractDetailModal` showed `Invited` for signed contracts held on `accounts` / `ad_authorization` / `signature`. Since #16184, those surfaces display `activationHoldLabel` (`Adding accounts`, `Waiting on ads access`, `Awaiting signature`) with a `title` tooltip. Also note: a creator whose open-listing join request was rejected on Requests can still connect accounts beforehand via `linkAccountBeforeAcceptance` (`lib/handle-requests/approve-core.ts`), leaving `socialProfiles` populated on a `status='pending', awaiting_brand_approval=true` contract while `job_applications.status='Waiting Review'` stays open on Applicants (`settleOpenApplication` reopens the rejected join request when the brand clicks Accept).

## Creator says "I log in to add my TikTok/IG and it doesn't appear in my list to select from" (`dm: tiktok ig add accounts`, 12-15)

- Check `contract_social_profiles` for the contract in the creator's screen recording and `creator_social_oauth_accounts` joined to `creator_social_oauth_grants`: `ManageHandlesModal` (`components/modals/manage-handles-modal.tsx`) passes active contract handles in `excludeUsernames` to `CreatorSocialOauthAccountRow`, hiding any account already on that campaign from the picker.
- Before `SideShiftApp/sideshift-monorepo#16890` (12-15), `CreatorSocialOauthAccountRow` only displayed `'Your accounts are already on this campaign'` when `allExcluded` (`accounts.length === 0`), so multi-account creators who connected an already-linked handle saw zero feedback. Since #16890, `useCreatorSocialOauth` tracks `lastConnectedFor(provider)` and shows `@<handle> is already on this campaign` above the remaining chips, and shares one in-flight `/api/internal/creator/social-oauth/connect/complete` call per `${state}:${code}` across sibling hooks (which previously caused concurrent mobile redirect hooks to hit TikTok `provider_40131` code-reuse 500s).
- If the creator also asks why their first posts didn't track after connecting, check `campaigns.payment_structure->'warmupPosts'` and `warmupPostsSince` plus BigQuery `lake_raw.scrape_capture_files` (`dt`, `subject_ref`): `warmupPostIds` (`services/scrape-contracts/src/pipeline/process-contract.ts`) skips the first N posts per platform before saving, so both `contract_posts` and `contract_excluded_posts` stay empty until post N+1.

## Same creator twice on Payouts after reopening an invite link (product-bugs: duplicate contracts from reopened invite, 12-16)
Check the campaign's `ends_at` first. Once today (UTC) is past it, the scraper sets EVERY contract on the campaign to
`expired` with no `expire_reason` (`last_writer_kind='scraper'`), unsigned invites and accounts holds included
(`packages/campaign-eligibility/src/contract.ts` status sync). Payouts lists `status in ('active','expired')`
(`lib/api/payouts/contracts-list.data.ts`), so these never-started rows show as "Waiting for first post". Before PR #17565
the invite link (`runContractCreateTransaction`, `lib/api/campaigns/tail/data.ts`) did not reuse an expired row and made a
new contract on every visit. Proof query: `contracts` by `campaign_id` + `contractor_id` → two rows, same
`programInviteToken`, both expired, `activated_at`/`accepted_at` null. Repair: cancel the newer copy (`endedBy admin`,
`endReason admin_correction`) through `contractsRepo.update` with a dry-run script; keep the one with more progress.
Related, unfixed: when the brand later moves the end date out, the same status sync flips these never-started rows to
`active` (8 such rows found 12-16, e.g. unsigned invites now active).

## Creator cannot enter an Instagram/TikTok handle manually in Add Accounts (`dm: manual handle entry hidden`, 12-18)
Check `creator_social_oauth_accounts` (joined via `creator_social_oauth_grants`) and `creator_social_oauth_states` (`consumed_at is null` in the last 24h for active contracts, per `LIVE_CONTRACT_SIGN_IN_WINDOW_MS` in `lib/campaign-join/sign-in-fallback.ts`). Before PR #18806, `ManageHandlesModal` (`components/modals/manage-handles-modal.tsx`) auto-filled any saved connected account not on the campaign into `row.oauthAccountId` and gated `offersTypedFallback` on `!oauthAccountId`, so "Enter handle manually" stayed hidden even after `GET /api/internal/creator/my-gigs/handles?contractId=` unlocked `typedFallback`. Since #18806, an active contract (or a waiting contract with a recorded `lastFailureReason`) renders one "Enter handle manually" button per platform even when another connected account auto-fills the row, and explicit-selection providers (TikTok `tt4b_accounts`) skip auto-spawning a duplicate row while that platform is in manual mode.
