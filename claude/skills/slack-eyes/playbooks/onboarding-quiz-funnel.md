# Onboarding quiz funnel

Use when: a teammate or growth partner flags a drop in the brand onboarding quiz ("reached the
paywall", "research finished", "fallback screen") between two date ranges and asks whether a
release broke it.

## Events (PostHog project 633691, `mcp__posthog__exec call execute-sql`)
- Goal pick: `fl_s0_goal` (`goal`: cheaper_ads, organic_scale, influencer_posts).
- Site typed: `fl_s1_site` (`mode` = app for the app picker).
- Research landed: `fl_s2_research_done` (`thin`, `domain`). The `domain` is the researched one.
- Screens: `onboarding_screen` with `screen` = website, research, confirm, fallback, plan, building,
  s11_sort, s13_launch. Confirm/fallback Continue: `fl_s3_confirm` / `fl_s3b_fallback`.
- Paywall: `onboarding_launch_paywall_viewed` (not `paywall_viewed`, which is the creator app).

## What settles it
A daily aggregate shows a step but not the cause. Do a per-person funnel (group by distinct_id,
maxIf per step) split by period AND by the research `domain`. On 2026-12-04 this showed that
social-platform domains (tiktok.com, instagram.com, youtube.com, facebook.com) went from 100% confirm
to 100% fallback on Nov 11 (paywall 81% to 20%), while other domains were flat at the research step.
Cause: #9575 refused the platform's researched name on the client. Fix: #13837 (research judges a
platform page by its host, `PLATFORM_HOSTS` in `lib/onboarding/research.usecase.ts`).

## Pitfalls
- Vercel log search fails (ExceedsBillingLimitError), so outage windows come from PostHog: count
  `thin` per hour. Nov 15 13:00 to 22:00 ET was 100% thin (cause not traced).
- Plan to paywall also slid slowly from 76% to 57% over Nov 2 to Dec 1. That is a separate trend,
  not the Nov 11 step. Split the funnel by step before you name one cause.
