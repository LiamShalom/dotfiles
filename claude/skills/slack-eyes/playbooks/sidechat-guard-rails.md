# SideChat guard rails (Instagram restrictions, unwanted DMs)

Use when: a creator's Instagram account got restricted ("You can't interact with certain accounts", "We added a
restriction to your account") after SideChat DMs, a commenter replied angrily to a SideChat DM, a SideChat button tap
does not send the link, or a teammate asks for "guard rails" so SideChat stops messaging people who did not ask.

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

## "Automations show failed" / "comments not replied to" (next percent media, 2026-12-04)

- SideChat runs as a workflow `sidechat_<campaignId>`; sends run in the Vercel cron `/api/cron/workflow-engine`, not the
  `instagram-comment-dm` job. Per-run state: `workflow_engine_run_summaries` (status, problems, reason_code,
  waiting_node_id) and steps in `workflow_engine_runs` (node `sc_open_main` = DM, `sc_reply_main` = public reply,
  `sc_wait_main` = wait for their answer; `fired` reason `sideChatComment ig:<account>:<comment>`). Read them with the
  cloud-sql read-replica MCP (`sql=`); internal-dashboard `postgres_query` is refused on the SideChat tables.
- A run marked failed with the DM sent = a soft failure: the public comment reply did not post
  (`public_reply_failed`, `instagram_comment_dm_deliveries.public_reply_status='failed'`) or the person opted out.
  The public reply is never retried (`workflow-send.usecase.ts` sendPublicReply). Its reason is only in the
  `comment_dm_public_reply_failed` warn line, which neither GCP logs nor `vercel logs --query` returned.
- `Send DM: request_budget` waits are our 12/min pacing (`budget.data.ts`); they resume and send.
- Check the workflow's trigger before blaming keywords: a SideChat workflow can be set to "Any comment", and then
  `campaigns.setting_comment_to_dm.keywords` do not apply (a reply blamed keywords and had to be taken back).
- Per-comment lag: `workflow_engine_timers.scope->'trigger'` has commentText, commentedAt, consentId,
  providerAccountId; compare with `createdAtMs`. Runs with no row = comment not picked up yet.
- Late or missing runs: the webhook logs `comment_dm_webhook_sidechat_error {stage:'comment_fetch', code:'request_budget'}`
  (Vercel: `vercel logs --cwd /tmp --project sideshift-web --environment production --query <providerAccountId>`; the
  query matches inner log lines), and the poller (`instagram-comment-dm` job, gcloud `jsonPayload.consentId=…`) visits
  each consent about every 2 h (~40 consents a pass, ~961 enabled). On 12-04 every visit for one account ended
  `request_budget` within seconds. Rate-limit buckets live in `chat_private.rate_limit_windows`
  (subject `comment-dm:` + sha256 of `instagram:<appId>` (2/s) or `instagram:<appId>:<account>:<endpoint>`; rows
  expire within ~35 s, so sample during a failing pass). The app-wide 2/s and the 30 reads/min were SideShift-made
  (Meta's limits are per account) and #14332 removed them; only 12 sends/min per account (Meta: 750 private
  replies/h) and the Meta usage-header hold remain.

## Creator cannot connect Instagram for SideChat (mode mobile, 2026-11-30)

- System message "the campaign needs an Instagram sign-in for <handle>, and no Instagram sign-in is connected; a handle typed by hand is not enough": the contract's live Instagram (`contract_social_profiles`, `oauth_verified_at` null) differs from the username she signed in with (`creator_social_oauth_accounts.username` joined via `creator_social_oauth_grants.id = grant_id`, `grants.creator_id`). She connects Instagram while logged in as the contract's account.
- iPhone video: Connect on `/audience-connect/instagram` → Instagram app opens on "El perfil que estás buscando no existe". Cause: `instagram.entry.ts` built `https://www.instagram.com/oauth/authorize` (no slash); Instagram's AASA excludes only `/oauth/authorize/*`, so the bare path falls to its `/*` and opens the app. Fixed in #12690 (trailing slash). Native connect uses ASWebAuthenticationSession and was never affected, so "connect from the app's Connected Accounts" is the workaround.
- Still failing after #12690 (wheelz, 12-01): the failing tries were iOS app 2.30 build 651 (PostHog 202481 `deep_link_opened` whopChat right before), with `returnTo` `/audience-connect/instagram…` = the web page in the app's web view, where the Instagram app still takes the sign-in over. Mobile #494 (merged 12-01) routes `/audience-connect/instagram|tiktok` to the native connect; it reaches creators only with the next iOS release. Until then: open the link on a computer (successful connects from these links since 11-30 came from Mac/Linux Chrome and Firefox, PostHog 633691). Do NOT switch the server link to `/connect/instagram`: 2.30's native `/connect` treats an already-connected account as done (comment in `commentDmReconnectUrl`), so it never asks the SideChat permissions.
- Funnel query: decode `creator_social_oauth_states.signed_state` (base64 JSON, part before `.`) and split by `returnTo like '/audience-connect%'`; finished = `consumed_at` set. 11-23..11-30: 66/332 (19%) vs ~40% elsewhere.
- SideChat only answers comments left after it was switched on (`pass.usecase.ts:112`, `message-trigger.usecase.ts:77`). No per-creator "SideChat live" view exists in the brand app (11-30).
- Scope: Mode Mobile runs campaigns on several company ids (R0g337…, PBhTrw…, BLR4…); the channel's saved scope covers only one, and the watcher refuses replies stating another's data. Widening it is Liam's `slack-eyes.mjs --accounts`.
- Wrong Instagram connected: do NOT tell creators to disconnect or "Replace account" (that ends a connection other campaigns may use; 3,747 creators keep several Instagram accounts connected, 11-30). The brand sends "Request connection" from the creator's profile (or "Request connections" in bulk on the Creators page): the DM link pins the contract's handle, and a different account fails with "Meta sent us a different Instagram account" (`instagram.entry.ts` audienceRequest check). Refused when the handle is already connected or asked within 7 days.

## "Connected but messages aren't coming through" (mode mobile, 2026-12-05)

- Sort each creator first: contract handle (`contract_social_profiles`, platform instagram, not retired) vs that username's
  `creator_social_oauth_accounts` -> grant. Three groups: (a) connected with only `instagram_business_basic` +
  `manage_insights` (no `manage_messages`/`manage_comments`) = SideChat can never run, creator reconnects and allows
  messages; (b) grant `needs_reauthentication` (`meta_token_invalid`) = login expired; (c) handle with no oauth account
  at all (extra or wrong accounts). Creators often have 5-15 IG accounts; only the contract handle matters.
- For connected ones, runs per creator: `workflow_engine_run_summaries` join `persons` on `creator_id`. Contracts join
  persons on `contractor_id` (contracts.creator_id is NOT persons.id). Provider account per creator: `workflow_engine_runs`
  node `sc_start` reason `sideChatComment ig:<account>:<comment>`.
- Late DMs, proof per account: `vercel logs --project sideshift-web --environment production --query <providerAccountId> --since 48h`
  shows `comment_dm_webhook_sidechat_error stage comment_fetch code request_budget` for the comment, then the run's
  sent time is hours later (poller). Until #13991/#14247 (deployed ~01:00Z 12-05) the webhook dropped 50+ comments
  per 2 h this way; 0 from 01:00Z to 06:00Z with live traffic. Count with `--since/--until` 1-hour windows (the CLI caps
  at 50 lines per call; it is slow, run it in the background).
- "Can't connect their other accounts": `creator_social_oauth_states` (decode `signed_state`, `returnTo` has the handle)
  shows Instagram starts never consumed, and `vercel logs --query <creatorId>` shows `oauth_start` + `oauth_struggling`
  with no `oauth_callback` at all = they never came back from Instagram (an error or a cancel would log a callback).
  A creator with a grant gets `force_reauth=true` (`instagram.entry.ts` addsAnotherAccount), so Instagram asks for that
  account's own login; Meta refuses personal (non-professional) accounts. Reply with those two steps.
- Newer timers have an empty `scope.trigger`, so the lag query only works on older runs. `workflow_engine_fired.outputs`
  has `sentAt`, not the comment time.
- "Replied in French/another language": read `sidechat_post_languages` (platform, `post_key` = IG shortcode). A
  `caption` row wins forever (the save only upgrades null or caption→transcript), so a wrong answer must be fixed in
  the row. The nano model read `Comment “TLDL” for the link` as French (#14750 adds a prompt line; live: CTA captions
  en 3/3, French `Comment faire…` stays fr). Reproduce with a temp vitest file that calls the real `detectCaptionLanguage`
  (OPENROUTER_API_KEY from .env.local; `--reporter=verbose --silent=false` to see logs). Fix rows with a one-off
  script (`getDb`, update only where still fr/caption, `writtenByKind: 'manual-script'`); even a dry run needs
  `PG_ALLOW_PRODUCTION=1` on the command line. 4 such rows fixed 12-07.

## "Lots of runs failing, no DMs" right after creators turn SideChat on (amboras, 2026-12-04)

- Count by reason first: `workflow_engine_run_summaries` by `reason_code` for the company's `sidechat_%` workflows
  (read-replica MCP; `instagram_comment_dm_deliveries` and `_consents` are refused there too).
- `answered_elsewhere` = Meta subcode 2534023 (`ports.ts` classifyMetaError), the comment already had a private reply. It
  spiked platform-wide from ~90/day to 1,100+/day on 12-03 as new brands' creators turned SideChat on. Not our own
  double send: no other SideShift run sent to those comment ids (join `workflow_engine_runs` fired reason
  `sideChatComment ig:<account>:<comment>` across all companies).
- Why so many: Instagram SideChat answers any comment inside Meta's 7-day window (`run.usecase.ts` answersFrom), so
  turning it on sweeps the backlog. Lag = `run_summaries.started_at` minus `workflow_engine_timers.scope->'trigger'->>'commentedAtMs'`:
  median ~2.6 days for Amboras, still 1-4 days a day later. Most old comments were already answered.
- `consent_changed` bursts: check `contracts` ended that day (`ended_by='company'`, "Creator removed"): the brand removed
  creators. A whole-account `reconnect_required` or `comment_ineligible` streak is one creator's account.

## Send DM fails `variable_missing` on a trigger variable (storytale, 2026-12-05, #14326)

- The run's subject never holds the commenter's handle (`pollers/sidechat.ts` `sideChatSubject` sets `commenterUsername: ''`, because read-only logins can read timers). Before #14326, every DM with `{{@trigger.commenterUsername}}` failed. After it, the send reads `comment_dm_events.sender_username` by the comment key (`readSideChatCommenterHandle`).
- To count failures: `workflow_engine_run_summaries` grouped by `reason_code` for the `workflow_id`. To prove the handle exists: `audience_handle` on the same rows. `comment_dm_events` and `instagram_comment_dm_consents` are refused on the replica MCP and in `postgres_query`.
- A handle with a dot (`jane.doe`) still fails with `variable_has_link`: the send's link check (`variableValue` in `workflow-send.usecase.ts`) refuses it, as it does for `{{creatorUsername}}`. That was about 19% of one workflow's commenters.
- Since #14724 (2026-12-07): a commenter handle that is missing or that the link check refuses becomes "there" (`COMMENTER_FALLBACK` in `actions/sidechat.ts`), and a translated DM leaves the name out (`standInTokens`, `withoutTokens`). The link check is unchanged: `sam.k` or `a.b.c` still pass it and are sent as written.
- "Another app already replied" (`answered_elsewhere`) is Meta error subcode 2534023 ("The comment you are trying to reply to, already has a reply", `classifyMetaError` in `lib/api/instagram-comment-dm/ports.ts`). Meta does not name the app: Instagram webhooks carry no `app_id` (echoes are only `is_echo`) and Conversations API messages have no app field, so SideShift cannot attribute it to ManyChat per comment. Count: `instagram_comment_dm_deliveries` where `error_code='-1/2534023'` (10,968 in the 7 days to 2026-12-07, 103 creators). In Runs it is a benign stop (group skipped), not a failure; since #15003 (2026-12-07) it reads "Sent by another app (like ManyChat)".

## "How does a creator connect a second Instagram for SideChat?" (dragon notes, 12-08)

- In the iOS app (2.30), a creator who already has one Instagram connected cannot add a second one. On the Profile → Accounts page, the connected Instagram row offers only Replace account or Disconnect (`CreatorSocialOAuthAccountRow.swift:157,315`). The campaign's Add an account flow shows a handle already on the campaign as "Already on this campaign" (`ManageHandlesFlowView.swift:674`).
- Use the brand's request instead. The brand opens the creator from the Creators page. The creator detail modal's Audience section shows "Request connection" on a handle that is not connected (`components/creators/detail-modal/creator-audience-section.tsx:187`). The creator gets a link in chat (`creator_connection_requests.channel='dm'`). Since #14935, that link forces a fresh Instagram sign-in.
- Proof that this works: on 12-07 and 12-08, ten creators who already had a different Instagram connected received a request, and the requested account then appeared as a new `creator_social_oauth_grants` row. The older grants stayed `connected` for 4 of 5 checked creators. (Query: join `creator_connection_requests` with a later grant whose account username equals the requested handle.)
- The shared SQL bridge works when the read-replica MCP tool is gone: POST `tools/call execute_sql` to `http://127.0.0.1:47801/mcp`.
- "SideChat taps never show in the brand's AppsFlyer" (mode mobile/TLDL, 2026-12-08): every tap does reach their OneLink (`/go` is a plain 302 to `comment_dm_links.target_url`; curl the OneLink with an iPhone Instagram UA → 301 to the App Store). Cause was a setting on the brand's OneLink template that dropped clicks carrying extra params; Haven turned it off and installs flowed. Since #14944/#15102 OneLink targets carry only af_channel=sidechat, af_sub1 post, af_sub2 handle, af_sub3 campaign (no utm). We cannot read their AppsFlyer: give exact tap times + the landed URL and let them check raw clicks.

## "No DMs for days, then a burst of `comment_ineligible`" (storytale: sidechat gap, 2026-12-08)

- A gap with no deliveries: search the poll job's logs (`logs_search_services`, service `instagram-comment-dm`, text = the consent id, 6 h windows). Each pass logs `comment_dm_run` (with `recorded`) or `comment_dm_error` with a `code`. `reauthorization_required` on every pass means `commentDmData().credential()` found no usable grant (`grants.status='connected'`, account `available`, token unexpired: `lib/api/instagram-comment-dm/data.ts`). The webhook path needs the same `connected` grant, so nothing is read while it lasts.
- When the creator reconnects, the next pass reads the backlog at once: every `comment_dm_events` row has one `created_at` (the pass time), whatever its `occurred_at`. The engine then fires every comment in one burst. The workflow send path has no account-level streak stop (legacy `run.usecase.ts` stops after 2 `invalid`/`ineligible` in a row), so one refusing account fails every comment.
- `100/2534025` is not comment age when fresh comments fail too: compare the `comment_dm_events` `occurred_at` and `created_at` of the `written_by_kind='webapp'` rows (webhook, seconds old) with the delivery `created_at`. Accounts with 100% 2534025 exist outside one job (12-08: 4 creators with 30+ attempts and 0-3 sent). The account-side cause is not readable without a Meta call on the creator's token.
- "The post has not been read yet" from Post has hashtag on a SideChat run = no `posts` row for the keys `storedPostKeys` makes (the Graph media id, plus the shortcode from insight captures on the poller path). Since #15193 it is a transient Unknown: the If is held and checked again 3 times, 10 min apart, before Couldn't decide.
- Since #15247 (2026-12-09): two 2534025 answers in a row on one campaign hold that account's opening DMs there for 30 min (rate-limit hold `refusing:<platform>:<account>:<campaign>`); held runs show `reason_code='account_refusing'` in `workflow_engine_run_summaries` and wait, never drop, until Meta's 7-day window. Back-to-back 2534025 pairs are a real signal: 322 pairs in 38,631 answers on mostly-sent consents in 7 days, chance gives ~14. Refused DMs log `comment_dm_meta_refused` with Meta's message, but Vercel kept only 10 info lines of the webhook request that refused one, so that line may not be findable there.
- One account refused 100% (2534025) with a reporter's "it didn't trigger": first match the reporter's test comment with a Graph read of the post's comments (their stated time can be off by an hour or more); it may have arrived and be waiting on `account_refusing`. Then prove it account-side with the creator's own token (Liam OK'd this for such cases, 12-11): decrypt with `CREATOR_SOCIAL_OAUTH_TOKEN_ENCRYPTION_KEY` from Secret Manager (`gcloud secrets versions access latest`), token row from `creator_social_oauth_grant_tokens` (pattern: `scripts/test-instagram-audience-insights.ts`, PG via the ADC recipe). `GET /me`, `/{id}/subscribed_apps`, `/me/conversations` all fine while a hand-sent private reply on a fresh comment still answers 2534025 = Meta refuses the account itself; ask the creator to check Instagram's Account status. Never print the token.

## Button tap on the opening DM never sends the link (2026-12-14, #16134)

- Screenshot shows the opening DM's button tapped one or more days after it was sent ("Send me the link" repeated, creator writes "Press the button", no reply).
- Before #16134: `sc_wait_main` (`Wait for reply`) closed after 23 h (`No reply before the wait ended`), marking its timer `done`. `resumeSideChatReplies` (`lib/api/instagram-comment-dm/workflow-start.usecase.ts`) checked `pendingTimers` only, so any button tap after 23 h was dropped as `sidechat_tap_unanswered { reason: 'no_open_wait' }` even though tapping a postback button opens a fresh 24 h Meta window and `events.data.ts` keeps messages for 7 days (`COMMENT_DM_CONVERSATION_WINDOW_MS`).
- Since #16134: when a workflow tap (`cdm:<deliveryId>:<nodeId>`) finds no open wait (or arrives past `expiresAtMs`), `resumeSideChatReplies` reads `claimedOrDoneTimers` and, within 7 days of delivery creation for an unanswered wait on an active workflow and non-opted-out recipient, calls `resumeEndedReplyWait` (`lib/workflows/engine/engine.ts`). A create-only claim timer `<deliveryId>:<waitNodeId>:late:reply` ensures the Replied path sends once; logs `sidechat_late_tap_answered` (ids only), and duplicate/expected drops log at info (`late_tap_taken`, `wait_answered`, `opted_out`, `outside_store_window`).
- Note on `onFalse` follow-up DMs: a brand workflow with an unprompted `Send DM` on `sc_wait_main.onFalse` fails with `no_new_reply` (Meta forbids unprompted DMs outside an active 24 h reply window) and does not block a later button tap from taking `onTrue`.
- Check prod logs: `vercel logs --cwd /tmp --project sideshift-web --environment production --query "sidechat_tap_unanswered" --since 6h` or `"sidechat_late_tap_answered"`. Check run timers: `workflow_engine_timers` for `id LIKE '<deliveryId>:%'` and `workflow_engine_runs` for `run_id`.

## `account_refusing` backlog on a working account (2026-12-15, #16735)

- Before #16735: 2 consecutive `100/2534025` refusals held the account for 30 min (`holdCommentDmRefusingAccount`). Working accounts with ~25–58% per-comment Meta ineligibility hit 2-in-a-row ~32% of the time and re-tripped on a single refusal after the 30-min hold expired, throttling them to ~80 sends/day while building thousands of queued `account_refusing` runs. Held retries also sat ahead of `Wait for reply` timers and wrote ~281k duplicate `waiting`/`resumed` rows in 24h (~87% of `workflow_engine_runs` writes).
- `100/2534025` is NOT caused by ManyChat (`-1/2534023`): accounts with 0 `2534023`s still hit 25–57% `2534025`, and a read-only Graph probe (`/{commentId}`, `/me/conversations?user_id=...`) on Brandon Tien's failed `2534025` comments showed live, top-level, non-hidden comments with 0 public replies and empty DM threads (`recentMsgs: []`). Failure rate was also flat across comment age (`<1m` through `>24h`) when measured at the actual send step (`workflow_engine_runs.at`, not `workflow_engine_run_summaries.finished_at` which includes the 23h `Wait for reply` duration).
- Since #16735 + #16918:
  - `COMMENT_DM_REFUSING_STREAK = 20` over the 24h window (`lastCommentDmAnswers(..., 20)`). Across 7 days of prod data, all 11 working partial-ineligibility accounts maxed out at streaks of 10–14 (0 of 11 hit 20; at threshold 10 Brandon still tripped once and re-held on 1-comment probes for 2.5h), while every genuinely refused high-volume account hit streaks of 26–200+; keeping 24h still probes 1 comment/30m until a send succeeds.
  - `claimDueTimers` (`store.ts`) and `fairOrder` (`engine.ts`) prioritize non-held timers (`Wait`, `Wait for reply`, `Approval`, normal retries) ahead of rate-limit-held retries within each company, keep `request_budget` FIFO, and drain `account_refusing` backlogs newest comments first (`commentedAtMs DESC`).
  - Repeated `account_refusing` holds back off per consecutive reason (`sameHoldCount` → `refusingHolds`) from 30m → 1h → 2h → 4h (capped inside Meta's 7-day window whenever >30m remain), and `resumeTimer` skips appending duplicate `resumed`/`waiting` rows when an `account_refusing` timer immediately re-hits the same hold with no new evidence.

## "Keeps flagging as needing a reconnect" (mode mobile, 2026-12-16)

- The brand's "needs reconnect" reads the grant of the contract's handle (`deriveAudienceState`, `lib/analytics/pg/creator-audience-profile-query.ts`), not the creator's single `creator_social_oauth_connections` row, which the newest account overwrites. Trust the grant.
- `meta_token_invalid` with `written_by_kind='instagram-insights-reauth'` = the insights job got Meta code 190 (`isDeadOauthToken`). Prove the reason with a read-only `GET graph.instagram.com/v23.0/me` on the stored token (temp script in `scripts/` using `decryptCreatorSocialOauthToken`; key via `gcloud secrets versions access latest --secret=CREATOR_SOCIAL_OAUTH_TOKEN_ENCRYPTION_KEY`; PG via the ADC recipe; delete script and key file after). 12-16 answer: code 190, subcode 0, "The session has been invalidated because the user changed their password or Facebook has changed the session for security reasons." Meta's side; no refresh brings it back.
- Death time: last `creator_video_insight_snapshots` row for the account (`platform, provider_account_id` index) before the grant's `status_changed_at`.
- Do NOT blame "connecting another account" from correlation: TikTok sign-ins show the same 2-3x lift before IG deaths as Instagram/Facebook sign-ins (any connect seems to trigger a pass that finds an already-dead token).
- SideChat stops for that account: no `workflow_engine_run_summaries` for the creator after the death.
- "I send the reconnect and she never gets it": check `operations` (kind `audience.request`, company) and its `operation_items`. A skipped item with `not_eligible` "recently requested" = the 7-day cooldown from an earlier `creator_connection_requests` row. Before #17432 (12-16) Instagram/TikTok kept that cooldown even after the creator answered it with a sign-in; now a `needs_reauthentication` grant whose `authorization_verified_at` >= the last ask has no cooldown (`oauthRequestCooldownEndsAt`). Role `readonly` cannot read `authorization_verified_at`; use `analytics_reader`.

## "Request SideChat permissions" says everyone was asked, but creators are missing

The ask reaches only a contract handle with a live sign-in (`lib/api/analytics/sidechat-permission-request.usecase.ts`, the `not connected yet` refusal). Since #17490 (live 2026-12-16) the dialog counts creators who never connected the contract handle (`sideChatUnconnectedHandles` in `lib/creators/oauth-scopes.ts`) and points the brand to Request connections on a selection or a row's ⋯ menu. A creator who connected a different Instagram than the contract handle counts as not connected.
