# Operator plan change (renewal dates, prepaid years, plans and features set by hand)

Use when: a brand or agency says its plan shows the wrong renewal or "Free trial ends" date ("I paid the
full year, it should run to Jan"), asks to be put on a plan the app refuses (the Ads plan, a custom plan),
or asks for a feature turned on for its account or clients. The date is often only in the screenshot of
Settings → Plan & Payment, so read the files first.

Facts below were checked on `origin/main`, Stripe and Firestore on 2026-11-25 (ki marketing: agency
renewal date wrong). If a file or line no longer matches, fix this file (step 7 of the skill).

## How it works

- **Prepaid years are often a one-off invoice plus a trialing sub.** A brand pays a `send_invoice` invoice
  (one-time price, e.g. "Scale - Annual") and staff give the subscription a trial up to the paid end. The
  invoice's `period_end` or the payment date + 1 year is the date the customer paid for. The sub's
  `trial_end` is what the app shows and when Stripe charges next. They drift apart when someone makes the
  sub by hand.
- **The Plan & Payment card** (`components/settings/payment-plans-tab.tsx` ~line 337) shows
  `current_period_end` from `/api/check-subscription`. That reads Firestore `subscriptions` where
  `user_id == <companyId>` (`lib/api/billing/subscription/check.data.ts` `getCandidateSubscriptionRows`).
  The Stripe webhook updates that doc within seconds of a Stripe change.
- **Postgres `billing_subscriptions` is not what the page shows.** On 2026-11-25 its row had not been updated
  since 09-14 while Firestore had the new date. Do not use it as proof of what the customer sees.
- **Deleting a client sub-account used to cancel the agency's plan** (cancel reason `account_deleted`,
  metadata `sideshift_cancel_company_id` = the client) when the client shared the agency's Stripe customer.
  Blocked since then: `lib/billing-subscriptions.ts` `getCandidateStripeCustomerIdsForCompany` skips an
  inherited `stripeCustomerId` when `parentCompanyId` is set. A sub canceled that way and remade by hand is
  where a wrong trial length comes from.
- **The Ads plan** (`lib/api/billing/ads-plan/start.usecase.ts`) refuses a brand that ever had a trial, paid
  or a past sub (`had_subscription`), agencies and their clients, and brands without a paid-ads draft. The
  operator path for an approved brand is a direct Stripe subscription on the $0 Ads price with
  `metadata.companyId` (lead from an earlier run).
- **"Additional clients require a paid, renewing agency base."** means the agency's own base sub is
  `trialing` (or set to cancel): paid extra clients need an `active` base. For a partner approved for free
  clients, grant `free_agency_clients` on the agency company; since #12731 (11-30, triton) free clients work
  while the base trials (`hasRenewingAgencyBase` in `lib/billing/agency-purchase-eligibility.ts`) and the
  add-client modal shows "Create client" instead of checkout.
- **A free plan for an agency client sub-account** ("put the client on free so they can still see the data",
  after the agency removed its client plan): the dashboard's complimentary-plan action refuses any company
  with `parentCompanyId`. Use `setProOverride` in `lib/api/admin/oneoffs/migrate-agency-billing.usecase.ts`
  (writes a `manual_grants` row, then Firestore `isPro`) with `adminOneoffsData`, from a script with
  `import './env'` and `PG_ALLOW_PRODUCTION=1`. The app still answers from Postgres `serve_states` until a
  recompute runs, so call `recomputeSubscriptionSubjects([id])` (`lib/api/cron/subscription-recompute.usecase.ts`)
  and check that `hasActiveSubscription(id)` returns true. Nothing changes in Stripe. On platform billing
  (`agencyPlatformBilling`) `freeClientId` does not help: it covers a client only while a client item sits on
  the base sub. Proven 2026-11-30 (lynx: cloey free plan).
- **"Upgrade failed: The agency billing account changed. Refresh before trying again."** on a client plan
  change (`POST /api/switch-subscription` 409) means Firestore `customers/<agency cus>.user_id` names a client,
  not the agency (`lib/billing/agency-billing-coordination.ts` compares it to the agency id). A client created
  before #3528 (2026-08-31) could take the agency's customer, so the webhook also stamped
  `subscriptions/<base sub>.user_id` with the client. Fix: `scripts/repair-shared-customer-links.ts --only=<agency>`
  (dry run, then `--apply`); per-client agencies are repaired only when every sub names the agency and none is a
  client seat price (#15032). Env that works from this Mac: `env -u STRIPE_SECRET_KEY
  GOOGLE_APPLICATION_CREDENTIALS=$HOME/.config/gcloud/application_default_credentials.json
  CLOUD_SQL_INSTANCE_CONNECTION_NAME=sideshift-d84ee:us-east4:sideshift-sql-east4 PG_USER=liam@sideshift.app
  CLOUD_SQL_SERVICE_ACCOUNT_JSON= PG_ALLOW_PRODUCTION=1` (the `.env.local` ADC key file is revoked: "Invalid JWT
  Signature"). Prove it with `withAgencyBillingCoordinationForCompany(client, <growth client price>, op)` where
  `op` throws at once: it gets past the gate, and the lease is released (byname: client upgrade, 12-08).
- **"Upgrade failed: A previous billing change has an uncertain result. Contact support to resolve it before
  changing plans."** (`POST /api/switch-subscription` 409, code `agency_billing_mutation_pending`,
  `lib/billing/agency-billing-coordination.ts:79`) means Firestore `users/<companyId>.agencyBillingMutation` was
  left set after an earlier switch attempt threw mid-flight, and Stripe never applied the target price or a
  `pending_update`. Check Stripe first (confirm `status=active`, `pending_update=null`, still on old price, no
  unpaid invoice). Clear it via `companiesDomainRepo.setAgencyBillingMutation(companyId, null, { kind: 'tx', tx })`
  inside `runInTransaction` with `PG_ALLOW_PRODUCTION=1`, `GOOGLE_SERVICE_ACCOUNT_JSON=`, `PG_CONNECT_TIMEOUT_SECONDS=30`
  (and cancel any stale `pending_setup_intent` + clear stale `pending_plan_switch*` metadata on the sub). Prove
  recovery with the `withAgencyBillingCoordinationForCompany` probe above. If the underlying failure is Stripe 400
  `"You cannot set payment_behavior to pending_if_incomplete when the collection method is send_invoice"` (e.g. a
  former `free_agency_client` sub converted to paid without switching `collection_method`), update the sub to
  `collection_method=charge_automatically` once it has a `default_payment_method` (#15762, #15786). Proven
  2026-12-11 (sub-account upgrade).
- **Comped agency stuck in onboarding** ("Launch client workspace" → "Choose your first client's plan" → 409
  "An existing subscription already exists for this customer. Use the switch plan flow."): its free plan sits on
  a retired agency base price, so `hasAgencyOnboardingIncludedCoverage` (`lib/api/company-misc/agency-onboarding-coverage.ts`)
  finds no `entitlements.agencyPlatformBilling` / `agencyClientItem`. Before #15316 the comp action always
  made that retired base. Fix: update the sub in place to platform `price_1UHUAtJSMO4si6D777mSNgSB` + the v2 client
  price of the same tier (delete the old item, `proration_behavior=none`), with a NEW 100% forever coupon whose
  `applies_to` lists both products (`agency_platform_v2`, `agency_client_v2_<tier>`). The old coupon covers only
  the retired product (preview without it: $999 for Scale). Set metadata `agencyPlatformBilling=true`. Check that
  `/v1/invoices/upcoming` is $0 first. The webhook then writes the client item within seconds. Since #15316,
  re-running the comp action with a new `requestId` does this move when the agency has no clients. Proven
  2026-12-09 (rev express: launch workspace loop; also WVE).
- **"Comp the top plan" on an agency** = dashboard action `admin-tools/subscription-admin:POST` with
  `create_complimentary_subscription_preview` then `_apply` (`policyKey` and `agencyTier` `scale`, `interval`
  `monthly`, `expectedPriceCents` 0). Since #15316 it makes the platform price plus a Scale client item, 100% off forever
  (before: retired Agency Scale base `price_1UG1wOJSMO4si6D7kwdFyAel`). The preview adds `priceIds` and
  `replacesSubscriptionId` to the confirmation terms, after `separateAgencySubs`. It is a money action, so each
  batch needs Liam's approval. Send preview and apply in ONE batch: the apply's `confirmationKey` is sha256 of
  `JSON.stringify({companyId, requestId, policyKey, agencyTier, interval, canonicalPriceId, canonicalProductId,
  catalogAmountCents, currency, customerId, isAgency, separateAgencySubs})` in that key order
  (`lib/api/subscription-admin/complimentary-subscription.usecase.ts` `previewOf`). 409 "Close the company's
  open subscription checkout before granting a free plan." = the agency's own abandoned onboarding checkout:
  `GET /v1/checkout/sessions?customer=<cus>&status=open`, then `POST .../<cs>/expire` with the rk key below.
  The dashboard refuses the same request body for 30 min after a 409: change `requestId` (and the key).
  Proof: Firestore `subscriptions/<sub>` active, `subscription_serve_states` family agency `entitled`
  (revexpress: comp top plan, 12-08).
- **Moving an existing per-client agency onto current platform pricing** (platform $150 + v2 client items):
  `admin-tools/subscription-admin:POST` `migrate_agency_to_platform_preview` then `_apply` with
  `{ companyId, includedClientId, includedClientTier, prorationBehavior: "none", requestId, reason }` + the
  preview's `confirmationKey` (#15155). Pick `includedClientTier` = the included client's CURRENT tier (read its own
  sub first) or it is downgraded at its renewal. "No active base subscription" = a client's `activeSubscriptionId`
  still names the agency base (pre-#3528 hijack): run `scripts/repair-shared-customer-links.ts --only=<agency>`,
  which clears it since #15197. Proven 2026-12-09 (byname: $998 → $797/mo, no charge).
- **Features** are granted with `scripts/grant-feature.ts` (`PG_ALLOW_PRODUCTION=1`). Run it from an
  up-to-date checkout: an old copy lacks the SideChat → Workflows auto-grant (lead from an earlier run).

## Find the account

The reporter's own user often has no company (an agency signs in under a separate company user). Find the
company by `users/<companyId>/members` or, failing that, `companies` by name with `is_agency`, then confirm
that its Stripe customer's invoices carry the reporter's name. A second Stripe customer on the reporter's
email can be unrelated (e.g. a referral payee).

## Checks: wrong renewal date

1. `stripe_list_for_customer <cus> subscriptions` and `invoices`: find the paid annual invoice (amount,
   `status_transitions.paid_at`, `period_end`) and the live sub (`status`, `trial_end`, `created`).
2. If the live sub was created after another was canceled, read the channel history on that date: a
   teammate's hand-made "temp fix" explains a trial length no code sets. Stripe `/v1/events` keeps only
   30 days, so an older create event cannot be read.
3. Firestore `subscriptions/<subId>` (sideshift-firestore MCP; the dashboard tool refuses this path):
   `trial_end`, `current_period_end`. This is what the page shows.

## Repair (proven 2026-11-25)

With the restricted live key (`STRIPE_SECRET_KEY` in `~/.config/sideshift/env.local`, an `rk_live_` key
that can update subscriptions; read it with grep, since `source` fails on that file):
`POST /v1/subscriptions/<sub>` with `trial_end=<paid end, unix>`, `proration_behavior=none`, an
`Idempotency-Key`, and a `metadata[...]` note naming the invoice. Then check that no new invoice appeared and
that Firestore `subscriptions/<sub>` shows the new date.

## Reply

The customer was right: say so, give the new date and that nothing bills until then. Do not explain the
hand-made sub or the deletion bug unless they ask why.
