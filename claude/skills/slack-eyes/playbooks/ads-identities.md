# Ad identities (creator ad authorization)

Use when: a brand asks why contracts wait on "ad authorization", why a creator has no ad identity, or
what to do about rows in Ads › Identities that show "(#3) Application does not have the granular
permission to make this API call", "You can't use this combination of Facebook Page and Instagram
account", or TikTok authorizations that expired. Also when a creator's app says "the brand is still
connecting their ads". The creator dropdown on the Identities screen was built in coverd (11-25):
`lib/api/ads/creator-connection-candidates.data.ts`.

Facts below were checked on `origin/main` and the read replica on 2026-11-26 (internet people: oauth
sidechat ads questions). Code moves: if a file here no longer matches, fix this file.

## How it works

- A campaign holds a contract at `pending` with `activation_blocked_by = 'ad_authorization'` only when
  `campaigns.setting_ad_authorization_requirement = 'require'`. The platforms are in
  `setting_ad_authorization_platforms`, and the Instagram mode in `setting_instagram_ad_authorization_mode`
  (`account` = the IG account must be authorized). The gate is `resolveAdAuthorizationGate`
  (`lib/ads/creator-auth-activation.ts`).
- One grant row per brand + creator + platform + handle in `ad_creator_authorizations` (deterministic id).
  The gate counts TikTok as done when the creator's TikTok connect holds `biz.spark.auth`
  (`oauthScopeSnapshot` on `contractsv2/<id>.socialProfiles[]`), even with no row.
- `keepOnlyWhatTheBrandCanMint`: when the brand has no usable ad account for a platform, that platform
  is dropped from "missing" and the creator sees "waiting on the brand". A contract can still sit held
  if no request was ever created for its handle: then there is no row at all for that contract.
- A brand can borrow another account's ad connection: `ad_workspace_sources` (source_company_id = brand
  → company_id = workspace), then `ad_connections` where `company_id` = workspace. A broken borrowed
  connection breaks every creator on it at once.

## Symptom → cause → proof

| Symptom | Cause | Proof |
| --- | --- | --- |
| IG rows `last_error_message` "(#3) … granular permission", `last_error_code` `permission_scope_missing` or `meta_request_failed`, `metadata->'partnershipRequest'->>'state'` = `failed` | The brand's Meta connection, not the creator | `ad_connections.metadata->'instagramPartnership'->>'code'` = `permission_scope_missing`; check `meta_token_expires_at`; group the brand's rows by state and `updated_at` to see when `sent` stopped |
| IG rows "You can't use this combination of Facebook Page and Instagram account" (`permission_api_rejected`) | Meta refuses the Page↔IG pair of the connection | `ad_connections.meta_page_id` / `meta_instagram_user_id` / `metadata->'metaDebugSnapshot'->'selected'` |
| TikTok rows `status = 'expired'`, `last_error_code = 'authorization_url_expired'` | The creator did not approve the TikTok link before it expired | `authorization_url_expires_at` on the row |
| Held contract, no row at all for it | No request was ever created for that handle | `select … from ad_creator_authorizations where contract_id = '<id>'` returns nothing |
| Creator opens the brand's request link (`/ad-authorization/<contract>?platform=instagram`, sent as a chat message) and sees "There are no accounts to authorize for this request." | Before #15064: the brand's request row had `ig_user_id` null (brand-side create has no creator token; the reconcile fills it later by Business Discovery) and the contract's IG profile has `oauthProviderSubjectId`, so `state.usecase.ts` dropped the row. It shows once the reconcile sets the id | Row `ig_user_id` null + `creator_meta_connection_id` null; contract_social_profiles IG `oauth_provider_subject_id` set. Reproduce: run `getCreatorAdAuthorizations(creator, {contractId})` from a worktree with `PG_ALLOW_PRODUCTION=1 PG_USER=<you> CLOUD_SQL_SERVICE_ACCOUNT_JSON= GOOGLE_APPLICATION_CREDENTIALS=<gcloud ADC> NODE_OPTIONS="--conditions=react-server --conditions=sideshift-src" npx tsx --env-file=.env.local <script>` |

| Creator taps the brand's "still pending… tap Approve ads access" reminder in the iOS app and finds no Approve button (screenshot: campaign page, Accounts tab, "N dedicated accounts") | iOS 2.30 (build 651, mobile `4ed6c75d7`) bug: `CampaignAdAuthorizationsSection` hangs its `.task { loadAdAuthorizationState() }` on a `Group` that is empty until the rows load, and SwiftUI never runs a task on an empty Group, so the rows never load. Fixed by mobile #400 (11-19), which is in 2.31 and 2.40, not yet the App Store build | Proven 12-11 in the simulator: 2.30 Debug signed in as the 1Password test creator, contract `GUxV29yAPOMb9qq3hNG6` (held on ads, server returns Instagram not_started): no section, and an NSLog in `loadAdAuthorizationState` never printed; `release/2.40-656` opens the TikTok approval flow from the same tap. Workaround until the release: the campaign link on a computer shows "Approve ads access" |

Check the web step for a held contract: `getCampaignInvite(uid, contractId)` (`lib/api/internal-creator/misc/campaign-invites.usecase.ts`) from a worktree returns `outstanding.step.kind = 'authorize-ads'` when the web page shows "Approve ads access". Before 2.31 is in the App Store, check a creator's version in PostHog first: most creators run 2.30. To run an old build: `git worktree add` at its commit, copy `scripts/` from mobile main into it (2.30 has no `scripts/ios`), `scripts/ios run`, then `scripts/ios launch SIDESHIFT_E2E_EMAIL=… SIDESHIFT_E2E_PASSWORD=…` under `with-test-secrets`; 2.30 still shows the notification prompt (tap Allow).

Find the creator's app build in PostHog project 202481: `select properties.$app_version, properties.$app_build … where distinct_id = '<uid>'`; map a build to its commit with `git log --all -G"CURRENT_PROJECT_VERSION = <build>" -- Version.xcconfig` in the mobile repo. Webapp logs do not carry the contract id of `GET ad-authorizations`, so a single creator's call cannot be found there.

The link's contract id is in `chat.messages.plain_text` (id = the row's `metadata.whopMessageId` without `native:`). Webapp logs do not carry the query string or user of `GET /api/internal/creator/ad-authorizations`.

Only the owner of the Meta connection can fix the first two (reconnect Meta with a Page↔IG pair that
Meta accepts). When the connection belongs to a SideShift teammate (managed workspace), that is
SideShift's step, not the brand's: hold it for Liam.

## Checks (read replica)

```sql
-- the brand's rows by outcome
select platform, status, last_error_code, left(last_error_message,90),
       metadata->'partnershipRequest'->>'state' pstate, count(*), max(updated_at)
from ad_creator_authorizations where company_id = '<brand>' group by 1,2,3,4,5 order by 1, 6 desc;
-- which connection the brand borrows, and its state
select company_id from ad_workspace_sources where source_company_id = '<brand>' and status = 'active';
select id, mode, status, auth_user_id, meta_token_expires_at, meta_page_id, meta_instagram_user_id,
       metadata->'instagramPartnership' from ad_connections where company_id = '<workspace>' and provider = 'meta';
-- the campaign's requirement
select setting_ad_authorization_requirement, setting_ad_authorization_platforms,
       setting_instagram_ad_authorization_mode from campaigns where id = '<campaign>';
```

The contract's creator id is not in `contracts` or `contract_social_profiles`; read the handles from
Firestore `contractsv2/<id>.socialProfiles`.

## Scope

The borrowed workspace is another company account. Never name it, its Page, or its other brands in the
customer's channel. An agency channel with no saved scope takes only the agency id; its sub-accounts
(where these campaigns live) need Liam's several-account scope before a reply can state their data.

## Brand's own Meta connect: "No Facebook Page found on this login"

Pages come only from Meta `/me/accounts` for the brand's token (`lib/meta/api.ts` `fetchPages`). Every try writes a new
`ad_connections` row (provider meta, `pending_asset_share`) whose `metadata->'metaDebugSnapshot'->'pages'` is what Meta
returned. `pages = []` on every try for the same `meta_user_id` = that Facebook login shares no Page; reconnecting the same
way repeats it (blyss: meta ads no page found, 12-08: 3 tries, 0 Pages, 17 ad accounts). A Page from another business
portfolio than the ad account is NOT the cause: 5 verified connections use a Page whose `businessId` differs from
`meta_business_id` (query `jsonb_array_elements(metadata->'metaDebugSnapshot'->'pages')` where `id = meta_page_id`).
The live token is encrypted (`META_TOKEN_ENCRYPTION_KEY`, prod only) and `/api/admin/meta-diagnostics` needs an admin
session, so an agent cannot call Meta as the brand.
Fix that worked (blyss, 12-09): the brand gave that Facebook profile full control of the Page in the business manager
that owns it, then reconnected; the same row went `verified` with 20 Pages and an Instagram.

## TikTok connection in multiple Business Centers (`business_center_id` / `authorized_bc_id` null)

`ensureConnectionBusinessCenter` (`lib/ads/creator-authorizations.ts:874`) calls `findTikTokBusinessCenterForAdvertiser` (`lib/ads/tiktok-business-center.ts:37`), which lists ADMIN BCs (`/bc/get/`) with a `BOUND` advertiser (`/bc/asset/admin/get/`) and throws `is available in multiple Business Centers (...)` when `matches.length > 1` and no `savedBcId` is set. Once `business_center_id` and `authorized_bc_id` are written via `adConnectionsData(ctx, companyId).updateConnection(...)` (PG-native, no Firestore mirror), `findTikTokBusinessCenterForAdvertiser(..., savedBcId)` resolves to `savedBcId` (line 65) as long as the token has ADMIN + BOUND access on that BC — no reconnect needed. Always verify live against TikTok read-only (`listBusinessCenters`, `findTikTokBusinessCenterForAdvertiser(..., targetBcId)`, `listBcTikTokAccountAssets`, `listBcAuthIdentities`) using `PG_ALLOW_PRODUCTION=1 PG_USER=liam@sideshift.app CLOUD_SQL_SERVICE_ACCOUNT_JSON= GOOGLE_APPLICATION_CREDENTIALS=~/.config/gcloud/application_default_credentials.json` before writing.

## Give an account another account's ad connections ("move the ad connections over")

Share, don't move: the source account's own campaigns keep using the connection. Proven 12-18 (canva-sideshift-cora: ad connections to managed account), with internal-dashboard actions:
1. `feature-flags:POST` `{ featureKey: "shared_ads_workspace", subjectId, enabled: true, reason }` on BOTH accounts (off by default).
2. `admin-tools/ad-workspaces:POST` `{ action: "attach", companyId: <account that owns ad_connections>, sourceCompanyId: <account that needs them>, reason }`. Check with `read_dashboard_view /api/admin-tools/ad-workspaces?companyId=`.
3. Existing creators: `POST /api/ads/creator-authorizations/request` `{ companyId, contractId, platform: "instagram", instagramAdAuthorizationMode: "account" }` per active contract (the roster button; DMs one link per creator and sends the IG partnership ask). Rows went `no_brand_context` → `sent` at once; the 10-min `ads-creator-auth-reconcile` cron would also send waiting asks. TikTok needs no request when the contract's TikTok `oauthScopeSnapshot` has `biz.spark.auth`.
Turning `setting_ad_authorization_requirement` on in a campaign save seeds rows but sends no DM (by design). Campaign-manager campaigns have no creators: skip them.
Running app writes as staff: `agent-signin.mjs --as staff` opens in the Demo Org sample account (writes 403 "not available in the sample account"); switch company in the sidebar first. `PUT /api/programs/<id>` needs `companyId` in the body.
