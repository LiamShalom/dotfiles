# Campaign pay settings and the brief (wizard)

Use when: a brand says a campaign cannot be saved or launched because "The brief does not match the pay
settings" (red text under the brief editor, often only in the screenshot), says it only reformatted the
brief, or asks why the wizard or job listing blocks a pay shape ($0 CPM, base plus CPM, bonuses).

Facts below were checked on `origin/main` and the read replica on 2026-12-03. Code moves: if a file or
line here no longer matches, fix this file (step 7 of the skill).

## How the check works

- A model compares the brief to `campaigns.payment_structure` and quotes each brief line it says the
  settings contradict (`lib/api/briefs/brief-pay-check.usecase.ts`). A quote the brief does not contain
  is dropped. The refusal is 422 `brief_pay_conflict` (`lib/api/campaigns/campaign-brief-pay-gate.ts`,
  message built by `conflictMessage` in `lib/campaigns/brief-pay-conflicts.ts`).
- The check runs on create, update and duplicate. If the model fails or times out, the save goes through.
- The check reads the whole brief on every save, so a brief the brand only reformatted is checked again
  and can be flagged for old wording. "I did not change the pay text" does not mean it passes.
- A brand can keep a flagged line (Reject on its suggestion). Kept lines go in `briefPayKept` and are
  skipped on the next save (`isKeptLine`).
- The message text itself names each flagged quote and what the settings say. Quote those lines in the
  reply; do not guess about lines it did not name.

## A leftover base is not a term (amboras, 2026-12-03)

`payment_structure` can hold a base the pay type does not pay: a `perPostRate` (and `mixedBaseType`)
on a `type: 'performance'` campaign, left from an earlier pay model or copied by a duplicate. The
payout engine ignores it (`calculateCampaignPayment` switches on `type`; `performance` pays CPM only),
and the Pay step does not show it. "Per view / CPM" on the card is the label of `type: 'performance'`.
Before PR #13505 the brief check described that leftover to the model as a real base, so the brand
got flags against pay it never set. Two wrong replies told the brand to "remove the $50 base" from
settings that do not show one. Always read `payment_structure->>'type'` first and judge each base field
by the type, and when the brand disputes the settings, watch their recording or open the Pay step.

## Checks

1. Find the campaign by name inside the channel's company only (a brand has many same-named accounts):

```sql
select id, name, status, payment_structure->>'type' type, payment_structure->'perPostRate' ppr, payment_structure->'tiers' tiers,
       payment_structure->'mixedBaseType' mbt, payment_structure->'maxPayout' cap, payment_structure->'bonuses' bonuses
from campaigns where company_id='<channel company id>' and name ilike '%<part of name>%';
```

Match on the screenshot's name, pay label and start date together; a "(Copy)" can share the name but
not the start date. If they do not settle it, ask for the campaign link (the brand sends a
`share_campaign?...&campaignId=<id>` URL).

3. To see what the check says for a brief, run the production check on it: a throwaway
   `scripts/brief-check-lab/*.mts` that calls `checkBriefAgainstPay` with `defaultBriefPayCheckDeps`
   (cache and limit off), run as in `scripts/brief-check-lab/README.md` (`.codex/with-test-secrets
   node --env-file=.env.local --conditions=react-server --import tsx ...`). About $0.01, 10 s.
4. A brand can keep a flagged line: Reject on its suggestion in the Brief step adds it to
   `briefPayKept`, and the save skips it.

2. Compare the settings with each quote in the red text: per-post base, CPM tiers, cap, bonuses (empty
   list = none), no view milestones.

## Reply

Say what the settings are in one line, name the flagged lines the message quotes, and tell them to
reword those lines to match, or change the pay settings if they meant something else. Do not claim
anything about lines the message did not flag.

## Related lead (not re-checked this session)

An earlier run found the server accepts $0 CPM brackets (`lib/payment-structure-validation.ts`) while
the wizard and job-listing validators blocked them; relaxing only the validators left "$0/1k views"
on about ten displays. Grep every `cpmRate`/`tiers` display before relaxing a pay rule.

## Milestone stacking with per-platform terms (koupon, 12-07, #14695)

"Pay every milestone a post hits" (Settings) is stored as `payment_structure.singleBonusPerPost`
(`false` = stack). Each platform's own terms (`payment_structure.platformPayments.<platform>`) keep
their own copy, and the payout engine reads that copy for the platform's posts
(`resolvePlatformPaymentStructure`, lib/payments/platform-payment-terms.ts). Before #14695, turning the
switch on after saving platform terms left the copies `true`, so the Pay card read "N rungs · highest
only". Since #14695, flipping the switch writes every copy (components/campaigns/wizard/bonus-stacking.ts).
Check a campaign: compare top-level `singleBonusPerPost` with each `platformPayments.*.singleBonusPerPost`
on the read replica. Per-creator contracts with their own `platformPayments` still do not follow the
switch (pre-existing, not fixed).

## Job listing shows the wrong pay period ("$300/month" for a 15-day retainer) (404 archive, 12-08, #15222)

A campaign save rebuilds the job's `payFrequency` from the campaign cycle (`buildMarketplaceJobPayload`,
components/campaigns/wizard/marketplace-job-payload.ts). Since #15222 one helper names the cycle:
`payCycleUnit` (lib/payments/payout-cadence.ts) gives week / 2 weeks / month only for exactly 7 / 14 / 30
days (0 and -1 are month, several paydays are "payday"); any other cycle is "Per N Days". Find listings
whose label disagrees with the campaign on the read replica: `jobs j join campaigns c on c.id=j.program_id`,
`c.payment_structure->>'paymentSchedule'` not in (0,-1,7,14,30), `j.pay_frequency like 'Per %'`. Repair:
Actions workflow "Backfill job campaign sync" (main only) with `only=payFrequency`, dry run first; the
plan artifact is the rollback (`--restore`). iOS/Android main pay line shows "$300/15 days"; their pay
detail Frequency row needed mobile #527 (substring match turned "Per 15 Days" into "Per day").

## "I changed the pay model but it still shows the old one" (afina, 12-09, #15355)

- Edit mode keeps nothing until **Save changes** on Review; closing (X) or reloading dropped the edit with no
  prompt until #15355 (leave confirm + browser prompt when the save payload would differ).
- Prove whether a save happened: `logs_search_webapp` route `/api/programs/<id>` over the window. Opening the
  editor is only GETs (`edit-data`, `health`, `contracts`...); a save is `PUT /api/programs/<id>`. No PUT and no
  4xx/5xx with the campaign id = nothing was saved.
- `campaigns.updated_at` is not a pay edit when it equals `first_payout_at` (the first payout stamps the row).
  `campaigns.last_modified_by` is the last WIZARD writer and can be weeks old; an `invite_<hash>` uid is a team
  member who joined by invite (`team-invite-claim.ts`), so look it up with `find_account`.
- No pay history exists: `ad_performance_configuration_history` is null and `terms_versions.terms` carries no
  `adPerformance`. Read the stored mode from `campaigns.payment_structure->'adPerformance'`, the job's
  `residual->'adPerformance'`, and every contract's `payment_structure->'adPerformance'` together.
