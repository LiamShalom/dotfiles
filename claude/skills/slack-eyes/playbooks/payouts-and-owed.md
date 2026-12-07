# Payouts and owed amounts

Use when: a creator or brand says an owed or earnings amount dropped or shows $0, a payout is stuck, failed
or "under review", a payout modal shows an error, videos are pending review or payment, a creator will not
do KYC or ID checks, a brand asks to cancel or fund a top-up (ACH, card, crypto, escrow), or a brand asks to
archive campaigns that still owe money. The proof is often only in a screenshot, so read the files first.

Facts below were checked on `origin/main` and the read replica on 2026-11-17. If a file or column no longer
matches, fix this file (step 7 of the skill).

## The rule for this topic: start from the contract, prove from the ledger, then reply once

Twelve runs on 11-16 and 11-17 lost time on the same four things. Do not repeat them.
1. Find the contract first (check 1). Every owed, stuck and pending question is a read of that contract's
   ledger rows, payout lines and posts. Do not read code before you have the contract.
2. Code search: use `git grep -n <x> origin/main -- <paths>`. In many of the 11-16/17 runs `rg` was "command not found",
   `timeout` does not exist on this Mac, and repo-wide `grep -r` hit the 120 s limit. The local checkout is old (2,307 commits behind `origin/main` on 11-17): never read it.
3. Check the setting before you say what a click does. Hearing buddy: the first reply said an approval
   sends the money. The campaign had "Pay creators automatically" off, so a correction followed.
4. Do not call a number wrong before you split it by paid and unpaid posts. Both eco gpt runs found the
   amount correct: 16 posts were already paid by an earlier payout, and days with no posts explained the rest.

A money write goes to Liam (`needs_liam`): void a top-up, release a held transfer, skip cycles, archive a
campaign that owes. Prepare it, dry-run it, then hold. Do not promise the outcome in the thread.

## How it works

- **Owed in the creator app** is the server's `cycleEarnings` (`lib/creator/my-gigs-cycle-info.ts`,
  `resolveCycleEarningsCents`). On a posts-based price it is the full cycle price x delivered / required.
  The calculator (`lib/payouts/cycle-calculator.ts`) then subtracts what existing payout lines already paid.
- **Payout lines** (`payout_line_items`, one row per paid post and component) are the record of what was
  paid. A post with a line is paid. Owed falls when a payout writes lines, when posts are removed or
  excluded (`contract_posts.removed_at`, `payout_line_items.crosspost_excluded`, `platform_excluded`,
  `over_max_posts`), or when the cycle rolls over.
- **The money record** is `wallet_ledger` (`wallet_id` is the brand's company id). `reason` is the kind:
  `contract_payout`, `one_time_payout`, `quick_pay`, `wallet_topup`, `escrow_deposit`, `embed_transfer`.
  A custom payout has `is_custom_payout` and `payment_breakdown->>'baseBeforeOverrideCents'`, the amount the
  calculator wanted before the brand typed a different one.
- **Paying does not need KYC.** In the last 30 days, over 4,000 completed `contract_payout` rows went to
  creators with no KYC profile or an unverified one (join `wallet_ledger` to `contracts.contractor_id` and
  `account_kyc_profiles.person_id`). KYC gates only the creator's withdrawal: `account_kyc_profiles` and
  `lib/api/whop/user/user-verification.ts` (`evaluateWithdrawalGate`, which reads the profile address
  country, not the ID country). The US form asks for an SSN (`components/kyc/verification-about-step.tsx`).
  The banner title "Pending approval" shows when the identity check is in manual review
  (`components/kyc/verification-action-banner.tsx`).
- **"Pay creators automatically"** is `campaigns.setting_pay_on_approval` (stored as `settings.payOnApproval`).
  On: an approved video queues a row in `approval_payments` and a cron pays it
  (`lib/api/approval-payments/run.usecase.ts`). Off: the brand approves, then pays from its payouts page.
  Only paid-ads campaigns can use it (`lib/payouts/pay-on-approval.ts`, `automaticPayEligibility`).
- **Archive guard.** Archiving blocks while creators are owed (`campaigns-leftovers-mutate.usecase.ts`,
  `lib/payouts/campaign-outstanding-payouts.ts`). The company flag `archive_with_outstanding_balances`
  (`lib/flags/registry.ts`) bypasses it. Archiving does not forgive the balance.
- **Whop top-ups.** Our app has no code that voids a Whop payment (it voids only Whop invoices, in
  `lib/api/invoices/invoices-public.ports.ts`). The `payment.voided` webhook only marks
  the ledger row voided (`dispatch.payment-lifecycle.usecase.ts`).
- **Connect transfers** (`reason='embed_transfer'`): `DELETE /api/embed/transfers/{id}` cancels only an
  unsettled one. A transfer that was submitted and parked is released by staff with
  `release_verified_provider_absence` (`POST /api/admin/embed-withdrawal-transfer-operations/{id}`, admin
  password). The rule: provider search found nothing, and the submission is over 72 h old
  (`lib/embed/withdrawal-transfer-resolution.ts`).

- **Brand-excluded videos** live in `contract_excluded_posts` (`reason` `video-exclusion` = the brand clicked exclude; `cycle-skip` = a skipped cycle). They get no `payout_line_items`, so a 0-cent line search misses them. Price one by `posts.window_eligible_views` x the contract CPM. Before you call a post "over the daily cap", search the brand's other threads for an answer already given: the olive Nov 18 thread counted days in Pacific time (8 of 11 not over), and an Eastern-time recount in the 11-30 run contradicted it and needed a correction.


## Symptom -> cause -> proof

| Report | Usual cause | Proof |
| --- | --- | --- |
| Owed or earnings dropped | A payout already paid those posts, or days with no posts | Check 2: posts with and without a line. A post count per platform against the cycle target. |
| Cycle 2 owed shows $0 (goodwatch) | The brand typed a custom amount below the calculated one. Lines for the full amount were still written, and the next cycle's lines count as paid | Check 3: `items` greater than `amount_cents`. In 60 days, 1,664 completed custom payouts paid less than the calculated base, and 1,662 of them wrote lines above what was sent. |
| API breakdown of a custom payout shows calculated lines, not what was paid; posts "left pending" with no line (elevenlabs: custom payout line items, 11-19) | A custom amount is stored only as one total: lines and `baseBeforeOverrideCents` are the calculated amount, with no per-post split. Posts that leave `/payouts/pending` without a line were usually excluded by the brand (`contractsv2/<id>.excludedPosts`, reason `video-exclusion`, `excludedBy` a team uid), often minutes before the payout. The API exposes only `excludedCount`. One-time payouts carry `programId` (no contractId) in `GET /payouts` (`list-payouts.usecase.ts`) | Firestore `excludedPosts` times vs the ledger `created_at`; amount − line total vs the excluded posts × rate |
| Payout stuck "Pending" | A parked Connect transfer, or Whop refused it | Check 4: `embed_transfer` row `pending` with no `whop_transfer_id`. |
| Failed with "account under review" | A short Whop block on the payer side. Log text: `Your account is currently under review. During this time, you will not be able to send money.` | Check 7 in a window of 40 min or less. Count the failing payers. Then show payouts completing after the window. |
| Payout modal "internal error", 500 or 409 | A database sign-in outage, not the payout | Check 7 with text `cloud_sql_signin_failed` (`sqlstate 08P01`). Many routes fail in the same minutes. The replica tool may fail too. |
| "How much of a late payout was growth after the cycle ended?" (olive: instagram stopped tracking) | A per-video cycle paid late counts each cycle video at its views on the payout day. `posts.views_paid` records that number, so the next batch pays only growth above it | Ledger doc `paymentBreakdown.components`: `performance` lines ("N views → …", sum = cycle videos) plus `continued-performance-cpm` lines ("A → B views", older videos); together they equal `baseBeforeOverrideCents`. Growth = paid views − `sum(post_daily_stats.delta_views)` through the cycle end, × CPM. The doc is too big for the dashboard tool: use the Firestore bridge (port 47802, `get_document`) |
| Fixed-fee cycle paid short ("50 of 56" in the breakdown, "59 of 56 delivered" under Rules), then a small amount shows owed/"Waiting" for an already-paid cycle (vireal: nika, 11-19) | Crosspost basis `group`: a post with no `crosspost_cluster_id` is held for `crosspostMaturityDays` (min 7) after upload (`lib/payouts/crosspost-resolution.ts` solo maturity gate), and `deliveryPosts` drops held posts from the per-platform target (`cycle-payment-input.ts` ~186). A payout run a day after the cycle ends pays pro rata; the rest becomes owed once the posts age past 7 days. The Rules row counts every post (`deliveredPostCount`), the breakdown counts only payable ones | `wallet_ledger.payment_breakdown->'constraints'` of the payout: "Platform post targets 9/14 tiktok" and "Crosspost Resolution … N held until crosspost detection succeeds". The held posts are the cycle's posts with `posts.crosspost_cluster_id` null and no `payout_line_items` row. Owed = fixed × held / required |
| "View bonus vanished at payout", "receipt tracked only 55k views but the platform shows 1M" (pagepilot ai: 700k view bonus, 11-19) | Not tracking. A viral video posted near the end of the previous cycle gained its views in the next cycle. That growth is "continued performance": its aggregate bonus was calculated but left out because the payout ran with continued bonuses off (`includeContinuedBonuses` false, set by the payout toggles, a custom amount or a per-contract exclusion in `app/api/payouts/execute-direct/route.ts` ~272). The receipt's `totalViews` counts only videos uploaded in that cycle | Firestore `wallets/<company>/ledger/<ledger id>` (the doc is about 160K chars, so grep the saved file): `paymentBreakdown.totalViews`, `continuedPerformanceExclusions {bonusesExcluded, bonusesExcludedAmountCents}`, `initiatedByEmail`. Replica: `post_daily_stats.delta_views` of the viral post by day, and `payout_line_items` by `ledger_id` (ids are `payout_<contract>_<cycleStartMs>_<cents>`) |
| Fixed-fee creator: "only 40 of my 80 posts count", "Earned all time" does not match (openart: cycle 2 post count, 11-20) | Posts span two cycles, and posts under `viewMinimum` do not count toward the cycle target. A big post from an earlier cycle pays its bonus as continued performance, shown pending ("Still Growing"). Earned all time = paid + pendingPayout + current cycle + continued performance (`lib/creator/creator-campaign-money.ts` ~556) | Count posts per cycle and posts with `views >= viewMinimum` (checks in posts-and-views). For exact numbers, GET `/api/internal/creator/my-gigs/programs/<campaignId>` on app.sideshift.app as the creator: `data.earnings` gives `totalPaid`, `pendingPayout`, `currentCycleEarnings`, `continuedPerformance.components`. Minting a token needs `SIDESHIFT_REAL_ACCOUNT_OK=1`; run the script with `NODE_PATH=<repo>/node_modules` and tsx from the repo |
| "If a video hits 250 on one platform its cross-post counts too" (openart: crosspost pay dispute, 11-21) | Only true when `settings.crosspostPayoutMode` is `highest-only` (basis `group`). With `all` (every OpenArt campaign) basis is `post`: each copy must meet `viewMinimum` on its own views, and `crosspostViewAggregation` and `crosspost_cluster_id` change nothing (`lib/payments/content-terms.ts` resolveCrosspostPayment; `lib/payouts/opening/item-openings.ts` viewMinimumVideoOf returns own views unless basis group). The contract then has no crosspost section | `select created_at, change_kind, terms->'settings'->>'crosspostPayoutMode' from terms_versions where campaign_id=… and (contract_id is null or contract_id=…)` shows the mode in force since signing. Pair copies by same-minute `contract_posts.uploaded_at` + `posts.title` to count the below-minimum copies whose twin passed |
| Brand sees "Withdrawals are off for brand accounts", or a teammate asks to "lift" it for a brand (hitmakers: brand withdraw allowlist, 11-23) | Wallet → Whop is closed for every non-Connect account except the hand-kept `BRAND_WITHDRAWAL_ALLOWED_ACCOUNT_IDS` in `lib/api/whop/wallet/brand-withdrawal-policy.ts`, keyed by account id (sub-accounts of an allowed agency stay closed). To lift: add the account id (the one whose wallet holds the money) in a PR, like #11142 and #11734. Before #11734 the Payouts page ignored the list and showed the dialog to allowed brands too | `find_account <email>` → the company id; `wallet_ledger` latest `balance_after_cents` per `wallet_id` shows which account (agency or a client) holds the balance. Also check `users/<id>` has no `restrictWithdrawals` and `withdrawalApprovalStatus` is not `pending`/`rejected` |
| Creator's wallet shows $0 after a "completed" brand payout, "it says it was sent but I can't withdraw" (spacexai: omar's $10k, 11-26) | The creator has an active talent manager with no agency: `lib/api/talent/payout-recipient.ts` sends every brand payout to the MANAGER's Whop account. The money is there, not lost; the manager withdraws (needs their own Whop ID check) and pays the creator. The manager may be the reporter: check who it is before asking anyone for its login | Whop `GET /api/v1/transfers/<ctt id>` (`.env.local` `WHOP_API_KEY`): `destination` is not the creator's `whop_Id`. Read-replica MCP `select * from talent_representations where creator_id=…` (dashboard `postgres_query` is denied on it; retry the replica MCP once if IAM login fails): `agency_id` null, `manager_user_id`. `whop_get_creator` on the manager's `whop_Id` shows the balance and `verify_identity`. PR #12263 adds a Pay button for managers |
| Creator: "Finish activating payouts" on every Withdraw, ID shows approved on Whop, support bot said "Whop has no payout method for <country>" (parakeet: india creator can't withdraw, 11-27) | ID approved but Whop never connected a payout account. Whop then lists NO methods for any country (`/payouts/supported_methods` empty even with `country=US`), and before #12330 the support tool read that as "none for the country". India works: of 25 approved accounts, every connected one (IN/NG/PK/PH/BD) lists 20 methods. The dialog's button "Continue payout setup" opens Whop's account onboarding (`lib/api/whop/payout-onboarding/create-link.usecase.ts`), but with `payments_approval_status pending` it only shows Whop's "You're good to go" identity page and creates no payout account (her screen recording, 11-30), and whop.com's own Withdraw says "No payout methods are available for this country". Do not tell the creator to retry: ask Whop (Brendan, #sideshift-x-whop C09NST1C9JN, scope FxNO5AvIv5QiX4Ewwc7gmEn48C93) with the biz id | `whop_get_creator <biz>`: `payout_methods []`, `payments_approval_status pending`. Whop `GET /api/v1/ledger_accounts/<biz>`: `payout_account_details null` (a working one shows `status connected`). Users doc `whopIdentityProfile.raw.payout_status not_started`. The local `WHOP_API_KEY` cannot create account links (`payout:account:update`) |
| "Verification keeps getting denied, fix her DOB and reset it" (juno: creator verification denied, 11-28) | Whop denied the payout account itself (`payout_account_details.status denied`, latest `verf_` `declined`, no error code). Creating a new verification then fails with "denied after review and cannot be restarted" (`account_kyc_profiles.provider_verification.failures`). Our reset (`lib/api/support-agent/verification-reset.usecase.ts`) only deletes `/verifications?account_id=` rows, and that list is empty, so it changes nothing. Only Whop can reopen the account. The DOB Whop holds is `payout_account_details.business_representative.date_of_birth`, and the form's prefill is Firestore `users.birthday` | Whop `GET /ledger_accounts/<biz>` (Api-Version-Date 2026-08-21) and `GET /verifications?account_id=<biz>` (2026-08-05-1) with the repo `.env.local` `WHOP_API_KEY`. Free support resets used: `support_verification_resets`. Ask Brendan in #sideshift-x-whop (`C09NST1C9JN`; find the earlier thread with a Slack search for the `biz_` id) to reopen it, with the `biz_`, `poact_` and `verf_` ids. A reopen can decline again: post the new `verf_` in the same thread. Done = `latest_verification` approved; payout `status` stays `action_required` until she adds a payout method (`GET /payout_methods?company_id=<biz>` empty) |
| Growth lead / campaign-manager row shows an "old" cycle (from July) the brand says was paid (olive: old payouts showing as unpaid, 11-30) | A `campaign-manager` campaign pays a placeholder fixed fee (`fixedAmount` 1) per cycle plus the 10% accruals. A cycle that never got its own ledger row stays owed for the $1, even though its accruals were paid inside the next cycle's payout. The lead's posts also sit on her creator contract, so the row shows videos with no line here | Firestore `campaignManagerAccruals` where `managerCampaignId`=campaign: paid ones carry `managerLedgerId`. Owed for the campaign (`owed_to_creators` byCampaign) − sum of `pending` accruals = $1 × cycles with no `contract_payout` row (ledger id `payout_<contract>_<cycleStartMs>_…`). No 10% is paid twice |
| Campaign manager's 10% CPM share far below expected ("4.8m views, bonus showed $20", novig: campaign manager cpm bonus low, 11-30) | The share accrues only when a managed creator's `contract_payout` completes while the link is `active` (`createAccrualForLedger`, `lib/campaign-manager-profit-share.ts`). The brand paid the manager first (only 3 pending accruals = $20.65), then the creators, and inactivated the link in between: `inactivateCampaignManagerLink` voids pending accruals, and later payouts make none. A new link with `startsAt` today skips older cycles (`ledgerFallsInsideLink` compares the ledger `periodStartMs`) | Firestore MCP (sideshift-firestore; the dashboard tool refuses this collection) `campaignManagerAccruals` where `managerLedgerId`=<manager ledger id>, and where `sourceLedgerId` in <creator ledger ids>; `campaignManagerLinks` `updatedAt`/`status`; replica `sum(amount_cents)` of `payout_line_items` component `cpm` per creator ledger × share % = what was missed. Customer fix: pay the missed amount by hand |
| Agency can't withdraw, says owed is "wrong", "2 cycles stacked" for one month, "counts 3 cycles though paid" (flash studio: owed blocks withdraw, 11-30) | Withdraw keeps the agency-wide owed (every client account) in the wallet (`withdraw.usecase.ts` assertWithdrawGates). With pro rata off, a started cycle owes its full fixed fee on any delivery (`cycle-calculator.ts` `earnedFraction = proRataEnabled ? … : 1`): a month-end campaign charges a full fee for a few-day first month, and on a posts-basis cycle every payout (even $0.10) closes the cycle and the next post opens a new full-fee one. By design, not a bug; pro rata on scales both to posts delivered | Per-contract cycles from the real calculator: a scratch script in an origin/main worktree calling `calculateCompanyOwed(db, companyId, new Date(), {programId, leanPosts:true, countVideoReviewDeliverables:true})`, run with `PG_ALLOW_PRODUCTION=1` on the command line; print `result.cycles` and `result.currentInProgressCycle` (`proRataEnabled`, `deliveredPosts/requiredPosts`, `amountCents`) |
| Creator's owed dropped after the brand changed the cycle (posts → days) and "skipped" a cycle (espa: creator missing cycle earnings, 11-30) | The brand's Skip cycle wrote `cycle-skip` entries to `contractsv2/<id>.excludedPosts` (mirrored to PG `contract_excluded_posts`). A skip before `SKIP_KEEPS_BONUSES_FROM` (11-24 22:45Z) zeroes the posts fully | Firestore `excludedPosts` with `reason cycle-skip`. Undo (when staff agreed): POST `https://app.sideshift.app/api/contracts/bulk-post-exclusion` `{contractId, companyId, isPostBased:false, action:"include", posts:[{postId, paymentPeriod:<excludedInPeriod>}]}` with a minted liam@ token (`.claude/skills/move-campaign/scripts/mint-id-token.ts`). `scripts/_reset-cycle-skips.ts` needs a working ADC for the PG mirror and failed with `invalid_grant`. Check `feature_grants` has no `payouts_v2` (statements) first. Prove with the creator's `/api/internal/creator/my-gigs/programs/<campaign>` `earnings.pendingPayout` |
| Connect integrator: `POST /accounts/check` says `isKycVerified: false` while `/verifications` shows approved; creator's payout-method error "could not be verified. Reconnect it…" (mediamaxxing: kyc check false, 12-01) | check reads only the users-doc mirror (`lib/api/embed/accounts/check.usecase.ts` isVerified: `idVerified`, `kycResetPending`, `kycRejectedAt`, `kycActionRequired`, `withdrawalApprovalProfileStatus`); a Whop `identity_profile.updated` approved webhook restores it. The withdraw error is Whop's 400 on `POST /payouts` with a reconnect-class code (`lib/payouts/payout-method-errors.ts`); our audit keeps only the error type, not Whop's code | Run `checkEmbedAccount` read-only with tsx from an origin/main worktree (`loadEnvConfig`, `FIREBASE_ADMIN_USE_ADC=1`, `PG_ALLOW_PRODUCTION=1`). Replica `account_kyc_profiles.last_webhook_at` / users `kycResetCompletedAt` date the restore. `whop_list_payouts`: failed attempts never reach Whop's list |
| Connect `GET /accounts/{id}/guardian` 500 for every account (12-01) | Replica pool logs in as `analytics_reader`, denied most `account_kyc_profiles` columns. Fixed in #12972 (reads primary). The replica MCP runs as liam@ with full grants and cannot reproduce this: run the real data function through `getReplicaDb` | `select current_user` on `getReplicaDb()` = `analytics_reader`; `has_column_privilege('analytics_reader','account_kyc_profiles',col,'SELECT')` |
| Connect creator: "Add payout method" → PayPal → Next, then a blank `about:blank` tab that "keeps loading" (plutus: embed paypal withdraw, 12-02) | The blank tab is the PayPal pop-up (`components/payouts/use-paypal-payout-link.ts` opens `about:blank`, then POSTs action `start` and navigates it to PayPal; the `/paypal-payout/complete` page posts the token back and the opener POSTs `complete`). A start with no complete = the creator never finished PayPal's login. Not broken in general: 8 Plutus creators (iPhone, BR/US) did start+complete pairs 15-20 s apart in Nov. She then added PIX and withdrew | Find the creator without a uid: Firestore `embed_sessions` where `authorizingCompanyId` = integrator (expired ones are gone), or scan the integrator's users (`embedIntegratorId`) for `auditLogs/<uid>/events` since the day (firebase-admin ADC script; the collection-group query has no index). `metadata.via` `paypal` = start/complete, `payout_methods` = other method. Then `whop_get_creator` / `whop_list_payouts` on her `whop_Id` |
| Creator: "after the trial / new contract all my earnings and posts disappeared", app shows Earned all time $0 and cycle numbering starts late (ai store builder: earnings vanished, 12-03) | The brand used Skip cycle on the first cycle: a skipped cycle is dropped from the cycle list entirely (cycle 1 starts at the next period) and its posts get no value, not even in `excludedValueCents`. `getDisputableCycles` does not list it, and the web dispute modal's "Other" routes to support, so do not point the creator to a dispute | Replica `select reason, excluded_in_period, excluded_at, excluded_by from contract_excluded_posts where contract_id=…` (`cycle-skip` rows, `excluded_by` = an `invite_` team id). Prove $0 with the creator's `GET /api/internal/creator/my-gigs/programs/<campaign>` (`earnings.totalPaid`, `pendingPayout`) using a minted token (`SIDESHIFT_REAL_ACCOUNT_OK=1 npx tsx --env-file=.env.local .claude/skills/move-campaign/scripts/mint-id-token.ts <uid>` from the main checkout; the script is not on origin/main) |
| Payouts › History shows "Could not load history" (also $0 Total payouts, "Chart unavailable") (tonic: payout history not loading, 12-03) | The text is the hook's generic one for any non-ok `POST /api/wallet/ledger/list` (`hooks/payouts/use-ledger-history.ts`). The Dec case: `scripts/repair-dispute-cycles-paid.ts` writes `initiatedByUserId 'scripts/repair-dispute-cycles-paid'`, and `getUserProfiles` (`lib/api/wallet/wallet.data.ts`) threw on the slash, failing the list for 13 wallets. Fixed in #13433. A new ops script that writes another non-user actor is now skipped | Reproduce first: mint the owner's token (`SIDESHIFT_REAL_ACCOUNT_OK=1 npx tsx --env-file=.env.local .claude/skills/move-campaign/scripts/mint-id-token.ts <uid>` from the main checkout), then POST the route on app.sideshift.app with `{userId, includeSubaccounts:false, parentAgencyId:null, history:{filters:{activitySearchFilter:'', activityWalletFilters:['All']}, sort:{key:'date',direction:'desc'}, page:1, pageSize:50}}`. The 500 body names the error. Replica: `wallet_ledger.initiated_by_user_id like '%/%'` |
| Review & Pay: "This cycle changed since the page loaded. Reload the page…" and Posts 0/0, $0.00, still there after a reload (collect: two creators can't be paid, 12-05) | The list and the plan build different cycles. Webapp log `plan_target_cycle_not_found` (route `/api/payouts/execute-direct`, `path dry_run`) gives `missingCycleKeys` (the page's) and `planCycleKeys`. A plan key equal to `cycleKeyFor([], <cycle start>, {open:true})` means the plan saw too few posts to close the cycle. 12-05 cause: a deleted post of a gone account (profile `scrape_error_code` PROFILE_NOT_FOUND/PROFILE_DOESNT_EXIST after 11-24, post `deletedAt` after it) counts on the list (`isPostAccountGone`) but `PLAN_POSTS_FIELD_MASK` lacked `creator`/`deletedAt`, so the plan dropped it. Fixed in #14510 (`ACCOUNT_GONE_POST_FIELDS` in every post projection) | Hash the page key yourself: `cycleKeyFor` (lib/payouts/cycle-key.ts) over the cycle's post ids with gone-account posts kept. Then run `planPayouts` read-only from an origin/main worktree with `targetCycleKeys` = the page's keys (`FIREBASE_ADMIN_USE_ADC=1 GOOGLE_CLOUD_PROJECT=sideshift-d84ee PG_ALLOW_PRODUCTION=1 npx tsx --conditions=react-server`): `payable` false with `target_cycle_not_found` reproduces it |
| "Says Paid on SideShift but she has not received it" (plutus: withdrawal paid but not received, 12-07) | "Paid" is the brand's transfer into her Whop account. The bank leg is her own Whop withdrawal; a SEPA one can sit `in_transit` for days past Whop's 4-min `estimated_availability`, with `trace_code` null and no error. Only Whop can trace it | `whop_list_payouts <biz>` (transfers_received + payouts), then `GET api.whop.com/api/v1/withdrawals/<wdrl>` (`.env.local` WHOP_API_KEY, Api-Version-Date 2026-08-21). Creator money is not in replica `wallet_ledger` by her uid. Escalate in #sideshift-x-whop with a real mention `<@U0BJQ6HHYTZ>` (Brendan); plain "hey brendan" notifies nobody |
| Videos pending, no payment | Brand has not reviewed, or automatic pay is off | Check 5. |
| Creator refuses SSN | Not needed to be paid, needed to withdraw | Check 6. Never advise to remove the creator. |
| Whop top-up wanted cancelled | ACH row `pending_bank`, Whop shows it voidable | Check 8. Void is a write: hold for Liam. |
| Brand one-time payout / quick pay: "This request cannot be completed at this time. Please contact support for assistance." on an account that paid fine before (ecom degree: payout age gate, 12-04) | That text is `GENERIC_BLOCK_MESSAGE` (`lib/payment-block-message.ts`), shared by every payment gate. For one-time payouts the gate is `checkPaymentSurfaceAge` (14 days, `lib/account-age-guard.ts`). Before #13833 (12-04) `resolveEffectiveAge` used the PARENT's `createdAt` for any sub-account, so an old account moved under a newly made agency root read as new. Since #13833 it uses the older of the two. A new account under a new root is still blocked: that is by design | Firestore `users/<company>` `createdAt` + `parentCompanyId`, then the parent's `createdAt`. The company that pays is the one whose `wallets` row holds the balance in the screenshot. Webapp log search does not show the age-block line; compare the dates instead |
| ACH top-up "Deposit failed" right after "Bank transfer started" (tapcook 11-18) | Whop rejects it before the bank: payment `open`/`failed` within ~2 s of `paid_at`, `failure_message` "The payment failed.", no `decline_code`, `amount_after_fees` 0. Nothing in our ledger says why (`failureMessage` "failed") | GET `api.whop.com/api/v1/payments/<id>` with `.env.local` `WHOP_API_KEY` + `Api-Version-Date: 2026-08-21` (GET only). Same method succeeding before rules out our side. Only Whop knows the reason: ask Brendan in #sideshift-x-whop (C09NST1C9JN) with the `payt_` and `pay_` ids. A real bank NSF shows `generic_decline` and fails a day later. |
| Creator withdraw sheet: "Your account is currently unable to move money out. Please contact support." (home game 11-19) | Our own payment review holds the withdrawal: `account_kyc_profiles.provider_payout_manual_block=true` and a `payment_review_cases` row `status='pending'`, `blocks_money_out=true`. Signal `crypto_country_manual_review`: crypto withdrawals from a listed KYC country (NG) need approval for a new payout destination. Whop's code is `move_money_out_blocked` | Replica: `select status, signals, decision_notes, slack_message_ts from payment_review_cases where subject_user_id='<creator id>'`. Staff decide it in the internal dashboard payment-review tab (`app/api/internal/dashboard-capabilities/payment-review/route.ts`). Approving is a risk call: hold for Liam. `account_kyc_profiles` is denied on the dashboard tool; use the replica. To decide or check a case: `GET/POST https://sideshifters.vercel.app/api/payment-review` (dashboard proxy; the webapp route needs its Vercel OIDC) with a minted liam@ token; `?caseId=` returns `decisions` and `providerResult` (Whop `wdrl_` status), POST `{caseId, revision, decision:"approved", liftFreeze:true, notes}` (without `liftFreeze` it answers 409 "also lifts the payout freeze"). Re-read the case first: it may already be decided, and the GET re-fetches evidence and can bump `review.revision`, so POST the revision from your LAST read (else 409 "The evidence changed"). The 200 gives `providerOperationId` (`wdrl_`); Whop GET `/withdrawals/<wdrl>` then shows `awaiting_payment` (cpp: crypto withdrawal in payment review, 12-07). Gold-paid creators skip the listed-country signal since #13459 (12-03): `lib/api/payment-review/gold-payer.sql.ts` checks for a settled `wallet_ledger` payout debit from a gold brand (own or agency parent). Before it, only the older `withdrawalApprovalStatus` gate honored gold (`auto-approve-gold-brand-withdrawal.ts`), so a creator using a new wallet `potk_` each time was flagged every time. Cases that were already pending stay pending until someone approves them. An API (embed) creator has no contracts: the brand is `users/<embed user>.embedIntegratorId`, and its earnings show in `creatorLeaderboard.allTime.paidOutCents` (home game: clipper cant withdraw, 11-23) |
| Connect (embed) integrator: a `company_to_user` transfer stays `pending` for days, no webhook, retrying the idempotency key returns the same transfer (home game: stuck connect transfer, 11-25) | The Whop send failed (e.g. a 400 with no Whop error body, so it was not treated as a definite rejection), reconcile found no provider transfer, and after 12 tries / 24h it parked in `providerOutcome='manual_review'`. It then waits for a person (all 8 parked on 11-25 were released that day). Before releasing, also look for a Whop transfer to the same payee for the same amount near the send: the integrator may already have resent under a new key, so the creator is paid and only the held money comes back | Firestore MCP `embed_transfers/<etr id>`: `providerOutcome`, `manualReviewPreviousOutcome`, `lastErrorStatus`. Re-search Whop `transfers.list` origin `providerOriginId` → `toWhopCompanyId` from submission time to now for the `embedTransferId`. None found and the send is ≥72h old: release with `resolveEmbedWithdrawalOperation` action `release_verified_provider_absence`, evidence `provider_absence_after_submission_verified` (dry run first, then `commitToken`). That marks it `failed` and refunds the source wallet. It sends no webhook, so tell the integrator to resend with a new key. Run the script from a checkout at origin/main with `PG_USER=<you>@sideshift.app PG_ALLOW_PRODUCTION=1` (`.env.local` pins PG_USER to the service account, and the primary refuses that) |
| Archive all campaigns and fix what they owe | Guard blocks while owed | Check 9. Needs Liam's yes. |

## Checks (read replica: `mcp__cloud-sql-postgres-read-replica__execute_sql`)

1. The contract. `contracts.creator_id` is set on 921 of 754,539 contracts from the last 60 days. Use
   `contractor_id` (set on all; a ghost handle looks like `ghost-<contract id>`):
   ```sql
   select c.id, c.company_id, c.campaign_id, c.status, c.last_payout_at, k.name, k.setting_pay_on_approval, k.archived_at
   from contracts c join campaigns k on k.id=c.campaign_id
   where c.contractor_id='<creator id>' order by c.created_at desc limit 10;
   ```
2. Paid and unpaid posts: `select count(*) posts, count(li.id) paid_lines, count(*)-count(li.id) unpaid from contract_posts cp
   left join payout_line_items li on li.contract_id=cp.contract_id and li.platform_post_id=cp.platform_post_id
   where cp.contract_id='<id>' and cp.uploaded_at >= '<cycle start>'`. Add `cp.removed_at`, `cp.removed_reason`
   and `posts.deleted_at` (join `posts` on `company_id` and `platform_post_id`) to see why a post does not count.
3. Payouts on the contract against what the calculator wanted:
   ```sql
   select l.created_at, l.status, l.amount_cents, (l.payment_breakdown->>'baseBeforeOverrideCents')::bigint base,
     l.is_custom_payout, left(l.notes,60) notes, (select sum(amount_cents) from payout_line_items li where li.ledger_id=l.id) items
   from wallet_ledger l where l.contract_id='<id>' and l.reason='contract_payout' order by l.created_at desc;
   ```
4. Stuck or failed rows for a brand: `select id, reason, status, amount_cents, transfer_id, whop_transfer_id, error_code,
   left(error_message,100), left(finalization_error_message,100), transfer_attempted_at, created_at from wallet_ledger
   where wallet_id='<company id>' and status in ('pending','failed','unknown','reversed') and reason<>'wallet_topup'
   order by created_at desc limit 10`.
5. Videos: `select status, count(*), min(submitted_at), max(reviewed_at) from video_submissions
   where contract_id='<id>' group by 1` (status: `pending`, `approved`, `rejected`, `revisions_requested`,
   `library`). Then `select status, count(*), sum(paid_cents) from approval_payments where contract_id='<id>' group by 1`
   (status: `needs_payer`, `paid`, `failed`, `cancelled`, `paid_by_hand`). Read `setting_pay_on_approval` from check 1.
6. KYC: `select verified, payout_status, provider_verification_status, withdrawal_approval_status,
   payout_country_mismatch, country, provider_payout_account_country, provider_payout_manual_block, action_required,
   action_reason from account_kyc_profiles where person_id='<creator id>'`. `payout_status='pending_verification'`
   with `verified=false` means the creator has not finished.
7. Logs: `logs_search_webapp` (internal-dashboard). Window 60 min at most, set `since` and `until` (not
   `from`/`to`). Use `route` (for example `/api/payouts`) with `statusCode` `5xx`, or `text`. Each hit shows one
   line per request. Take the screenshot time, convert to UTC, search 10 minutes around it.
8. Pending ACH top-ups: `select l.id, w.company_name, l.status, l.whop_status, l.whop_substatus, l.voidable,
   l.source_amount_cents, l.created_at from wallet_ledger l left join wallets w on w.company_id=l.wallet_id where l.reason='wallet_topup'
   and l.status='pending' order by l.created_at desc`. On 11-17 the dashboard `postgres_query` had no
   `payment_method_type` or `payin_status` column on `wallet_ledger` (`postgres_describe_table wallet_ledger`). The
   amount is `source_amount_cents` (`amount_cents` is null on a pending row). Several brands can have one at
   once: ask which brand before you pick.
11. A brand wired money and it is "not in the wallet" (mangolabs, 11-18). Non-agency wires go to the company's own
   Stripe virtual account (`stripe-bank-transfer-topup.ts`, customer cash balance in `manual` mode). The ledger shows
   nothing until Stripe receives the funds, so read Stripe, not only `wallet_ledger`. The agents-billing key
   (`STRIPE_SECRET_KEY` in `~/.config/sideshift/env.local`; load it with `eval "$(grep ^STRIPE_SECRET_KEY= …)"`, not
   `source`: the file does not source cleanly) can read
   `GET /v1/customers/<cus>/cash_balance` and `GET /v1/events?type=customer_cash_balance_transaction.created&limit=50`
   (all customers, with sender name, reference and amount). No `funded` event for the amount on any customer means
   Stripe has not received it YET (mangolabs' $28k landed 3 h after that check, and nobody told her): say "not
   arrived yet", re-check `wallet_ledger` before the job closes, and only then ask for the bank's trace (Fed IMAD/OMAD or SWIFT MT103/UETR). Every `funded` event is
   followed seconds later by `applied_to_payment`, so the credit path works. The key cannot read funding instructions
   (POST needs `funding_instruction_write`). To check that a sender's account number is the customer's own virtual
   account: open any dashboard.stripe.com page in the agent Chrome (signed in), then `evaluate_script` a POST to
   `https://api.stripe.com/v1/customers/<cus>/funding_instructions` (funding_type=bank_transfer, currency=usd,
   bank_transfer[type]=us_bank_transfer) with `Authorization: Bearer ${PRELOADED.session_api_key}`,
   `Stripe-Account: acct_1OZzEvJSMO4si6D7`, `Stripe-Livemode: true`. It returns the existing ABA/SWIFT numbers
   (sakuraspeak, 12-01: Wise's Details tab matched exactly, so the wire was only in transit).
12. Connect payouts fail `PAYMENT_BLOCKED` (mangolabs, 11-20): read `users/<company>` fields
   `whopMoveMoneyOutManualBlock*` (dashboard `firestore_get_document`; `fraudPaymentBlocks/*` is out of its scope). A
   teammate's manual hold is theirs: ask them, and lift it only on Liam's yes. To lift: mint liam@'s ID token
   (memory `internal-dashboard-url`), then from a script `POST https://sideshifters.vercel.app/api/users/<id>/whop-withdrawals`
   `{"blocked":false,"notes":"…"}`. The response `sync.ok` true = Whop confirmed; re-read the users doc.
10. Top-up fees (ACH, card) and caps. `FeeConfig` is `percentFee` + `fixedFeeCents` + optional `maxFeeCents`
   (a per-top-up cap, #10765, 11-17). The cap lives only on a `customFees` doc, must be a number, and is never applied
   to wires. The dashboard fee API cannot set it yet: write it with firebase-admin (`ref.update({maxFeeCents})`). Prove
   it live on a test brand: a temporary capped doc, then `GET /api/whop/fees` returns `maxFeeCents`. The rate is `users/<id>/customFees/<method>` if set (a Connect
   sub-account also reads its integrator's, `embedIntegratorId`), else the plan rate in
   `NEW_TOPUP_FEE_CONFIG_BY_PLAN` (`lib/fee-utils-server.ts` `getCustomFee`). No active subscription = Starter
   (bank 3%, card 5%). Our modelled Whop ACH cost is 0.8% capped at $5 (`calculateProcessorFeeCents`).
   Connect integrators fund through `reason='escrow_deposit'` rows, sub-accounts show `embed_transfer`.
   A cap or a rate change is pricing: hold for Liam. Once he picks a rate, set it with the dashboard's
   `POST https://sideshifters.vercel.app/api/employers/<id>/fees` (`{paymentMethodType, percentFee, fixedFeeCents,
   notes}`, Bearer = minted liam@ token, see memory `internal-dashboard-url`). Prove it by running
   `getCustomFee(<id>, 'us_bank_account')` with tsx `--conditions=react-server` for the integrator and one sub-account.
   (clipstake: ACH fee, 11-17: 1% with a $10 cap. "1% so no cap needed" was wrong for big top-ups: $1k on $100k.)
9. Archive: `lib/payouts/campaign-outstanding-payouts.ts` gives the owed total. Run a read-only dry run first.
   Escrow crypto: deposits are `wallet_ledger` rows with `reason='escrow_deposit'`. The Firestore
   `embed_escrow_deposits` is outside the dashboard tool: say what you could not read.

## Tool traps (seen in 12 runs)

- The dashboard `postgres_query` refuses `information_schema` ("System catalogs are available only through schema
  tools"). Use `postgres_search_schema` (argument `search`) or the read-replica tool.
- Wrong argument names failed 5 runs: `postgres_query` needs `sql`, `firestore_get_document` needs `path`,
  `firestore_query_collection` needs `collectionPath`.
- The replica tool can fail with `server login has been failing ... 08P01` (see check 7). Retry once.

## What to reply

- Owed looks wrong: give the arithmetic with their numbers (posts counted x rate, minus what was paid, and the
  payout date). Name the days with no posts. Do not say "tracking is broken" before check 2.
- Custom payout below the calculated amount: say what the brand typed, what the calculator wanted and which
  cycle the lines cover. Promise no fix until Liam decides.
- Short outage: say it was a short problem on our side or Whop's, give the window, and say payouts completed after it.
- Videos pending with automatic pay off: the brand must approve, then pay. Say who must act.
- Creator will not give an SSN: the brand can still pay. The money waits in their SideShift wallet. They verify only
  to withdraw, and US creators must give an SSN.
- A follow-up that only says thanks needs no reply.

## Dispute screen shows "No payment cycles are available to dispute yet"

- The cycles list (`lib/disputes/disputable-cycles.ts` getDisputableCycles) reads posts only from the
  Firestore subcollection `contractsv2/{id}/posts`. If the brand removed the creator with "Delete campaign
  data", those posts are gone and the list is empty, even when posts were never paid. Check:
  `select removed_reason, count(*) from contract_posts where contract_id='<id>' group by 1` (`contract_wipe`)
  and `firestore_count_collection contractsv2/<id>/posts` (0). Proven on `wheelz: dispute continue greyed`.
- Brand agrees to pay a dispute on an expired or archived contract and asks us to "charge the card on file" (hype: zsofia dispute amount, 11-30). `owed_to_creators` reads $0 there, so price it by hand: unpaid `contract_posts` (no `payout_line_items`) with `posts.window_eligible_views >= viewMinimum` (the calculator's source of truth, `lib/payouts/helpers/view-eligibility.ts`) × the `terms_versions` price. The dashboard's dispute-funding flow (`lib/api/disputes/funding.data.ts`) only reads the dispute company's OWN `stripeCustomerId`. An agency client's card usually sits on the parent's customer, so that flow sees no card. Instead: with the agents-billing `STRIPE_SECRET_KEY`, create an invoice item, then an invoice (`default_payment_method`), then finalize and `/pay`. Then `POST https://app.sideshift.app/api/disputes/<id>/sideshift-settle` `{amountPaidCents, notes}` with a minted liam@ token. It pays from SideShift's wallet (`PlMGSmHTJOYG9QzdbemHiKgPIJB3`), and the dispute becomes `resolved_sideshift_paid` with a `ctt_` transfer.
- Creator's dispute screen shows "$500 Current" on a cycle whose end is before its start, and $0 "Met, 0 posts" cycles (photogeniq: creator owed $1,490 vs $500, 11-30): she opened an OLD cancelled contract. A brand that re-sends an invite leaves two contracts with the same campaign name, both on her account through `contractsv2.convertedFromCreator` (ghost contracts have `contractorId ghost-<id>`, so querying by her user id finds nothing). Match the screenshot's cycle dates to a contract, then run `getDisputableCycles(<contract>, db)` read-only with tsx (`--conditions=react-server`, `PG_ALLOW_PRODUCTION=1 FIREBASE_ADMIN_USE_ADC=1 GOOGLE_CLOUD_PROJECT=sideshift-d84ee`) on each contract. Since #12715 (11-30), empty cycles that start after the contract ended are no longer listed.
- The "Other" dispute type needs no cycle, and the create route (create.usecase.ts) has no contract-status
  check, so a cancelled contract can still file one.
- "Withdraw a dispute on the creator side is gone" (sideshift: creator dispute withdraw, 12-03): the route
  `POST /api/internal/creator/disputes/<id>/withdraw` (#6857) had only an iOS button (`DisputeStatusView.swift`).
  The web "Dispute status" modal (`components/modals/dispute-status-modal.tsx`) got one in #13412. A withdrawn
  dispute does not block a new filing (`blockingDispute`). Withdrawal is refused once any settlement field is set.
  A preview cannot file or withdraw disputes: it answers "paused for a short maintenance step" (preview writes are
  fenced), so prove the write on prod with the test creator (`lsdw.shalom@gmail.com`; contract
  `vkmT7xFmtQKHKirp9L8O`, a Dev Testing Don QA campaign, has a $2 disputable cycle 1).

## Agency client offboarded while the agency plan pays (aydus: veed, 2026-11-18)

- Sign: a client (sub-account) shows `offboarded_reason = 'Grace window expired — subscription not restored'` while its agency has an active plan. Check `companies` for the client: its own `stripe_customer_id` differs from the parent's, and its own old sub was cancelled.
- Cause before #10843: the grace opener (`utils/firebase/admin-billing.ts`) and the hourly sweep (`lib/api/cron/dunning-sweep.usecase.ts`) only read the client's own Stripe customer. Since #10843 both call `agencyPlanCoversClient` (`lib/billing/agency-plan-coverage.ts`), so this should not recur.
- Repair: `PG_ALLOW_PRODUCTION=1 npx tsx scripts/restore-false-churn-offboards.ts --company <id>` (dry run), then add `--apply --notify`. It refuses without the env flag before writing anything. Check after: `offboarded_at` null, no campaigns with `archived_reason like 'Grace%'` still archived.
- Handle approvals refused with "linked contract is declined" after a restore: the creator declined the invite. Not caused by the restore; the brand can reject the requests or re-invite.

## A client paying a SideShift invoice is stuck on "Confirming your payment" (foundable, 2026-11-18)

- A client who pays SideShift (or a brand's customer) pays an **invoice**, not a wallet top-up, so `wallet_ledger` and
  Stripe show nothing. Find it in Firestore: `invoices` `where customerEmail == <payer email>` (the dashboard
  `firestore_query_collection` takes `where`; an unknown key such as `filters` is silently ignored and returns random docs).
  SideShift's own invoices have `companyId 7UwCuR27Byk1E9t7lDAv`.
- `elementsPaymentAttempt.paymentId` is the latest Whop payment. `invoices/<id>/invoicePaymentFailures` holds one doc per
  failed Whop payment (written by the `payment.failed` webhook). Read each at `GET https://api.whop.com/api/v1/payments/<pay_id>`
  with `WHOP_API_KEY` from the monorepo `.env.local`: `substatus failed` + `amount_charged 0.00` = nothing debited.
  Whop gives only "The payment failed." for these ACH failures; no reason is exposed.
- Since #11008 (merged 2026-11-19) the public invoice response carries `lastPaymentFailed` and the page shows the pay
  form with an error. Before it, a failed ACH payment left "Confirming" forever.
- `allowedPaymentTypes` can list `bank_wire` while Whop's payment form shows only Card and ACH. Check the live page
  before telling anyone wire is available.

- **"Free-trial top-ups and payouts" toggle on, still "subscription is not active"** (sunstir, 11-30). The toggle sets
  `bypassPaidSubscriptionGate` on `users/<id>`. `hasPaidSubscriptionAccess` (lib/subscription-security.ts, step 3) honours
  it only while a live non-$0 sub holds (a trial); on Free/Ads or no sub it logs `support_override_lapsed` and blocks
  (deliberate, #7490). The MCP/Sidekick text "subscription is not active" is `mapEnvelopeError` for any 402
  `subscription_required`. Find the request: logs_search_webapp text=<companyId>, look for `support_override_lapsed`.
  On a $0 plan, contract payouts of owed work still pass (unless `RESTRICT_TRIAL_MONEY_MOVEMENT`); custom amounts,
  Quick Pay and claim links do not. Paying out a leftover wallet with $0 owed = policy exception: hold for Liam; once approved, add the id to `PAID_HISTORY_EXEMPT_COMPANY_IDS` in lib/paid-subscription-guard.ts (#12750; opens every money gate, note removal).
- Creator sees ONE campaign card at $0 with no cycles to dispute, but holds two converted ghost contracts in it (photogeniq follow-up, 12-03): My campaigns (`my-gigs/campaigns.usecase.ts`) shows one card per campaign. Before #13818 it kept the card with more posts, and a cancelled-before-start converted ghost counts its sibling's posts (502 vs 81), so the app opened the empty contract. Since #13818 the contract that ran wins between converted siblings. Check: run `listCreatorMyGigsCampaigns` read-only for her uid with `ports.updateCreatorLastActive` stubbed (it writes lastActive) and `readCards` bypassed, then `?contractId=<each>` to see each card's posts. Run heavy tests with `HEAVY_REMOTE_FORCE=1 ~/.claude/bin/heavy` when the MacBook load is in the hundreds.
