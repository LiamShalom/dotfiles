# Team invites, seats, roles and permissions

Use when: a brand or agency says it cannot add a teammate ("can't add anymore people", "Team seat limit
reached"), a pending invite blocks a seat, a permission is missing in the invite picker when campaigns are
selected, someone asks to make a teammate Owner or Admin, or a removed brand still shows in a user's
company switcher. The error is often only in the screenshot: read the files first.

Facts below were checked on `origin/main` on 2026-11-19 (seat count and picker) and in earlier runs
(the other items are leads: re-check before you rely on them). If a file here no longer matches, fix this
file (step 7 of the skill).

## Seat limit ("Team seat limit reached")

- The limit is counted per company, sub-accounts included: `getTeamSeatUsage` in `lib/team-seat-limits.ts`.
  `usedSeats` = member docs under `users/{companyId}/members` that hold a base seat (the Owner counts) +
  **live pending invites** in `invites` (`companyId` = that company, `status` pending, not past `expiresAt`).
  A pending invite holds a seat until it expires (7 days) or is cancelled. A hired campaign manager's seat holds none.
- `maxSeats` = plan seats + `extraTeamSeats` (an ops grant on the company doc `users/{companyId}`, default 0,
  written only by `app/api/admin/team-seats/route.ts`). Agency sub-accounts can be capped at the starter tier
  when `separateAgencySubs` is set on the agency or the sub-account. The modal text can name a different
  tier than the plan the agency pays for, so do not quote the modal's tier back.
- The refusal is `team_seat_limit_reached` (invite modal and `lib/api/team/create-invite.usecase.ts`); staff
  actors skip the check.

### Proof (aok media: openart seats, 2026-11-19)

Sub-account showed 5/5. Members query `users/<subCompanyId>/members` returned 3 docs (Owner + 2 employees);
Firestore `invites` where `companyId` = the sub-account returned 2 pending invites (created Nov 17, expiring
Nov 24). 3 + 2 = 5. Reply: the pending invites hold seats; cancelling an unused one frees it.

Query the invites with the `sideshift-firestore` MCP `query_collection` (`invites`, single-field filter on
`companyId`, select `email,status,createdAt,expiresAt`). The internal-dashboard Firestore tool refuses this path.

### Granting extra seats (once Liam approves)

No admin token is needed. Write a throwaway script at the main checkout's root that imports
`@/scripts/_server-only-shim`, then calls `getTeamSeatGrant` and `setTeamSeatGrant({ companyId, extraSeats, actorUserId, reason })`
from `lib/api/admin/team-seats/team-seats.usecase.ts`. Run it with
`PG_ALLOW_PRODUCTION=1 npx tsx --env-file=.env.local <file>`, then delete the file. `extraSeats` is the absolute
total grant, not an addition to the current one. The view it returns shows `maxSeats` before and after (openart, 2026-11-19: 5 to 15).

## Missing permissions when campaigns are selected

`components/settings/team-scope-picker.tsx` (line 27, 53) filters the catalog by `CAMPAIGN_LIMITED_SCOPES`
when the invite is limited to selected campaigns, so account-level scopes such as Payments & billing are
not offered. Working as designed: tell them to pick "All campaigns" for those scopes.

## A new route 403s "Access denied for this company" for some teammates

`canAccessCompany` (lib/jwt.ts `resolveCompanyAccess`) runs the team request gate first
(`memberAllowsTargetRequest`, lib/api/core/team-request-access.ts). A seat with `campaignIds` set is refused on any
route missing from `CAMPAIGN_AWARE_ROUTES` (lib/api/core/campaign-limit-routes.ts), even when the use case filters by
`campaignLimitFor` itself. The refusal reads as the generic company 403, not `campaign_limited`. hivescales (11-24):
`recruit/invite-campaigns` from #11743 was not on the list; fixed in #11888. Check the seat's `campaignIds` and
the route's scope (`teamRouteScope`) before you blame missing permissions. Logs carry no user id, so prove it with a
`team-request-access.test.ts` case on the seat's shape.

## A campaign-limited seat on an AGENCY account gets "Couldn't load the review queue"

On an agency root (`isAgency`, no `parentCompanyId`) the video review page sends `agencyId=` reads
(`use-video-review-queue.ts` scope memo): `/api/video-submissions`, `review-programs?scope=agency`,
`posts/awaiting-approval?agencyId=`. Each checked the agency with `memberAllowsAgencyRequest`, which refuses every
seat with `campaignIds` (`filterMemberCompanyIdsForRequest` keeps only `limit === null`), so all three 403'd even
though the routes are campaign-aware. spacexsi (11-24): Kai's seat limited to 3 campaigns. Fixed in #11934
(`memberAllowsLimitedAgencyRead`, opt-in `validateRequestedAgency(..., { narrowsToCampaignLimit })`). Unit tests
that mock the agency check as `true` hid it: check the real `team-request-access` behaviour. Request logs carry no
user id; find the person's own requests with `vercel logs --query <uid>` (pgwrite lines name the uid) for the timeline.

## Owner / Admin requests

An internal teammate asking for Owner on a customer account is held for Liam (`suspicious_request`).
Look for the team on the agency account, not a same-named sub-company (ridge run: the members lived on the
agency; found through the `invites` collection by email).

## Removed brand still in the switcher (lead, fixed #10976)

Prod serves the switcher from Firestore `multipleCompanies`. The add path used to union `companyId` into it;
check `users/{uid}.companyId` and `multipleCompanies`.

## Reply

Short, one fact: the number (members + pending invites), what frees a seat, and where (cancel the invite from
the row menu on the Members list). Do not promise an ops seat grant: that is Liam's call.

## "Give X access to see an old campaign" (attention studio: lynn decentraland, 2026-11-25)

Check `campaigns.company_id` first: an agency's old campaign often sits on the agency ROOT while the teammate
has seats only on sub-accounts, so it never shows in their switcher. `invites` by email shows which seats
they were ever given ("restore" can mean a seat they never had). For view-only access to one campaign, add a
campaign-limited Employee seat with `addTeamMember` (`lib/api/team/add-member.usecase.ts`) from a throwaway
root script: payload `{ userId: <companyId>, email: 'support@sideshift.app', emailVerified: true }`, deps with
`canAccessCompany: async () => true`, body `role: 'Employee'`, `campaignIds: [<id>]` (archived campaigns count),
`permissions: { scopes: [...read scopes] }`. `performance:read` is not requestable and fails the whole call.
It writes the member doc, the Postgres `memberships` row (campaign_ids, capability_scopes) and adds only that
company to `multipleCompanies`. Prove it by calling `getCampaignsData` with `verifyFirebaseTokenCached`
stubbed to the member's payload: it returns only the limited campaign. The internal-dashboard team tool
gives full agency-wide default access, so do not use it for a view-only ask.

## "Invite <email> to the account" when the team already lists them (nick: datacamp reinvite, 2026-11-27)

The Members list can show an active Admin row whose login is gone. Check `persons` by email:
`removed_reason = 'user_doc_deleted'` plus Firebase Auth `getUserByEmail` → `auth/user-not-found` means the
person's own brand account was deleted, and that also removed their login. `deletedBrandAccounts/<uid>` holds
`_deletedBy` (a teammate's uid). The fix is a fresh pending invite: from a worktree on `origin/main`
(`sideshift-setup`), a throwaway script calls `createTeamInvite` then `sendTeamInvite`
(`lib/api/team/*.usecase.ts`) with payload `{ userId: <staff Owner uid>, email, emailVerified: true }`, a
64-hex code, `subaccountOnly: true` (the company's parent can be SideShift's own agency), and link base
`https://app.sideshift.app`. Run it with `PG_ALLOW_PRODUCTION=1` on the command line. Check `invites/<id>`:
`status pending`, `emailDeliveryStatus sent`.

## A campaign-limited seat's Discover invites fail: "Your team already works with this creator outside your campaigns. Ask an admin to invite them."

- The refusal is `assertLimitedSeatMayLinkCreators` (`lib/api/core/campaign-limit-link.ts`). It refuses any creator the
  company has any history with (chat link, contract, application, non-synthetic recruit invite, company DM with
  messages; query in `campaign-limit-link.sql.ts`) unless a chat link sits on one of the seat's campaigns.
- Before PR #13943, Discover's "Hide already messaged" for a limited seat hid only the seat's own chat roster, so most
  results still failed (hivescales 12-04: 17,758 of 20,172 creators with history were refused for a 2-campaign seat).
  #13943 makes the filter also hide `creatorsLimitedSeatMayNotLink` (60 s cache). With the filter off they still show.
- Find the seat: `users/<companyId>/members` docs with `campaignIds`. Count refused creators with the guard's union
  on the replica, grouped by creator, `bool_or(links_chat and campaign_id in (<limit>))`.

## "Give X Billing so they can create client accounts" (vernon: briana billing, 2026-12-04)

Creating a client sub-account checks `canSendPayments(uid, parentCompanyId, 'billing:write')`
(`lib/api/settings/create.usecase.ts:124`) on the agency ROOT seat only; sub-account seats do not matter. Check
`users/<agencyId>/members/<uid>.permissions.scopes` and replica `memberships.capability_scopes` first: here it was
already granted before the run started. A member uid can look like `invite_<hash>`: that is a real Firebase uid
(`persons.id`), not a pending invite. The grant itself is `update_team_member_scopes` (internal-dashboard MCP).

## "We're on Scale but the seat modal says Starter, 5/3" after an agency switch (her last call, 2026-12-09)

A staff "Convert to agency" (internal dashboard Subscriptions → company control; log line
`POST /api/internal/dashboard-capabilities/subscription-admin` at the switch time) makes a new agency root
(`separateAgencySubs`, plan `agency_starter`) and the old brand its `freeClientId`. The client's seats come from the
root's `entitlements.agencyClientItem.tier` (`resolvePricingOwner` in `lib/pricing-server.ts`), not the brand's old
plan. Stripe proves the before/after: the conversion invoice has "Unused time on Scale" and "Remaining time on Agency
client starter". The panel defaulted the client tier to Starter until dashboard #427. Prove the live cap with a root
script calling `getTeamSeatUsage(<clientId>)` (`maxSeats null` = unlimited). Upgrading the client item to Scale
lifts the cap at once. Count siblings: replica `companies p join companies c on c.id = p.free_client_id where
p.entitlements->>'agencyPlatformBilling'='true' and c.created_at < p.created_at`, then compare the client item tier
with the conversion invoice's "Unused time on <plan>" line.

## "Please ask an administrator for access to this feature" while the team says all perms are given (thereserve: discover invite lock, 2026-12-17)

That dialog is the CLIENT lock (`components/campaign-limit/campaign-limit-lock.tsx`, `memberRefuses` in
`lib/campaign-limit-lock.ts`); no request reaches the server, so logs show nothing. Discover Invite needs `recruit:write`.
Check for a SECOND login first: `persons` where `name` matches can hold an `invite_<hash>` member login (own email)
beside the person's creator login, both seated on the company with the same name on the Members list. The teammate
checked one seat; the desktop used the other. BigQuery finds the login in use: events whose properties contain the
company id, `distinct_id like 'invite_%'`. Prove it with a root script calling `resolveWorkspaceListing(uid, companyId)`
then `memberRefuses({permissions: projectedTeamPermissions(scopes), campaignIds}, CAMPAIGN_ACTION_TARGETS.recruitInvite)`
per uid. Fix: `update_team_member_scopes` add `discover:read/write`, `recruit:read/write` on the seat that lacks them.
