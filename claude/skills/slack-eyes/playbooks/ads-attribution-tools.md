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

## What an agent can and cannot do

- The internal dashboard has no AppsFlyer or commerce-connect action (170 actions checked 2026-12-16).
- No script connects a store on a brand's behalf. The connect needs the brand's session or a prod
  encryption key, and agents have no prod keys. So an operator connect is a Liam step (`only_liam_can`)
  until a supported operator path exists.
- The brand can connect it itself in the app; look up the exact screen on the live app before you name it.

## Reply

- Never paste or quote the token back. A token posted in a channel is exposed: say it once if it matters.
- Say what the brand does or what we do, in one line. Do not promise a date.
