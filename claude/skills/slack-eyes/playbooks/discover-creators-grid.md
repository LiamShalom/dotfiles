# Discover Creators grid (scroll, invites, "already messaged")

Use when: a brand says the Discover Creators grid is full of creators they already messaged, that there
is no filter for it, that the grid "refreshes" or jumps to the top after they invite someone, or that the
invite composer says "Your team messaged X before".

Facts checked on origin/main and production on 2026-12-02 (job "hivescales: discover resets after invite").

## Check the seat first

- `users/<companyId>/members/<memberId>.campaignIds` set = a campaign-limited seat. For such a seat:
  - The server drops `hideMessaged`, tags and the hidden view from `/api/recruit/creators`
    (`lib/api/recruit/students.usecase.ts` ~193-200, `campaignLimitFor`), so other campaigns' creators stay private.
  - The "Hide Already Messaged" chip is not shown (`components/user-management/filter-panel/sections/quick.tsx`,
    `companyLists = useCampaignLimit() === null`).
  - `/api/dms/messaged-user-ids` is not campaign-aware, so the client locks the messaged roster
    (`hooks/discover/use-recruit-context.ts` `messagedLocked`).
  - The composer shows "Your team messaged X before, outside your campaigns" (`use-prior-chat-note.tsx`).
  - So "no way to filter" is by design for limited seats; a change is Liam's call.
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
