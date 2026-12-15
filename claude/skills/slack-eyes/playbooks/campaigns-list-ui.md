# Campaigns page UI (list, Applicants tab, applicant profile sheet)

Use when: a brand or teammate reports a display problem on the Campaigns page: the order of the
campaign list or pinning a campaign, the Applicants grid, or the creator profile sheet that opens
from an applicant ("glitches", "black / white screen", flicker on scroll, empty video tiles, "No posts").
This includes reports from sales demos on the Demo Account.

Facts below were checked on `origin/main` and in production on 2026-11-20. Code moves: if a file or
line here no longer matches, fix this file (step 7 of the skill).

## How it works

- **Campaign list order** comes from `/api/programs` as returned. Pins are stored per device in
  localStorage (`usePersistedState('campaigns:pinned:v1')` in
  `components/campaign/campaigns-list-view.tsx`). Pinned rows come first (`pinnedCampaignRows`), and
  `activeRows` drops archived rows. No pin is stored on the server.
- **Applicant profile sheet** = `ProfileSheet` in `components/modals/applicant-profile-sheet.tsx`. It is
  a hand-built portal: a framer-motion panel with `will-change-transform`, and one scroller
  (`flex-1 overflow-y-auto`). Experiences over 4 get their own inner scroller (`max-h-[300px]`).
  `suspended`/`hasOpenChildModal` hide the sheet and its backdrop (`invisible`) while a child modal
  is open. The URL gets `&applicant=<id>` when a sheet opens.
- **Top posts row** (`TopPostsRow`): 3 tiles. They show a thumbnail, or our own copy's first frame, or
  "View Post". When the list is empty they show dashed "No posts" tiles. Data comes from
  `POST /api/applicants/top-posts {userId, jobId}`.
- **Demo Account** = company `demo-cluely`. It is offered to every Member/Employer in Switch Company
  ("Demo Account - Sample Data"). Its real team is only the seeded `demo-tm1..4` accounts
  (`users/demo-cluely/members`). A SideShift teammate who demos it is usually a Member whose
  `activeCompany` is `demo-cluely` but who is not on that team.

## Symptom → cause → proof

- **Demo Account sheet shows "No posts" for a creator with 1.7K posts:** a viewer who is not on the
  demo team gets 403 `Access denied to this job` from `/api/applicants/top-posts`
  (`lib/api/applicants/company-shared.ts` → `ports.canAccessCompany`). Proof: in the sheet, wrap
  `window.fetch` and read the top-posts response (status and body).
- **Flicker or black/white screen while scrolling the sheet (2026-11-20, jackson):** not reproduced.
  Setup: a test brand switched onto demo-cluely, job `demo-j3`, at the reporter's window size from
  PostHog (1910x830, Chrome 157 Mac). Scrolled with real CDP `mouseWheel` events and recorded
  `Page.startScreencast` frames. Result: no remount, no URL change, no console error. A
  background agent-Chrome tab cannot show a GPU or paint glitch. Get the reporter's video before you
  name a cause.

- **Job menu opens twice, a second copy stuck top-left (2026-11-21, canyon):** the Applicants toolbar
  renders twice (pinned copy and a CSS-hidden phone copy). Before #11386 (merged 2026-11-20 13:11 ET)
  both copies shared one `open` state, so the hidden copy's menu opened at 0,0. Now each copy has its
  own state (`wideJobSelectOpen` / `phoneJobSelectOpen` in `components/applicants/applicants-view.tsx`).
  Proof on prod: open the visible `button[aria-label="Job role"]` and count `[role=listbox]` (1 = fixed).
  Not reproduced on prod at 2000 and 2280 wide, with or without a search typed.

- **Applicants list loads forever, then a 500 (2026-11-23, knowt):** `/api/applicants/filtered-v2` or
  `/counts` threw `Cannot read properties of undefined (reading 'user_id' | 'userId')`. Cause: postgres.js
  3.4.9 kept its row index after a statement that timed out mid-stream, so the next result on that
  connection began with empty slots. Proof: in the failing request's logs, one `pg_analytics_query` has
  `rows` above its `limit`/`creatorCount` (292 from LIMIT 126). The ~35 s per batch was the
  paid-campaigns read timing out. Fixed in #11774 (`scripts/patch-postgres-driver.mjs` resets `rows` at
  ReadyForQuery; the paid-campaigns read covers only kept rows).
  Full logs with stacks and per-request PG events:
  `vercel logs --project sideshift-web --scope side-shift --environment production --status-code 500 --query filtered-v2 --since <iso> --until <iso> --json --expand`
  (run outside the repo; the MCP log tool cuts messages at about 500 chars).

- **Applicants tab badge says N but the page shows "No Applications Yet" (2026-11-24, spacexsi):** the
  badge (`CampaignPageTabs.tsx`, `usePendingInviteLinkSignupsCount`) counts invite-link sign-ups waiting for
  Accept. They are listed only under the job picker's "Signed invites (N)" entry, and the page used to open
  on the remembered job (the tab link carries `?jobId=`). Proof: `job_applications` has 0 rows for the job
  shown, and Firestore `contractsv2` for the company has `status: pending` + `brandReviewsSignup: true`.
  Fixed in #11917: the page opens on Signed invites when the opened job is empty and a sign-up waits.
  Prove on a preview as the Dev Testing Liam brand (it has 3 real signed invites): open
  `?tab=applicants&jobId=<an empty job>` and read the `Job role` button text.

- **Messaged or hired creators still in Pending / old archived campaigns showing under All campaigns (updated 2026-12-15, #16302 / #16470 / #16479):**
  - Since #16302 (2026-12-14), the default Status bucket was renamed from `Unreviewed` to `Pending` (`open`) and **intentionally includes `Contacted` applicants** (New/Reviewed minus contracted; skipped on open-application jobs). Brands that message applicants without accepting them (e.g., paid trial links) see messaged applicants in `Pending`.
  - Since #16479 (2026-12-15), the Status dropdown includes **`Not contacted` (`uncontacted`)** (persisted in `localStorage`) to hide contacted applicants (`lib/applicants/application-status.ts`, `lib/api/applicants/contacted.sql.ts`). Sending a single message while viewing `Not contacted` removes the card immediately and refreshes counts.
  - Since #16470 + #16479 (2026-12-15), `All campaigns` excludes archived listings from all undecided buckets (`isUndecidedTab`: `Pending`, `Not contacted`, `Contacted`), while picking an archived campaign directly still shows its applicants.
  - Proof: the chat schemas are readable with `mcp__cloud-sql-postgres-read-replica__execute_sql` (not the dashboard postgres tool): read the room's `business_references` (`context_domain='job'`) and `chat.messages` for the creator. Which job a screenshot shows: `vercel logs ... --query <jobId>` for `/api/applicants/tiered` at the screenshot time. The fit tabs (Great/Good/Fair) count only the current Status bucket with the brand's filters.
- **Name search returns nothing (since #11538, 2026-11-20):** plain text + Enter runs a TOPIC search. A
  name needs `@name` (or the "Search @name" hint), and it searches only the current Status bucket and filters.
- **"Can't generate an invite link" / Add creators shows no button (fixed #12708, 2026-11-30):** the
  Invite link tab's only action is the footer "Create link" (`components/modals/add-creators/add-creators-picker.tsx`).
  A fixed `min-h-[420px]` body pushed it below the 90vh surface's clipped edge in short windows (~520px
  tall or zoomed in); the screenshot shows the modal ending right under "Expires after / Max uses" with
  no button. Prove it in the agent Chrome: `resize_page` to the reporter's size, then compare the
  dialog's `getBoundingClientRect().bottom` with the button's. No 4xx on `/api/programs/invite` = not an API failure.
- **Posts table "date / engagement % disappeared" (creator sheet Posts tab, Analytics posts; fixed #13434,
  2026-12-03):** since #11504 (11-28) the columns step by the TABLE's width, not the window's
  (`POST_COL_HIDE` + templates in `components/posts/posts-table-skeleton.tsx`). Date and Eng. % were hidden
  under 840px, which hid them in the creator sheet (about 740px in a 1080px window); now they show from 680px. Shares and the
  row menu still need 840. Missing columns at a normal window = this, not missing data. Prove it in agent
  Chrome: find the element whose `containerName` contains `posts-table`, set its width, and count
  `gridTemplateColumns` tracks against the visible cells.

- **Grey tiles with no play icon or count (app "Example videos" shelf, web applicant cards; 2026-12-09, vizi):**
  that is the loading skeleton, not a missing image. App tiles load the cover through ImageKit
  `img.sideshift.app/<storage path>?tr=w-360,h-640,q-70` (`DirectImageURL.swift`, `VideoThumbnail.swift`; an
  uploaded example has `platform: "upload"`). Web card posters load through `/_next/image`
  (`lib/discover/creator-posters.ts`, 4 s timeout per poster). Check fast: `curl app.sideshift.app/api/jobs/<jobId>`
  (public) shows `job.exampleVideos`, curl the cover at the ImageKit URL, and search webapp logs for
  `/_next/image` 4xx/5xx at the screenshot time. All fine = not reproduced: ask for a refresh and a new screenshot.

## Checks

1. Read the reporter's clip. Ergo links (`share.joinergo.com/c/<id>`) need an email code:
   `curl https://api.joinergo.com/api/dashboard/meeting-clip/shared/<id>` returns `{"requiresAuth":true}`.
   Do not enter Liam's email there. Ask the reporter to drop the file in the thread instead.
   The thumbnail is public: `https://share.joinergo.com/t/c/<id>.jpg`.
2. The reporter's browser and window size: PostHog project **633691** (`switch-project` first), using
   `execute-sql` on `events`: `event = 'applicant_viewed'`, `person.properties.email = '<email>'`,
   with `properties.$browser`, `$os`, `$viewport_width` and `$viewport_height`.
   Session replay and exception autocapture are **off** in 633691, so there is no recording to read.
3. Reproduce on app.sideshift.app as the test brand (`~/.claude/bin/agent-signin.mjs <url>`).
   For the Demo Account: company menu → Switch Company → "Demo Org" row → Select. Then use
   `emulate viewport=<w>x<h>x2` and scroll with CDP `Input.dispatchMouseEvent type=mouseWheel`.
   **Switch the test brand back afterwards**: `activeCompany` is shared state (check `users/<uid>.activeCompany`).

## Selecting many creators (campaign Creators tab)

Since #13140 (merged 2026-12-04) the campaign Creators tab and the Creators page both draw
`components/creators/roster/roster-table.tsx`. Header select-all = every row on the current page
(the selection survives paging); Shift-click a row = range from the last clicked row (#13834).
Before #13140 the campaign tab drew `components/campaign-details/creators-table.tsx`, with no
select-all. Run `git log origin/main` on both files first: a fix built on the old table conflicts.

## Reply

- Not reproduced: one line saying you cannot get it to happen and asking for the clip file. Do not
  give a cause.
- Pin question: pins are per device and per browser (localStorage), not shared with teammates.

## Video Reviews player restarts at 0:00 (fixed 12-08, #15185)

- Cause: every queue fetch signs each video URL again (`lib/api/video-submissions/mapper.ts`, 1h GCS V4 URL), and the player took every new URL as a new video. Any background refetch (a save, a verdict, tags, the pay-on-approval 15s poll) restarted a playing video.
- `components/video-reviews/player/use-stable-media-url.ts` now keeps the playing URL while it points at the same object and has more than 10 min left. If it comes back after #15185, check that hook first, not the logs: the logs cannot tie a refetch to one brand.

## "Not posting to marketplace": card says Off Marketplace after List on Marketplace (fixed 12-11, #15639)

- Check the campaign's jobs first: `select id, posting_status, expires_at, residual->>'isHidden', residual->>'inviteOnly' from jobs where program_id='<campaign id>'`. A `completed`, unexpired, non-invite-only job with `isHidden=true` is a **link-only** listing (job editor "Access: link only"); the card reads `hidden` as Off Marketplace (`lib/jobs/listing-status.ts`).
- Before #15639 the button called `POST /api/jobs/status {action:'unarchive'}`, which is a no-op on a job that is already `completed` (`lib/api/jobs/publication.data.ts` `publishExistingJob` returns early) and never touched `isHidden`, yet the modal toasted "Marketplace job published." After #15639 the modal sends `showInFeed: true` (restore and repost) and the server clears `isHidden`.
- The campaign's invite-only job (`inviteOnly: true`) is always hidden on purpose; `getLinkedCampaignJob` skips it.
- Logs: search `/api/jobs/status` with a 30-min window, not the campaign id as text (that returns huge rows).
