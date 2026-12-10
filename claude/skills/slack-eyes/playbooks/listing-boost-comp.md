# Listing boosts: who sees them, what they delivered

Use when: a brand asks who sees a boosted campaign, whether a boost tier favors bigger creators, how to require
linked TikTok or Instagram accounts from applicants, or what a boost delivered (impressions, clicks, applications).

- Products (`lib/boosts/`): tiers Pro/Elite multiply the listing's match score in every creator's For You feed
  (`DEFAULT_BOOST_TIER_MULTIPLIERS` pro 1.1, elite 1.2, `boost-tier-policy.ts`); Spotlight is a shared weekly pool,
  minimum $500 a week, drawn per creator weighted by spend (`spotlight-pool.ts`); the old Max Visibility bundle
  (Top Feed, Staff Pick, one Priority Push) is bought with boost credits. No boost filters by followers, niche or
  linked accounts.
- What a listing bought: the job doc (`jobs/<jobId>`, field `boosts`) and its Stripe payment intents;
  `campaign_boosts` holds tier purchases only. The job id is not the campaign id.
- Delivery: `listing_events` (one row per creator per day: `seen_at`, `opened_at`, `seen_surface`) and
  `job_applications.created_at`, both by `job_id`. Days are UTC.
- Requiring linked accounts: the switch "Verify creator accounts" (`setting_handle_oauth_platforms`) applies only to
  UGC and influencer campaigns (`campaignTypeVerifiesAccounts` in `lib/platforms.ts`). A paid-ads campaign offers
  only "Require ads access from creators". No minimum-follower setting exists.
- Upsell revenue questions ("upsells dropped after the tier change"): pull Stripe with `payment_intents/search`
  on `metadata['type']` (`boost-credit-topup`, `boost-credit-purchase`, `boost-tier-purchase`,
  `boost-spotlight-purchase`, `job_post`, `recruitment-invites`); listing every payment intent is too slow. Before
  #11107 (merged 2026-11-22 16:27Z) boosts were paid with $125 credits bought in the boost window; the top-up carries
  `companyId` but no job. A credit spend shows only as `jobs/<id>.boosts.<sku>.history[].appliedAtMs`. Tier and
  Spotlight bookings, and comps (`source: comp`, actor `spotlight-launch-seed` gave 28 brands 59 free Spotlight weeks
  at launch), are in `boostProcessedPayments`. Check comps against past buyers before calling a drop lost demand.
- Comping a boost ("can you boost X's campaign"): dashboard action `admin-tools/company-overrides:POST` with
  `comp_boost_tier` { jobId, tier elite, weeks 4, requestId } (or `comp_spotlight`). It writes
  `jobs/<id>.boosts.tier.segments[]` with `source: comp`; check that row after. A campaign can have duplicate job
  docs: boost the one creators see (`listing_events` count by `job_id`). Proved 2026-12-10, HiStrips.
