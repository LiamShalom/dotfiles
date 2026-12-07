# Discover Creators grid (scroll, invites, "already messaged")

Use when: a brand says the Discover Creators grid is full of creators they already messaged, that there
is no filter for it, that the grid "refreshes" or jumps to the top after they invite someone, or that the
invite composer says "Your team messaged X before".

Facts checked on origin/main and production on 2026-12-02 (job "hivescales: discover resets after invite").

## Check the seat first

- `users/<companyId>/members/<memberId>.campaignIds` set = a campaign-limited seat. For such a seat:
  - The server drops tags, the hidden view and `hideContracted` from `/api/recruit/creators`
    (`lib/api/recruit/students.usecase.ts`, `campaignLimitFor`), so other campaigns' creators stay private.
  - Since #13209 (merged 2026-12-02, Liam asked for it) "Hide Already Messaged" works for limited seats on the
    seat's own roster: creators in DMs its limit admits plus DMs it wrote in (`getMessagedUserIdsForMember`,
    `readMessagedCounterpartSourceIds(..., seat)`). `/api/dms/messaged-user-ids` serves that roster too.
  - The composer shows "Your team messaged X before, outside your campaigns" (`use-prior-chat-note.tsx`).
- Test a limited seat: invite `lsdw.shalom+<tag>@gmail.com` to Dev Testing Don via `POST /api/companies/invite-team`
  (with `campaignIds` and `discover:read` + `messages:read` scopes), read the link with `agent-mail.mjs list`,
  accept it signed out in an isolated tab; delete the seat after (`POST /api/delete-member`).
- Unlimited seats have the chip (Filters → quick section), off by default (`DEFAULT_FILTERS` in discover page.tsx).

## Did the list reload, or only the scroll?

- `exposure_events` (replica) logs one row per page served: `company_id`, `actor_id` (the member doc id),
  `page`, `query_hash`, `id` = slate id. `selection_events` rows for `recruit_invite` carry `slate_id` + `position`.
  Same `query_hash` with pages counting up and no page-1 row after an invite = the list did NOT reload.
- Forcing a roster refetch (React Query `refetchQueries(['discover','creators'])`) does collapse the grid to two
  rows and drops scroll to 0 (`hooks/use-progressive-list.ts` re-stages on a new first row; the recommended feed
  returns reshuffled on refetch). That was NOT the 2026-12-02 reporter's cause; her list never reloaded.
- Chrome on prod (fake send via fetch stub, real send to the test creator via `?creator=` deep link, grid and
  deck paths, emulated limited-seat workspace checks) kept the scroll. Reporter was on Safari (PostHog).
  No session replay existed. Get a screen recording before claiming a cause.

## Test without messaging real creators

- Stub `window.fetch` for `/api/recruit/send-invite` in the page to fake sends.
- Real send: the test creator `UILEVb521GbeG2NjMYGoYhVxZW03` opens in the deck with
  `history.pushState(..., '?tab=creators&creator=<uid>')` while the grid stays scrolled.

## Discover empty, or invites refused, on an agency sub-account

- Proof: `logs_search_webapp` route `/api/recruit/creators` (or `send-invite`), 4xx, around the report time.
  The 2026-12-06 case: 403 "Cannot create Whop Company for sub-account - no usable email candidates".
  The cause was `isRecruitmentEnabled` (`lib/jwt.ts`): a sub-account with `recruitmentEnabled: false` had to get a
  Whop company first, which failed with a blank email on the account and on its parent.
- Fixed on main: browsing no longer runs the check (#14690). Invites let every sub-account through (#14685).
  Liam (12-07): sub-accounts never need a Whop company for Discover. Do not fix this class by provisioning Whop.
- Prove it for a company: run `agent-signin.mjs --as staff https://app.sideshift.app/discover`, then in that tab
  POST `/api/recruit/creators` with `{companyId, page: 1, batchSize: 8, filters: {}}` and the Firebase token from
  IndexedDB `firebaseLocalStorageDb` as Bearer. A 200 with `students` means fixed. This only reads.
