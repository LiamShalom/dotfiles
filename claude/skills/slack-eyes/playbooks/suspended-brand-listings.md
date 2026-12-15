# Suspended brand listings, campaigns, and contracts

Use when: a teammate or creator reports that a suspended brand (or a client of a suspended agency)
still has an open job listing on Discover/search/share links, still has an active campaign or active/pending
creator contracts, or creators are still submitting videos or accepting invites for a suspended brand.

Facts below were checked on `origin/main` and the Postgres read replica on 2026-12-15. Code moves: if a
file or line here no longer matches, fix this file (step 7 of the skill).

## How suspension works

- **Suspension is reversible by default.** `suspendAccountSuspensionCompany` (`lib/admin-account-suspensions.ts`)
  keeps `endCampaigns` opt-in (`false` by default) because roughly 60% of suspended companies are later
  reinstated and `offboardChurnedBrand` is irreversible.
- **Listings close automatically only for `category: 'fraud'`.** `closeListingsForFraud` calls
  `archiveCompanyListings(companyId)` only when `asAccountSuspensionCategory(params.category) === 'fraud'`
  (`lib/admin-account-suspensions.ts:498-501`). Non-fraud suspensions (`conduct_other`, `auto_blocked_content`,
  or legacy suspensions without a category) intentionally leave job docs open in storage, while read paths
  hide them:
  - Feed materialization (`lib/jobs/feed/materializer.ts:265-269`) sets `feedVisible` false when
    `companySummary?.accountSuspended === true`.
  - Public job detail (`lib/api/jobs/public-detail.usecase.ts`) checks `isAccountSuspendedDoc` on both
    the company and its `parentCompanyId`.
  - Application video upload prep (`lib/api/applicants/application-uploads.usecase.ts`) refuses suspended
    brands via `isCompanySuspendedForCreator`.
- **Parent agency inheritance.** `fetchCompanySummaries` (`lib/company-summaries.ts:204`) marks
  `accountSuspended: true` when either the company doc or its `parentCompanyId` doc is suspended
  (`isAccountSuspendedDoc(data) || isAccountSuspendedDoc(parentData)`). Note that summaries are cached
  in memory per instance for up to 10 minutes (`CACHE_TTL_MS = 10 * 60 * 1000`); `clearCompanySummaryCache()`
  clears only the instance that handled the suspension write.
- **Creator submission and contract-accept guards (PR #16997, merged 2026-12-15).** Shared helpers in
  `lib/api/video-submissions/contract-admission.ts` (`isCompanySuspendedForCreator`,
  `getSuspendedCompanyIdsForCreator`, `assertCompanyNotSuspendedForSubmission`) enforce suspension before
  any write on:
  - Video submissions (`prepare-upload`, `complete`, `resubmit`, `link`), AI precheck (`startAiPrecheck`
    and `app/api/video-submissions/precheck/route.ts` `timedDeps`), legacy `internal-creator/submissions/create`,
    content submissions (`create`, `addVersion`, `sendDraft`), script submissions (`create`, `submit`),
    and creator posting (`createPost`, `editPost` before best-time draws or submission video copies).
  - Creator submission campaign picker (`GET /api/video-submissions/available-programs`) hides suspended
    brands and clients of suspended agencies.
  - Contract acceptance (`lib/api/contracts/accept.usecase.ts`) refuses `status === 'pending'` contracts
    before `applyDirectInviteTags` or transaction writes with iOS-safe code `NOT_PENDING`, while preserving
    active convergence replays, active amendments, and ended-campaign signature completions.
  - **Worker-only post-publish registration is deliberately exempt.** `registerPublishedCampaignPost`
    (`lib/api/video-submissions/register-published-post.ts`) is called only by `publish-target.ts` after
    a scheduled post is already live on the platform; refusing there would drop an already-live post into
    `not_registered` if a brand is temporarily suspended and later reinstated.

## Symptom → cause → proof

| Symptom | Cause | How to prove it |
| --- | --- | --- |
| Suspended fraud/scam brand still has an active campaign and active/pending contracts weeks later | Suspended with `endCampaigns: false` (for example the 2026-11-12 trust-and-safety sweep), and accounts on `$0` free plans never enter billing dunning so churn offboarding never runs | Check `companies` + `campaigns` + `contracts` + `wallet_ledger` (check 1 & 2) and Firestore `users/<companyId>` `accountSuspension` metadata |
| Suspended non-fraud brand still shows `posting_status = 'completed'` job rows in Postgres/Firestore | Non-fraud suspensions skip `archiveCompanyListings`; listings are hidden on read paths (`materializer.ts`, `public-detail.usecase.ts`) so reinstating restores them | Query `companies` + `jobs` (check 3) and test public job detail / creator feed visibility rather than assuming the raw `jobs` row is exposed |
| Creators still upload submissions or accept pending invites for a suspended brand | Before PR #16997 (2026-12-15), submission and accept endpoints checked only contract/campaign status. After PR #16997, check whether the route wrapper dropped `isCompanySuspended` or whether a warm instance held a cached company summary (<10 min) | Check `video_submissions` / `contracts` timestamps against `suspendedAt` (check 4) and verify `fetchCompanySummaries` / route `deps` wiring |

## Checks (read replica: `execute_sql` + Firestore `get_document`)

1. **Company suspension state and offboard status** (note exact column names: `companies.name`,
   `companies.is_test`, `companies.account_suspended`, `companies.offboarded_at` — there is no
   `company_name`, `is_test_account`, or `suspended_at` column on `companies`):
   ```sql
   SELECT id, name, account_suspended, offboarded_at, is_test
   FROM companies
   WHERE id = '<companyId>';
   ```
   Read `users/<companyId>` in Firestore (`get_document`) for the full `accountSuspension` object
   (`category`, `reasonCode`, `suspendedAt`, `suspendedBy`, `internalNotes`) and `parentCompanyId`.

2. **Open campaigns, open contracts, and money history** (distinguish zero-ledger scam/fraud accounts
   from real paying brands before deciding whether to irreversibly offboard):
   ```sql
   SELECT
     (SELECT COUNT(*) FROM campaigns WHERE company_id = '<companyId>' AND status = 'active') AS active_campaigns,
     (SELECT COUNT(*) FROM contracts WHERE company_id = '<companyId>' AND status = 'active') AS active_contracts,
     (SELECT COUNT(*) FROM contracts WHERE company_id = '<companyId>' AND status = 'pending') AS pending_contracts,
     (SELECT COUNT(*) FROM wallet_ledger WHERE company_id = '<companyId>') AS ledger_rows;
   ```

3. **Same-state sweep across all currently suspended non-test companies:**
   ```sql
   SELECT
     c.id,
     c.name,
     c.offboarded_at,
     COUNT(DISTINCT camp.id) FILTER (WHERE camp.status = 'active') AS active_campaigns,
     COUNT(DISTINCT ct.id) FILTER (WHERE ct.status = 'active') AS active_contracts,
     COUNT(DISTINCT ct.id) FILTER (WHERE ct.status = 'pending') AS pending_contracts,
     (SELECT COUNT(*) FROM wallet_ledger wl WHERE wl.company_id = c.id) AS ledger_rows
   FROM companies c
   LEFT JOIN campaigns camp ON camp.company_id = c.id
   LEFT JOIN contracts ct ON ct.company_id = c.id
   WHERE c.account_suspended = true
     AND COALESCE(c.is_test, false) = false
   GROUP BY c.id, c.name, c.offboarded_at
   HAVING COUNT(DISTINCT camp.id) FILTER (WHERE camp.status = 'active') > 0
       OR COUNT(DISTINCT ct.id) FILTER (WHERE ct.status = 'active') > 0
       OR COUNT(DISTINCT ct.id) FILTER (WHERE ct.status = 'pending') > 0
   ORDER BY pending_contracts DESC, active_contracts DESC;
   ```
   For open job listings on suspended brands:
   ```sql
   SELECT c.id, c.name, j.id AS job_id, j.posting_status
   FROM companies c
   JOIN jobs j ON j.company_id = c.id
   WHERE c.account_suspended = true
     AND COALESCE(c.is_test, false) = false
     AND j.posting_status = 'completed';
   ```

4. **Check whether creators were actively harmed after suspension:**
   ```sql
   SELECT COUNT(*) AS post_suspension_submissions, MAX(created_at) AS latest_at
   FROM video_submissions
   WHERE company_id = '<companyId>'
     AND created_at > '<suspendedAt>';
   ```

## Repair rules and pitfalls

- **Only irreversibly offboard confirmed permanent/fraud zero-ledger accounts.** Temporary conduct
  suspensions or brands with wallet history must stay reversible — code guards now protect creators
  from submitting or accepting invites while the suspension stands.
- **Scale trap in `offboardChurnedBrand`.** `rejectPendingRequestsOnArchivedCampaign` inside
  `offboardChurnedBrand` declines pending join contracts sequentially (~4s/contract), which takes
  nearly an hour for a single company with 800+ pending contracts. For large batches, write a manifest
  first, then wind down via the same sanctioned repo calls (`runAfterNativeProgramArchiveBarrier` +
  `campaignsDomainRepo.archiveCampaign`, `archiveCampaignListings`, `campaignsDomainRepo.rejectPendingHandleRequest`
  in chunks, `contractsDomainRepo.endContractOnBrandChurn` with bounded concurrency,
  `companiesDomainRepo.markOffboarded`, and `createNotificationsBatch` for active creators).
- **Local prod-write script auth.** Unset stale `GOOGLE_SERVICE_ACCOUNT_JSON` / `CLOUD_SQL_SERVICE_ACCOUNT_JSON`
  from `.env.local` and use ADC (`GOOGLE_APPLICATION_CREDENTIALS=~/.config/gcloud/application_default_credentials.json`).
  If the Cloud SQL JS connector hits its 8s cold-connect timeout, start a temporary IAM
  `cloud-sql-proxy --auto-iam-authn sideshift-d84ee:us-east4:sideshift-sql-east4 --port 5433`, point
  `DATABASE_URL` at `127.0.0.1:5433` with `CLOUD_SQL_INSTANCE_CONNECTION_NAME=`, and kill the proxy
  immediately after verification.
- **Code-edit traps in this area:**
  - Editing `lib/jobs/feed/materializer.ts` requires updating `cones.jobs.readPathHash` in
    `lib/repos/read-check.config.json`.
  - Adding a `companyReads.getCompany` call in a display path requires registering it in `DISPLAY_READS`
    in `__tests__/companies-read/users-reads-write-basis-gate.test.ts`.
  - In `lib/api/contracts/accept.usecase.ts`, never add `isCompanySuspended` to `ContractsData`
    (`accept.caller.test.ts` proxies and snapshots `ContractsData` calls); keep it on `ContractsAcceptDeps`
    and check it before `ports.applyDirectInviteTags`.
  - Always check custom route wrappers like `app/api/video-submissions/precheck/route.ts` (`timedDeps`)
    so they do not drop `isCompanySuspended` when constructing deps.
  - Keep plain-English creator refusal messages free of `"invalid"`, `"required"`, and `"_"` (the iOS
    app replaces messages containing them).

## What to reply

- **Fraud/sweep account wound down + guards live:** state how many campaigns/contracts were archived
  and cleared (including any same-state sweep accounts fixed in the same pass) and confirm whether
  creator submissions and contract accepts are blocked in production (only after `node scripts/prod-live.mjs <pr> --wait` prints `LIVE`).
- **Temporary/non-fraud suspension still showing open rows in DB:** explain that non-fraud suspensions
  intentionally skip irreversible offboarding/archiving so reinstating works cleanly, while creator
  listings, submissions, prechecks, posting, and new contract accepts are blocked while suspended.
