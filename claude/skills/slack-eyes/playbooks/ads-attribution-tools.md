# Attribution tools (AppsFlyer, Adjust, Singular, App SDK) on a brand's app

Use when: a brand or agency sends a OneLink template, an AppsFlyer API token or another attribution setup
("send us your onelink template + an api token and we'll connect it"), asks to connect AppsFlyer, Adjust or
Singular for their app, or asks where attribution settings live in the app (Ads > Accounts > Attribution).

Facts below were checked on `origin/main` and the read replica on 2026-12-16. Code moves: if a file or
line here no longer matches, fix this file (step 7 of the skill).

## How it works

- AppsFlyer is live (connect, sync, Results). Installs, in-app events and revenue are REPORTED, never paid.
  Taps on SideChat links come in as their own media source. Spec: `docs/features/2026-11-23-appsflyer-integration/`.
- Connect is `POST /api/commerce/appsflyer/connect` (`app/api/commerce/appsflyer/connect/route.ts`). It runs
  `connectAppsFlyerStore` (`lib/api/commerce/appsflyer/connect.usecase.ts`) as the SIGNED-IN brand member:
  it checks the token against AppsFlyer, then encrypts and stores it. Body: `companyId`, `token`, `oneLinkUrl`,
  `iosAppId` and/or `androidPackage`, `conversionEvents` (schema: `appsflyer/schema.ts`).
- **One app = one store.** `findHeldApp` refuses an app that another live app store of the company holds
  (message "<app> is already set up in <store>"). A brand that first set up the App SDK store for the same
  iOS app must disconnect that store before AppsFlyer connects. Check first:
  `select id, platform, status, app_store_id, app_sdk_proved_at, last_event_at from commerce_stores where company_id='<id>'`
  and `select count(*) from commerce_app_install_days where store_id='<id>'` (0 and a null `app_sdk_proved_at` = unused).
- Creator links of an app store are served by `lib/commerce/app-link-providers.ts` (a provider is an entry there;
  never branch on a platform name).
- The commerce-sync cron skips test companies, so a test store only syncs by hand.

## Checks

1. Find the brand's company id by team membership, not by name. List its stores with the query above.
2. Read the app ids and the OneLink template the brand sent. The token is a secret: never repeat it, never
   write it into a note, a lesson or a reply.
3. If an unused App SDK store holds the app, say so to the brand; it must be disconnected first.

## Connecting for a brand (proven 2026-12-16, TLDL)

- The dashboard has no connect action, but Liam's SideShift Owner seat opens every company
  (`canAccessCompany`, `isPlatformAdminStrict` in `lib/jwt.ts`). So an agent can connect AS LIAM:
  `agent-signin.mjs --as staff https://app.sideshift.app/home`, then open a tab in the chat's browser context
  (`Target.createTarget` with `browserContextId` from `~/.cache/agent-chrome/chats/$CLAUDE_CODE_SESSION_ID`),
  read the Firebase ID token from IndexedDB `firebaseLocalStorageDb`, and `fetch` the commerce routes in that tab.
  The tab agent-signin opens closes on its own: make your own.
- Order: `POST /api/commerce/appsflyer/apps` {companyId, token} (lists apps, flags a held one),
  `POST /api/commerce/appsflyer/events` {companyId, token, appIds}, remove a held unused store with
  `DELETE /api/commerce/stores/<id>?companyId=` (answers `{removed:true}` for an `app` store), then
  `POST /api/commerce/appsflyer/connect` (201 with the store view). Confirm on the replica.
- **Media source.** Links default to `pid=SideShift`. A brand that buckets creators under its own owned-media
  source passes `mediaSource` at connect (#17479; connect only, PATCH refuses it, because the sync reads one source
  and a change would zero days already read). `c` always carries the link code (the aggregate report groups only
  by media source + campaign), so a brand's fixed `c` cannot be kept; `af_adset` = creator handle.
- Before telling a brand "the media source will not change", check this: SideChat links go through the store once
  one is connected on the OneLink host.
- `slack-as-liam` refuses a post about a PR in an outside channel for 40 minutes after its merge, even once
  `prod-live` says LIVE: schedule the reply.

## Reply

- Never paste or quote the token back. A token posted in a channel is exposed: say it once if it matters.
- Say what the brand does or what we do, in one line. Do not promise a date.
