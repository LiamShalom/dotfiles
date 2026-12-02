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
