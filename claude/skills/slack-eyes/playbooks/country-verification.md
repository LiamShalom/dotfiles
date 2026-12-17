# Country verification (verified country of residence)

Use when: a brand or creator says a creator's "country verification" is stuck on the wrong country, a creator
"verified with my US license but it still says <other country>", a creator cannot accept or apply to a campaign
that needs a verified country ("Your ID was issued in …", "Verify with another ID"), or asks to "reset her country
verification". Brands never see the ID country; the creator sees it on `/verify-residence`.

## Facts (proved 11-28, catalyst: country verification stuck)

- The verified country is `users.verifiedCountry` / `verifiedCountryReason` / `whopIdentityDocument`
  (Postgres `account_kyc_profiles.verified_country`, `verified_country_reason`, `id_document_country`,
  `id_document_type`). Rule: `lib/kyc/identity-evidence.ts` `resolveVerifiedCountry` (approved ID from the address
  country + live selfie). Display: `lib/kyc/residence.ts` `getResidenceVerification`.
- Whop's current truth: `GET https://api.whop.com/api/v1/verifications?account_id=<biz>&first=100` with
  `Api-Version-Date: 2026-08-05-1` and the repo `.env.local` `WHOP_API_KEY`. `identity_document.{type,country,status}`.
  The biz id is Firestore `users/<uid>.whop_Id`.
- **Stale stored result:** the 11-21 ID-document backfill stored wrong ID countries (e.g. NI residence permit, IN,
  ML, HT, JM) for ~1,040 creators whose Whop record holds an approved ID from the address country (mostly US driver's
  licenses). Whop sends no webhook when an approved profile's ID result changes. Before #12519 the residence GET
  never re-read a stored mismatch. 11-28: all 5,531 stored no-country rows were resynced
  (script and manifests in `~/Documents/cs/sideshift/ops-manifests/2026-11-28-residence-resync/`; copy the
  script into a fresh worktree's `scripts/` to run it). Since #12519, opening the residence page
  re-reads Whop (10 min throttle per instance).
- A creator can have two accounts with the same name; the one with the brand's contracts/applications is the one
  to fix (`job_applications.creator_id`, `contracts.contractor_id`).
- **Preferred name vs legal name on ID:** KYC writers (`lib/api/webhooks-inbound/whop-webhook/`, `lib/api/whop/user/`)
  never overwrite `users.name`; the SideShift profile/account name stays as set. Browse surfaces (`CreatorCountryHover`,
  `toCreatorCountryCheck`) drop `legalName`, while contracted/payout hover cards (`components/creators/creator-kyc-hover.tsx`)
  do show `Verified name` (`legalName`), so do not claim legal name is hidden everywhere.
- **Accepted ID types and no global override:** `resolveVerifiedCountry` (`lib/kyc/identity-evidence.ts`) only accepts
  `id_card`, `drivers`, `residence_permit`, or `passport` issued by the address country + live selfie. For `GB`, the
  live Sumsub document picker (screenshot 2026-12-12) only lists ID card, Passport, Driving licence, and Provisional
  driving licence — Whop confirmed 2026-12-12 they do not support UK eVisas / share codes (the 11 GB `residence_permit`
  rows on replica all verified by 2026-11-02). Proof of address / rental contracts do not qualify, and there is no global manual verified-country
  override (only per-campaign `residence-exception`). Also check `country` on the Whop `idpf_*`: `prefill` defaults it
  from `users.country`, so an expat who types a UK address without changing the dropdown gets their signup country.

- **iOS "Verification unavailable" + "Try again" loop** on an `id_country_mismatch` creator = iOS 2.30 or older: its
  `ResidenceVerification.swift` title switch has no `id_country_mismatch` case and `canStart` excludes it (added in
  mobile #406, shipped 2.31). Check the app version in PostHog 202481 (`properties.$app_version` by distinct_id); the
  fix is updating the app. A visa / foreign passport for a resident is not accepted by design (support-agent prompt).

## Checks

1. Find the creator (`persons.name`, email), then `select verified_country, verified_country_reason,
   id_document_country, id_document_type, country from account_kyc_profiles where person_id='<uid>'`.
2. Read Whop's verifications for the biz. Whop says an approved ID from the address country while we store a
   mismatch: run the resync script for `--user <uid>` (dry run, then `--execute` with the prod PG flags), then
   re-read Firestore and the replica.
3. Whop still holds the foreign ID: the creator must reset and verify with a local ID (web `/verify-residence` →
   "Verify with another ID", iOS Profile → Wallet → Withdraw → ••• → Reset account).

## Waiving the country for one creator (brand asks "approve her on our UK campaign")

- Dashboard action `admin-tools/residence-exception:POST` `{contractId, action: grant, reason}` runs at once (no
  approval card). The exception is stored per company + campaign + creator (`lib/api/creator-residence/exception.usecase.ts`),
  and the apply, invite-sign and invite-link paths all honour it.
- The action needs a contract. A **program invite link** (`/program-invite/<token>`, POST `/api/programs/invite/[token]`,
  `lib/api/campaigns/tail/invite-token-post.usecase.ts` ~226) checks the country BEFORE it creates a contract and
  answers 403 with the residence failure, so an unverified creator who opens the link never gets a contract and the app
  loops back to "Verify country" (dealseek: eva, 12-08). Since #15189 the same action also takes
  `{campaignId, creatorId, action, reason}` (company from the campaign): grant that way, no contract or brand step
  needed (proven on prod 12-09). A direct invite from the campaign also creates a pending contract
  (`inviteCountrySelection` in `lib/kyc/invite-country.ts` blocks only a verified-elsewhere country).
- The brand's "email on file" can be a different account than the one holding the contract: search `persons.name`
  and join `contracts` for the company.

## Reply

"fixed, her country now shows <country> verified. she can accept the contract now", with no cause unless asked.
