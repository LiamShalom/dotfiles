# SideChat guard rails (Instagram restrictions, unwanted DMs)

Use when: a creator's Instagram account got restricted ("You can't interact with certain accounts", "We added a
restriction to your account") after SideChat DMs, a commenter replied angrily to a SideChat DM, or a teammate asks
for "guard rails" so SideChat stops messaging people who did not ask.

## Facts (checked 2026-11-25, #12242)

- Already in place: 12 DMs a minute per account (`lib/api/instagram-comment-dm/budget.data.ts`), a 10-minute hold
  after a Meta throttle, SideChat off on an `instagram_restricted` account until re-sign-in (`restriction.ts`),
  opt-out on a refusal reply (`refusals.ts`, `classifyReplyIntent` in `packages/workflow-flow/src/text-match.ts`),
  Meta's own refusal for people who cannot get DMs (code 100/2534025, `ports.ts`).
- Since #12242: an everyday-word keyword (now, buy, link, shop, dm, plurals, `EVERYDAY_WORDS`) starts a DM only
  when the comment is that keyword (`startsSideChat`). Translated keywords follow their source keyword. Clear
  hostility (fuck you, stfu, "don't care" without asking for the link) is a refusal.

## Checks

1. Creator id: `creator_social_oauth_accounts` (username) -> `grant_id` -> `creator_social_oauth_grants.creator_id`.
2. Sends: `instagram_comment_dm_deliveries` by `creator_id` (the readonly role can read status, error_code,
   trigger, template_id, created_at only; consents and comment_dm_events are refused).
3. Campaign keywords: Postgres `campaigns.setting_comment_to_dm` (not Firestore `programs`).

## Shipping a matcher change

- Vitest reads `@sideshiftapp/workflow-flow` from `dist`: run `npm run build --workspace=@sideshiftapp/workflow-flow`
  after each edit, or the tests run old code.
- The 5-minute poller is the `instagram-comment-dm` Cloud Run job: dispatch `deploy-instagram-comment-dm.yml` on
  main after merge and approve its `cloud-run-prod` gate. A pending migration holds the web deploy ("Production
  schema applied"); a REVOKE in it makes `--agent-confirmed` refuse, so it needs Liam's OK.
- Runs exiting 1 on one account's Meta code 10 are old noise (about 3 of 60 runs), not a deploy failure.

## Creator cannot connect Instagram for SideChat (mode mobile, 2026-11-30)

- System message "the campaign needs an Instagram sign-in for <handle>, and no Instagram sign-in is connected; a handle typed by hand is not enough": the contract's live Instagram (`contract_social_profiles`, `oauth_verified_at` null) differs from the username she signed in with (`creator_social_oauth_accounts.username` joined via `creator_social_oauth_grants.id = grant_id`, `grants.creator_id`). She connects Instagram while logged in as the contract's account.
- iPhone video: Connect on `/audience-connect/instagram` → Instagram app opens on "El perfil que estás buscando no existe". Cause: `instagram.entry.ts` built `https://www.instagram.com/oauth/authorize` (no slash); Instagram's AASA excludes only `/oauth/authorize/*`, so the bare path falls to its `/*` and opens the app. Fixed in #12690 (trailing slash). Native connect uses ASWebAuthenticationSession and was never affected, so "connect from the app's Connected Accounts" is the workaround.
- Still failing after #12690 (wheelz, 12-01): the failing tries were iOS app 2.30 build 651 (PostHog 202481 `deep_link_opened` whopChat right before), with `returnTo` `/audience-connect/instagram…` = the web page in the app's web view, where the Instagram app still takes the sign-in over. Mobile #494 (merged 12-01) routes `/audience-connect/instagram|tiktok` to the native connect; it reaches creators only with the next iOS release. Until then: open the link on a computer (successful connects from these links since 11-30 came from Mac/Linux Chrome and Firefox, PostHog 633691). Do NOT switch the server link to `/connect/instagram`: 2.30's native `/connect` treats an already-connected account as done (comment in `commentDmReconnectUrl`), so it never asks the SideChat permissions.
- Funnel query: decode `creator_social_oauth_states.signed_state` (base64 JSON, part before `.`) and split by `returnTo like '/audience-connect%'`; finished = `consumed_at` set. 11-23..11-30: 66/332 (19%) vs ~40% elsewhere.
- SideChat only answers comments left after it was switched on (`pass.usecase.ts:112`, `message-trigger.usecase.ts:77`). No per-creator "SideChat live" view exists in the brand app (11-30).
- Scope: Mode Mobile runs campaigns on several company ids (R0g337…, PBhTrw…, BLR4…); the channel's saved scope covers only one, and the watcher refuses replies stating another's data. Widening it is Liam's `slack-eyes.mjs --accounts`.
- Wrong Instagram connected: do NOT tell creators to disconnect or "Replace account" (that ends a connection other campaigns may use; 3,747 creators keep several Instagram accounts connected, 11-30). The brand sends "Request connection" from the creator's profile (or "Request connections" in bulk on the Creators page): the DM link pins the contract's handle, and a different account fails with "Meta sent us a different Instagram account" (`instagram.entry.ts` audienceRequest check). Refused when the handle is already connected or asked within 7 days.
