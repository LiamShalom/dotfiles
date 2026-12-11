# First-month credit by hand ($299 promo wallet balance)

Use when: a teammate asks to "add the $299 promo credit / promotional wallet balance" to a brand's account (by email),
often because the brand missed the Get started deadline or switched plans after its trial.

Facts checked 2026-12-10 (dm: add $299 promo credit):

- The automatic credit is `lib/api/brand-home/first-month-credit.policy.ts`: finish Get started inside a Stripe trial,
  credit = first month paid (cap one month), written as `wallet_ledger` reason `airdrop`, description "First-month
  credit for finishing Get started during your free trial". Claim doc: `users/<billingOwner>/promotions/firstMonthCredit`.
  A brand whose trial sub was cancelled for `plan_switch_dedup` (moved to a `post_trial_save` sub) has no claim.
- Check first that it was not already paid: `select change_cents, description from wallet_ledger where company_id=<id>
  and change_cents=29900`.
- Grant: internal-dashboard `preview_dashboard_action` with `wallets/companyId:POST` (it RUNS at once: the caller is on
  the self-approve list). Body: `changeCents 29900`, `idempotencyKey first_month_credit_goodwill_<companyId>`,
  `commercialContext { obligationType other_approved, obligationReference first_month_credit_goodwill,
  description "First-month credit granted by SideShift support", approvalReference "slack <channel> <ts> (Liam approved
  <requester> request)" }`. The result gives previous and new balance.
- Prove it: replica `wallet_ledger` newest row (`airdrop_…`, 29900, completed) and `wallets.balance_cents`.
- Reply: "done, $299 is in <brand>'s wallet. balance is $<new> now". Post with single quotes around `text=`: in double
  quotes the shell turns `$299` into `99`.
