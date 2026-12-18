# Facebook connect (creator OAuth)

Use when: a creator or brand reports a Facebook connect error, a Facebook insights or audience request,
"personal profiles cannot be connected", "Meta sent us a different Page", a contract held on a Facebook
account, or a brand asks to let a creator skip Facebook. The error is often only in the screenshot, so
read the files before you decide this playbook does not fit.

Facts below were checked on `origin/main` and the read replica on 2026-11-17. Code moves: if a file or
line here no longer matches, fix this file (step 7 of the skill).

## The rule for this topic: prove, then reply once

On 2026-11-17 every Facebook run posted a guess first, and then the customer got one to three
"small correction" replies (eva, sasha, jeweliana, hive scales). The checks below take five queries or
fewer. Run the ones for the error, then post one reply. Never say what kind of account someone has
(Page or personal profile) unless they said so or the data shows it: a Facebook ID alone does not tell.

## How the flow works

- **Only a Facebook Page connects.** The signed-in Facebook user must have the `CREATE_CONTENT` and
  `ANALYZE` tasks on the Page (`canPostAs` in `lib/api/creator-social-oauth/providers/facebook.entry.ts`).
  A personal profile never connects, Professional Mode included.
- The sign-in opens a private browser session, so Facebook asks the creator to log in again. They can
  log in to a different Facebook account than the one that manages the Page.
- The Facebook screen uses Business Login with asset re-selection: the creator must tick the Page.
- **A brand's insights request** ("Request connection") writes a `creator_connection_requests` row. Its
  `handle` is the public ID of the Page the brand asked for. The request link accepts only that Page.
- **Two Facebook ID namespaces.** `contract_social_profiles.handle` / `facebook_id` hold the public ID
  (what scrapers and links use). `oauth_provider_subject_id` holds the Graph Page ID. They differ.
  A brand can still put the Graph Page ID in a request (it is the "Page ID" a Page shows). Crawlzo
  `facebook-profile` on it returns a different `profile_id`: that is the sign. Before #10710
  (merged 2026-11-17) such a link refused the right Page with `requested_account_mismatch`; it
  now matches on the Graph ID too. A refused try's `account_discovery` line (same request id,
  2-second window) shows `postablePageCount`; the 403 never names the Page Meta sent.
- Meta's "Continue as <name>? continue with your previous settings" resends the Pages ticked last
  time. A creator who must share another Page taps Edit settings, not Continue.
- After the Pages step Meta shows a Businesses step (business portfolios, not Pages) and an Instagram
  step. Creators stop there thinking their Page is missing. Neither choice changes the Page match:
  tell them to pick any one and keep tapping Continue until it returns to SideShift. An oauth_start
  with no oauth_callback means they stopped inside Meta's screens (melaxin, 2026-11-18).
- **Tracking does not need OAuth.** Reels of a public profile or Page are scraped publicly. The
  contract `cTKIgr0UPjx4jHZmIzTT` had 68 Facebook posts (534K views) with no Facebook grant at all, and
  they appear in the brand's posts search (`lib/analytics/pg/posts-search-query.ts`). A Page connection
  adds Reel insights (audience data) and handle proof; it is not needed for posts to count.
- A campaign can require Facebook OAuth (`settings.handleOAuthPlatforms` on the campaign). Then the
  contract is held on `activation_blocked_by='accounts'` until it connects. Since #10610 the brand can
  Customize that creator's contract and remove the platform (`lib/api/contracts/held-release.ts`).
  Check which platform is missing in the data before you name it (hive scales guessed Facebook).

## Error text → what it means → how to prove it

| What they see | Reason code | Meaning |
| --- | --- | --- |
| "Facebook did not share a Page. Connect again and tick your Page…" | `facebook_page_required` | The sign-in worked, but Meta returned no Page this user can post as: no Page on that account, Page not ticked, or not full access on the Page. |
| "Choose the Facebook Page requested in your connection link. Meta sent us a different Page." | `requested_account_mismatch` | Meta returned at least one postable Page, but none is the one the brand's request names. |
| "Personal profiles cannot be connected" on the request page | none | Fixed help text on the request page (`components/creator-social-oauth/audience-connect-page.tsx`, `provider-copy.ts`), not an error. |
| "Facebook hides this Page from people who are not logged in, so we can't track it…" | `facebook_page_hidden` | Crawlzo reads the Page as `PROFILE_RESTRICTED`. Retrying does not help. Besides age or country limits, the Page setting **How people find and contact you › Allow search engines outside of Facebook to link to your Page** turned OFF causes it: gyasi: facebook page hidden error (2026-11-24) stayed restricted 3/3 after removing limits and went `OK` 3/3 (16 reels) right after turning that on. Run Crawlzo (check 6) on the Page ID in the screenshot before and after. Copy names the switch since PR #12082. |
| "This connection link is invalid or expired. Ask the brand for a new link." (request page, often "Turn on SideChat") | none (403 on `POST /api/public/audience-connect`) | The link's signed token is past its `exp` (`audience-request-token.ts` verify). Audience connect requests last 7 days on purpose (#10097); SideChat links last 30 days (manual SideChat requests only since #12615; before that, 7). Proof: `creator_connection_requests` row for the handle (`requested_at` + TTL < tap time) and the 403 in `logs_search_webapp route=/api/public/audience-connect`. Fix for the creator: the brand sends a new request (7-day cooldown per handle). An old link never revives. |
| "Open the connection link from your brand's message. If it's an older link, ask them to send a new one." with no Connect button (often two "Connect Instagram" tabs) | none | The page had no request token: it lives in one tab's sessionStorage and the page strips `?token` on load. Android's Instagram app opens the sign-in return in a NEW tab (callback referrer `l.instagram.com`), so the sign-in never finished. Proof: `creator_social_oauth_states` for the creator, every row `consumed_at` null, plus `oauth_callback outcome=ok` with her `creatorId` in `logs_search_webapp` (search the creator id, 15-min windows) and no `complete` after. Fixed by #12852 (12-01): Connect leaves a one-use copy in localStorage for the return. A SideChat Instagram link from the chat card has no `purpose=sidechat`, so its title is "Connect Instagram". |
| "Reconnect Facebook and allow access to your Pages." | `required_permissions_missing` (error code `insufficient_scope`) | The creator turned off a Page permission on the Facebook screen. |
| iOS "Add a Facebook account" step spins, then shows Connect again, no error | `facebook_account_selection_required` | Meta shared 2+ Pages and the server asked the app to pick one. iOS 2.30 (651) and older draw the Page list only once a Page is selected, so the step loops (tapcook: facebook connect spins, mobile PR #394). Fastest proof: `logs_search_webapp` text `facebook_account_selection_required` in a 2-min window hits her `connect/complete` line, which shows `appVersion`. Repair for her (sasha: facebook page shows connect again, 12-08): the "add the Page for her" script below on the held contract; the request showed `pending` for minutes, then `approved` with the Facebook profile row. Run it from /tmp with absolute imports into a current worktree (worktree add took 20+ min) and do not pipe it through `tail`. Proof: `creator_social_oauth_states` rows consumed (Meta returned), grant `updated_at` moves on every try, and the reason code as `text` in a 1-minute window on `connect/complete` hits her request. Ticking only one Page on Meta's screen marks the grant's other Pages `unavailable` (data.ts persist), so do not suggest it when other contracts use those Pages. |
| "Facebook could not be connected. Please try again." (signed in) or "The account could not be connected. Please try again." (request link) | look in the logs | The generic text. Behind it is often `page_handle_resolution_unavailable` (the public-ID lookup missed, about 1 call in 5: transient, try again) or `app_id_mismatch` (config or code defect: engineering). Find which in the log line's `reason`, `details` or `error` (check 5). |
| Creator says Facebook "keeps disconnecting every few hours" / iOS "1 thing needs you · Your posts won't count until it's fixed" or "Not connecting" returns after reconnecting while grant is `connected` and reels are tracked | `facebook_dark` (`handle_error` never settled) | `facebook-dark-reminders` writes `users/<creatorId>/notifications/facebook-dark-<contractId>-<handle>-<week>` (`type: "handle_error"`, `metadata.kind: "facebook_dark"`) as its 7/30d cadence ledger (`lib/handle-alerts/settle.ts` never deletes it). iOS (`ActiveJobCoordinator.swift:seedTrackingProblems`, `ActivityView.swift:latestHandleNotices`), Android, and Web keep the alert active until a newer `handle_recovered` exists for `(contractId, platform, handle)`. Proof: query `users/<creatorId>/notifications` with single-field `metadata.kind == 'facebook_dark'` and check for a newer `handle_recovered`. Fixed in PR #16914 (`lib/handle-alerts/facebook-dark-recovery.ts`, `connect-campaigns.usecase.ts`, `facebook-dark-reminders.usecase.ts`) which emits idempotent `facebook-dark-recovered-<errorId>` via `createNotificationWithId` on OAuth connect/reconnect and daily recovery pass without deleting the cadence ledger. Note: `creator_social_oauth_grants.access_token_expires_at IS NULL` (`long_lived_exchange_skipped`) is normal for Meta Business Login never-expiring tokens — not a disconnect. |

### Checks (read replica: `mcp__cloud-sql-postgres-read-replica__execute_sql`)

Load the read-replica tool first with ToolSearch `select:mcp__cloud-sql-postgres-read-replica__execute_sql`.
When it is missing, POST JSON-RPC to the shared bridge `http://127.0.0.1:47801/mcp` (initialize, then
`tools/call` `execute_sql`) with `Authorization: Bearer <~/.config/mcp-shared/token>`; it answered in
seconds on 2026-11-18 when spawning `mcp-shared-cloudsql.sh` over stdio hung. A creator's name is not in
`find_account`: query Firestore `users` where `name ==` the full name.
Two runs on 11-17 found that the internal-dashboard `postgres_query` refused the OAuth tables. If
ToolSearch finds no read-replica tool (it happens in headless runs), search again once with
`cloud-sql-postgres-read-replica`; if it is still missing, use the dashboard `postgres_query` for the
other tables (`contract_social_profiles`, `handle_requests`, `creator_connection_requests`), the
Firestore MCP for `contractsv2`, and say in `unproven_claims` which OAuth-table check you could not run.
Never fill the gap with a guess in the reply.

1. The creator: `find_account` (internal-dashboard) with their email gives the creator id.
2. Their Facebook grants and connections:
   ```sql
   select provider, oauth_product, status, reauthentication_reason, created_at, updated_at
   from creator_social_oauth_grants where creator_id = '<creator id>';
   select provider, username, display_name, status, provider_subject_id, last_verified_at
   from creator_social_oauth_connections where creator_id = '<creator id>';
   ```
   No `facebook` row means Facebook was never connected.
3. What the brand asked for:
   ```sql
   select platform, handle, company_id, requested_at, channel
   from creator_connection_requests where creator_id = '<creator id>' order by requested_at desc;
   ```
4. What the contracts track. The creator on a contract is `contracts.contractor_id` (set on every
   contract). `contracts.creator_id` is empty on almost all of them: do not use it. A ghost contract
   (a handle the brand tracks before the creator joins) has `contractor_id = 'ghost-<contract id>'`.
   ```sql
   select p.contract_id, p.platform, p.handle, p.facebook_id, p.connection_status,
          p.oauth_grant_id is not null as has_grant, p.oauth_verified_username, p.retired_at
   from contract_social_profiles p join contracts c on c.id = p.contract_id
   where p.platform ilike 'facebook%' and c.contractor_id = '<creator id>';
   ```
   For `requested_account_mismatch`, compare the request's `handle` with these handles and with the
   `username` of any `facebook` row in `creator_social_oauth_connections`. (`social_accounts` holds
   TikTok only: it has no Facebook rows.)
5. The attempt in the logs: `logs_search_webapp` (internal-dashboard) with the reason code as `text`
   (for example `facebook_page_required`), a window of 10 minutes or less around the time of the
   screenshot. Wider windows time out. A signed-in connect finishes under
   `/api/internal/creator/social-oauth/` (`connect/complete`, `client-report`); a brand's request link
   finishes at `POST /api/public/audience-connect`. Each line is
   `[creator-social-oauth] {json}` with `event`, `stage`, `reason`, `creatorId` and an `attemptId`
   that ties the start, callback and completion of one try together. A `facebook_page_required` with
   a successful `oauth_token_exchange` proves the sign-in worked and Meta sent no postable Page.
   Pass `since`/`until` (not `from`/`to`, which are ignored and give the last 15 minutes). Each hit shows only
   one line per request, so the refusal reason is hidden: search the `attemptId` to get the try's steps, then
   search the reason code as `text` in a 10-minute window; a hit on the same request proves it. An `oauth_start`
   with no `oauth_callback` for its `attemptId` means the creator never got past Meta's own login.
   Instagram links work the same way: `instagram.entry.ts` refuses any signed-in username other than the
   link's `handle` with `requested_account_mismatch`, and the page then asks for a new sign-in (it looks
   like a loop). Gloria (2026-11-17) was signed in to a different Instagram account than the link's.
   **Second Instagram account by link** (mode mobile: extra instagram accounts won't connect, 12-07): links never
   sent `force_reauth`, so a creator with one connected IG got signed in again as it (callback 4-5 s after
   `oauth_start`, then `requested_account_mismatch`). Fixed in #14935: a link forces a fresh sign-in when its
   handle is not one of the creator's connected accounts. Proof: PostHog web project 633691, `distinct_id` = creator
   id, events `creator_social_oauth_oauth_*` with `properties.reason` (the dashboard log search misses these).
   Which handle each try was for: decode `creator_social_oauth_states.signed_state` (base64url of the part before
   the dot) → `audienceRequest.handle`; `consumed_at` stays null on a refused try too.
   **#14935 did not end the loop for creators who run many accounts** (tinyfish: sidechat ig connect loop, 12-08):
   after it went live, 17 creators were refused as the wrong account, 15 of them on forced links; Instagram still
   signs them in to another of their accounts. Since #15225 (live 12-09) the refusal names both accounts on every
   provider ("Instagram signed you in as @x, but this link is for @y…"). Reply: switch Instagram to the link's
   handle before tapping it.
   **Typed the right login, Instagram still names the other account** (melaxin: sidechat instagram loop, 12-09):
   recording showed `force_reauth` login typed as the link's handle, then Instagram's own consent page "You previously
   connected SideShift-IG… sharing information about <other handle>" before any redirect to us; refusal 403 on
   `/api/public/audience-connect`. So the swap is inside Instagram, not our state. Same creator had connected two other
   IG accounts in Nov. Next fact to get: does it still happen in a private Safari tab (no stored instagram.com session). A creator by handle: `contract_social_profiles.handle` → `contracts.contractor_id`
   (`creators`, `find_account` and `social_accounts` miss handles that only exist on contracts). An `oauth_start`
   with no callback after the captcha is inside Instagram's own login: not reproduced, needs a real iPhone.
   **Instagram "Invalid Request … Invalid scope: …"** on `instagram.com/oauth/authorize/third_party/error`
   (2026-11-19, plutus): not our request. `creator_social_oauth_states.signed_state` (base64 JSON) shows what
   the start sent; a plain connect asks for basic, manage_insights, manage_comments, manage_messages. A
   personal test account gets "Change to professional profile?" (not this error), and after switching it
   reaches SideShift's consent screen with all four. Ask for the full error line: its end names the refused scope.
   **iPhone: "Instagram app opens and errors" instead of the consent screen** (ditch: sidechat instagram
   connect errors, 2026-11-23/24): `oauth_start` rows with no callback (PostHog `creator_social_oauth_*`
   by distinct_id = creator id shows only starts and `oauth_struggling`). Successful returns carry
   `referrerHost` `l.instagram.com`. Not caused by the authorize path (closed #11827, slash did not help);
   the iPhone trigger is unproven and needs a real iPhone with Web Inspector. Proven workaround: the same
   link in a desktop browser lands on Instagram's login for app 2292866167786027 with all four scopes.
   #12690 (live 11-30) moved the authorize URL to `/oauth/authorize/` (excluded in Instagram's AASA, also
   on Apple's CDN copy); prod returns it (checked 12-02 via `connect/start` as the test creator). Still,
   goodwatch: instagram connect link fails (12-01) had 5 iPhone creators with 3-7 IG starts each, 0
   callbacks, and the same app 404, while TikTok/Facebook on the same link finished. App Store 2.30 opens
   `/audience-connect/*` links from chat in its WKWebView (`ChatURLRoute` → `.webView`, `InAppWebView`
   allows every navigation). Desktop workaround re-proven 12-02. Which URL opens the app is still unproven.
   12-03: Liam's iPhone (Instagram app installed) did NOT reproduce it: a real request link from chat in the
   SideShift app (test creator Iris, liam+tm-tb0ed36-c7@sideshift.app / sideshift, request from Dev Testing
   Liam) and the raw authorize URL in Safari both stayed on Instagram's web login, no "open app" button. All 5
   GoodWatch creators connected by 12-03 (Hannah on a Mac, k.sahm1 on iPhone Safari). A test link without
   `token=` shows no Connect button by design: send a real request (POST /api/analytics/creator-audience/request
   with `idempotencyKey` in the body) and read the link from `chat.messages`.
   **Cause found 12-03:** a PERSONAL Instagram account, after sign-in, goes to
   `/accounts/convert_to_professional_account/`; that path is NOT excluded in Instagram's AASA (`/*` opens the app),
   so on iPhone the Instagram app opens on "profile doesn't exist". Reproduced with personal @sideshift.commentqa1109.
   Fix #13430 (live 12-03): on iPhone, Connect Instagram on `/audience-connect/instagram` first asks "Creator or
   Business account?" and shows the in-app switch steps; #13461 (12-03) asks it in the signed-in connect too
   (`components/creator-social-oauth/index.tsx`). Skipped only on `purpose=sidechat` links. A creator can still
   still hit the same 404 with a PROFESSIONAL account: sade: sidechat instagram link fails (12-04, request link
   opened in the SideShift iOS app, two starts with no callback; her screenshot showed Profile type
   Professional). **Cause proven 12-05:** App Store 2.30 (11-14) opens `/audience-connect/instagram` links from chat
   in its WKWebView (`ChatURLRoute`, before mobile #494 of 12-01), where instagram.com pages can hand off to the
   Instagram app. #494 (in 2.31) routes them to the native sign-in sheet; Liam's repro on a 2.31 build connected
   @side.shiftadcodesqa cleanly (callback `returnTo=/oauth/creator-social`). A web-page start
   (`returnTo=/audience-connect/...`) from an iPhone chat link = an app older than 2.31. Fix for the creator:
   update the app once 2.31 is live (App Store lookup bundle com.SideShift), or open the link on a computer.
   Earlier note, kept for context: Instagram's AASA (fetched 12-05) excludes only
   `/accounts/login|log_in|signup|password/reset/*` and a few others; every other `/accounts/*` page (for example
   the post-login "save login info" page) opens the app. Which page she hit needs a real-iPhone repro. Do not
   tell a creator the account is personal: ask for a screenshot of Profile type and tools first. Nothing we can
   reach shows the current type (`social_profile_previews.preview.isProfessional` is null; Crawlzo
   `instagram-profile`/`instagram-details` have no type field; IG `web_profile_info` 404s from here). The desktop
   workaround (same link on a computer) avoids the app either way.
   Read a screen recording with ffmpeg: frames at `fps=1/2`, tiled `5x2` into one image.
   **A screenshot can be hours old.** Its time may be a reshared one (a screenshot of a screenshot shows
   an inner clock). When a 10-minute window around the Slack post finds nothing, search the requested
   handle as `text` in the inner clock's hour in each US time zone. In chitara: facebook page mismatch,
   the try was 21:11Z the day before (inner clock "1:11" Pacific). A refused try leaves no
   `creator_social_oauth_grants` row, but Facebook still lists SideShift as connected in the creator's
   settings: that is what "it says connected on Facebook" means.
6. **Page or profile, before any reply:** POST `https://scrape.crawlzo.com/v1/scrapers/facebook-profile`
   (`X-API-Key` = `CRAWLZO_API_KEY` from `.env.local`, read inside a script) with
   `{"username":"<id>","allow_no_reels":true}`. `data.bio.account_type` is `page` or `profile`. A
   `requested_account_mismatch` on a `profile` ID can never pass: Meta returns only Pages. In chitara:
   facebook page mismatch, the "tick that Page" reply was wrong and needed a correction.
   Count its tracked reels with `posts` where `company_id` = the brand and `creator` = the Facebook
   display name (`creator` holds a display name, not an id).
   A 404 with `status.code` `PROFILE_RESTRICTED` means the account exists but Facebook hides it from
   logged-out viewers (usually an age limit): we can neither connect nor scrape it, whatever the type.
7. **"I connected 20 times and it says connected"** (paige: facebook connect loops, 2026-11-17): check
   which Pages her grants actually hold before reading logs (Vercel log search refuses windows older
   than about 3 days with `ExceedsBillingLimitError`):
   ```sql
   select g.created_at, a.username, a.display_name, a.status from creator_social_oauth_grants g
   left join creator_social_oauth_accounts a on a.grant_id = g.id
   where g.creator_id = '<creator id>' and g.provider = 'facebook';
   select provider, created_at, consumed_at from creator_social_oauth_states
   where creator_id = '<creator id>' order by created_at desc limit 30;  -- every connect try, by provider
   ```
   A signed-in connect drops a Page it cannot confirm (a hidden one) and still succeeds on the other
   Pages (`confirmPages` in `facebook.entry.ts`), so the contract's Page stays unconnected with no error.
   If the read-replica MCP tool is not loaded, call it over stdio: spawn `~/.claude/bin/mcp-shared-cloudsql.sh`,
   send `initialize`, then `tools/call` `execute_sql` (kill the process after the reply; it does not exit
   on stdin close).

7. **"Is FB tracking for X?"** Run Crawlzo on the contract's Facebook ID 2-3 times. A repeated
   `PROFILE_RESTRICTED` is the `hidden` case in `lib/facebook/setup-status.ts`: we cannot track it
   until the creator removes the age or country limit (and turns on professional mode for a profile).
   No reconnect is needed for tracking. Some creators run one Page per brand: list every contract's
   Facebook handle (`contract_social_profiles` join `contracts` on `contractor_id`) before you call a
   connected Page "the wrong one". In melaxin: fb tracking for paige d (2026-11-17), the connected
   Page belonged to her Klover contract, and the thread needed two corrections.

   **One-off flag, Page reads fine now** (praktika: facebook page not tracking, 12-05): one sitewide run
   stamped `contract_social_profiles.scrape_error_code = PROFILE_RESTRICTED` and synced no FB post, while
   Crawlzo `facebook-profile` answered OK 7/7 minutes later with newer reels. A flagged handle is still
   fetched on every run for 3 days (`services/scrape-contracts/src/pipeline/dead-handle-backoff.ts`), so the
   next run fixes it. Don't wait: run the app's one-handle scrape (`lib/scrape-single-handle.ts`):
   `gcloud run jobs execute scrape-contracts-ts --region us-central1 --project sideshift-d84ee --update-env-vars
   CONTRACT_ID=<id>,PLATFORM=facebook,HANDLE=<fb id>,COMPANY_ID=<company> --async`. About 10 min later the flag was
   null and the missing reels were in `contract_posts`. A creator re-adding the same handle does not clear it.

8. **Who disconnected a grant** (`creator_social_oauth_grants.status='disconnected'`, creator says "I never
   disconnected"): BigQuery `sideshift-d84ee.product_analytics.events` (partition filter on `timestamp` required);
   from 2026-12-07 PostHog no longer gets these events by design (#14653). `bq query` on `distinct_id = <creator id>` around
   `status_changed_at`: `creator_social_oauth_oauth_disconnect` carries `app_build` (651 = iOS 2.30) and
   `details.oauthAccountId`. Only a Disconnect tap sends it (iOS: Connected accounts menu, under "Replace account",
   no confirmation; web /account). melaxin: facebook posts not tracking (12-09): twice a `client_popup_closed`
   (`canceledLogin`) came 4 s before the disconnect. 5 days of 2.30 had 124 IG / 32 FB / 27 TikTok such pairs.
9. **Logs older than ~3 days** (Vercel refuses them): the same `creator_social_oauth%` events by `distinct_id` =
   creator id, in BigQuery from 2026-12-07 and PostHog 633691 before. `oauth_account_discovery` details
   give `pageCount`; `oauth_permissions` give `pageTargetCount`. Both 0 on every try = the Facebook login
   shares no Page at all, which is what "she has no option to select" means on Meta's screen (plutus:
   creators cant connect fb/insta, 2026-11-23). A grant row with zero `creator_social_oauth_accounts` is
   why Facebook's own screen says "already connected" while nothing is linked.
9. **Adding another Instagram on a live contract:** the campaign's "Add other handles" opens the handle
   modal; the Instagram row pre-fills the creator's connected account and shows a + ("Connect another
   Instagram account", `connect-account.tsx`), which signs Instagram in again (`force_reauth`). A
   creator who only sees "submit that one" has missed the +. An Instagram linked before the campaign
   turned on comment-to-DM fails submit with `missing_comment_dm_scope` (`campaign-requirement.ts`).

10. **Instagram ad authorization ("Werbezugriff", "Authorize for ads", "We couldn't prepare the Instagram
   request") on a Professional account:** this is not OAuth. Read `ad_creator_authorizations` by
   `creator_id` (`last_error_code`, `last_error_message`, `metadata->'partnershipRequest'`). The row's
   brand may borrow another account's Meta connection: `ad_workspace_sources` (source_company_id = brand →
   company_id = workspace), then `ad_connections` of that workspace. Group every row on that connection by
   `partnershipRequest.state` and hour: if nothing was `sent` since a date, the connection is broken, not the
   creator. dr. melaxin: instagram ad authorization fails (2026-11-25): the managed connection
   `8105bf46…` (workspace `5dVaH8c7gty7nhDoxczU`, owner Canyon) sent 0 since 11-20; Meta answered `(#3)
   granular permission` on requests and "select the Instagram account that's connected to the Facebook Page"
   on probes for ~100 creators in 7 accounts. Only the connection owner can fix it (Page↔IG link in Meta,
   then reconnect). PR #12238 shows code 3 as the brand's setup instead of the creator copy.

### What to reply

- `facebook_page_required`, and they have a Page: sign in with the Facebook account that manages the
  Page, tick the Page on the Facebook screen, and make sure that account has full control of the Page.
- `facebook_page_required`, and they say they only have a regular account: it has to be a Page. They
  can make a free one from that account, post the reels from it, and the brand requests that Page.
  Their other connected accounts stay as they are.
- The request is for a personal profile: nothing to connect. Their reels on that profile are still
  tracked publicly and count; the brand only misses Reel insights. Check the posts query (step 4 and
  the posts search) before you say they count.
- `requested_account_mismatch`: do not ask first. Search the logs for the creator id at the screenshot
  time: the `oauth_callback` line's `details.returnTo` names the requested `handle` and `contractId`.
  If that Page is in the contract's `socialProfiles` (the creator added it), the request is right and
  the creator manages several Pages: tell them to tick that Page under "Edit access" on the Facebook
  screen, signed in to the account that manages it. Ask for their Page only when the requested ID is
  on none of their contracts. (courtney: facebook page mismatch, 2026-11-17: asking first cost a second reply.) The 403 on
  `POST /api/public/audience-connect` does not log which Page Meta returned.
- `requested_account_mismatch` when the creator ticked the right Page: the request `handle` can be the Page's Graph
  (internal) Page ID, not its public ID. Crawlzo on the handle then returns the same Page name with a different
  `profile_id`. Before #10710 (merged 2026-11-17) the link matched only the public ID or vanity name, so it refused
  the right Page. Since then it also accepts the Graph Page ID (storytale openart: facebook page mismatch).
- The contract tracks a profile and the creator made a new Page: the brand's old request link names the
  profile and refuses the Page, and a brand cannot request a handle that is not on its contract
  (`creator-audience-request.usecase.ts`). The creator adds Facebook on the campaign herself, signed in,
  ticking the Page: a signed-in add on a contract the brand chose is approved with no brand review
  (`createHandleRequest` in `lib/handle-request-utils.ts`, status `added` in `my-gigs/handles.usecase.ts`).
  Facebook is not a per-brand share provider (`BRAND_SHARE_PROVIDERS` in `lib/platforms.ts`), so no new
  brand request is needed. Say "add", not "change": an edit retires the old profile row. (melaxin: fb profile needs a page.)
- **Add the Page for her when the app loops** (dr. melaxin: facebook connect loops, 2026-11-23): when her
  grant already holds the Page (`creator_social_oauth_accounts`) but the contract tracks another Facebook ID,
  a script that calls `submitCreatorHandleRequest({userId}, {action:'add', programId, contractId,
  platform:'facebook', handle:<page id>, oauthAccountId:<that account id>}, headers)`
  (`lib/api/internal-creator/my-gigs/handles.usecase.ts`) runs the app's own add path and system-approves
  it on a contract the brand chose. Run it with the `repair.md` PG flags plus `PG_CONNECT_TIMEOUT_SECONDS=30`
  (the default 8 s connect timed out from the laptop). The process hangs after the write: confirm on
  `handle_requests` (status `approved`) and `contract_social_profiles`, then stop it.
- **"My videos are on my profile, I could only connect the Page"**: first look for a ghost contract on the same
  campaign that already tracks the profile: `contract_social_profiles` where `handle` = the profile ID, joined to
  `contracts` (`contractor_id = 'ghost-<id>'`). Count its Facebook posts with `contract_posts` join `posts` on
  `platform_post_id`. In melaxin: facebook connect loop (12-09), the brand's ghost already held the profile with 48
  Facebook posts, so the reply was "no need to link them". Moving a ghost onto the creator's contract is the brand's
  action (`creators-convert-from-ghost.usecase.ts`): do not promise it.
- **"Desktop says Connect on Facebook, mobile doesn't, my FB posts show"** (j2-melaxin: fb connect account
  button, 12-10): the desktop "Add your other accounts" modal shows Connect for any Facebook row with no
  `oauth_grant_id`. Before planning the add-the-Page repair, run Crawlzo on the contract's Facebook ID: there it
  was `profile`, and the creator's grant Pages (`creator_social_oauth_accounts.username`, readable only through
  the read replica, not the dashboard `postgres_query`) were other Pages. Count `contract_posts` join `posts`
  for platform facebook: posts tracked = nothing to do. Reply: it tracks, nothing to connect on a profile.
- **"I connected FB 3 times and Connect stays stuck" on a Page saved by Graph Page ID** (sideshift-support: fb connect stuck, 12-14):
  check `contract_social_profiles.handle` / `facebook_id` against BOTH `creator_social_oauth_accounts.username` (public ID)
  and `provider_subject_id` (Graph Page ID). Before PR #16075 (merged 12-14), `planCampaignAccountBinding` and
  `identityRefreshData.listUnlinkedHandleAccounts` matched only `handle === username`, leaving 204 live contracts
  unbound (`oauth_grant_id` null) and `accountOwesSignIn() === true`; Android Chrome duplicate OAuth callbacks also
  cleared `get-ready-host` sessionStorage before refresh. Now fixed in PR #16075 and all 204 contracts bound.
- **Never add an Instagram handle for a creator by typing it** when the campaign needs an Instagram sign-in
  (`signInRequiredPlatforms` in `lib/campaign-join/sign-in-platforms.ts`: verified accounts, IG ad
  authorization, or SideChat with `settings.commentToDm.platforms` incl. instagram, even when
  `handleOAuthPlatforms` is `[]`). `submitCreatorHandleRequest` with a typed `handle` and no `oauthAccountId`
  ignores the typed text and files her newest connected IG (kat: instagram connect loops, 12-10: typed
  wealthwithkatiee, filed katiee_trades; cancelled with `cancelCreatorHandleRequest`, but the brand chat
  had already got the auto "Handle Request" message). Pass `oauthAccountId` of a connected account, or the
  creator must connect the new one first.
- A brand asks to skip Facebook for one creator: Customize on the held contract and remove the platform
  that is missing (prove which one from step 4 first).
- **Brand asks to count a creator's personal Facebook profile toward her pay** (socialsociety: fb profile
  handle add, 12-18): add it for them on her ACTIVE contract with the brand's own Edit handles path:
  `addHandle(payload, {programId, userId:<creator>, platform:'facebook', handle:<profile link>})`
  (`lib/api/campaigns/creators-handles/handles-add.usecase.ts`), payload = a company member uid from
  `users/<co>/members`. It resolves the link to the numeric id, adds the profile with no OAuth, and the
  contract stays active. First check the id is on no other contract (`contract_social_profiles.handle`).
  Script copy: `~/Documents/cs/sideshift/ops-manifests/socialsociety-fb-profile-1218/`. Its scrape dispatch is
  fire-and-forget, so a script that calls `process.exit` right after never starts it (no "dispatch accepted"
  line): call `triggerSingleHandleScrape` (`lib/scrape-single-handle.ts`) awaited. ~5 min later
  `contract_posts` join `posts` shows the profile's reels back to her start (11 reels, `creator` = profile name).
- **Brand sends a `profile.php?id=` link as "her Page"** (mise: facebook page not attached, 12-11): run Crawlzo
  (step 6) before anything: it was `profile`, and her grant held four other Pages. A profile can never pass a
  campaign that requires Facebook sign-in, so ask the brand: skip Facebook for her, or she posts from a Page. On
  "skip it", do it for them with the Customize save path: a `scripts/_*.ts` in an origin/main worktree calling
  `updateContractForCompany({mode:'admin', userId:<company>, companyId:<company>}, contractId, {platforms:[...]})`
  (`lib/api/contracts/update.usecase.ts`); dry run by passing a fake `updatePayment` that captures the body. It
  drops that platform's post target, keeps the fixed fee, recomputes `expectedPostsForCycle` (63 → 42), and its
  `releaseHeldAfterTermsEdit` made the contract `active` in the same run. Run with the `repair.md` PG flags plus
  `PG_CONNECT_TIMEOUT_SECONDS=30 FIREBASE_ADMIN_USE_ADC=1 GOOGLE_CLOUD_PROJECT=sideshift-d84ee` and
  `--conditions=react-server`. Tell the brand the new per-cycle post count. `owed_to_creators` stays cached
  for a while after; prove payability from `contracts.status='active'` (Payouts lists active/expired).

## Instagram: "it keeps showing my other account" on iOS (picsart: instagram connect wrong account, 12-08)

- Symptom: the creator types account A's Instagram login in the app, and Instagram shows "Continue as <account B>" /
  "Use another profile" again. Proof: `creator_social_oauth_states` for the creator has many `provider='instagram'`
  starts with `consumed_at` null, and `creator_social_oauth_failures` has no row for them: the callback never ran.
  Find the creator by handle in `creator_social_oauth_accounts.username` -> `creator_social_oauth_grants.creator_id`
  (`find_account` by email found nothing).
- Cause: the iOS app's sign-in sheet used the shared Safari session for Instagram (registry `browserSession: 'shared'`
  in `lib/api/creator-social-oauth/providers/instagram.entry.ts`), so Safari's saved Instagram account came back.
  Do NOT switch Instagram to `'ephemeral'`: #15190 tried it 12-08 and was reverted by #15220 the same night (iOS
  Instagram completions 19:00-22:00 ET fell to 24% from 31-38%; the reporter then hit Meta's captcha and an empty
  Instagram login with no callback). Reply instead: in Safari open instagram.com, log out of account B, log in as A,
  then Connect Instagram in the app again (the 12-08 reporter instead connected from app.sideshift.app on a MacBook,
  which worked). iOS reads the field from `connect/start` (no app release); Android ignores
  it. Check the live value with a test-creator `POST /api/internal/creator/social-oauth/connect/start {provider}`.
- The creator-social-oauth tests are listed in `scripts/ci/test-files-not-in-ci.json`, so CI does not run them: run
  them locally.
