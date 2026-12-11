# Discover creator card: videos show as still images

Use when: a brand says a creator's videos on Discover (the creator card or its story player, three thumbnails along the bottom, progress bars on top) "are just images" or do not play, or a grid card does not play on hover.

## How it works (checked 2026-12-10)

- The player is `components/recruit/creator-video-stage.tsx`. It plays a post only when the post has `videoCopy` (our stored copy, `top-post-videos/{uid}/{postId}.mp4`) or `previewUrl` (a 4 s clip made by the weekly refresh-top-posts job from the copy). Otherwise it shows the cover for 5 s and moves on.
- Copies are made by `lib/top-post-videos/copy.ts` (`scheduleMissingTopPostVideoCopies`), started by a brand's read of `/api/internal/creator/profile` (`lib/api/internal-creator/profile/get.usecase.ts`) and by the applicants top-posts route. Paid lookup: one per post per week, 6 per creator per day.
- Until #15496 (merged 2026-12-10) the card read the profile with `topPostsLimit=0`, so no copy started, and creators outside the scored backfill (`scripts/copy-top-post-videos.ts --scope=scored`) never got one. Since #15496 any brand read with `topPostsLimit=0` (card open, grid hover prefetch, applicant sheet, chat panel) starts copies of the top 3 by views after the response.
- A TikTok photo slideshow (cover URL has `tt_photomode`) has no video and never gets a copy: that post stays a still. Uploads (`platform: upload`) play their own file.

## Checks

1. Find the creator (`find_account`), then read `users/<uid>/topPosts` with `select videoCopy, previewUrl, platform, link`.
2. No `videoCopy` on an Instagram or TikTok video post: open the creator's card once as a brand (`agent-signin.mjs`, then fetch `/api/internal/creator/profile?userId=<uid>&topPostsLimit=0` with the Firebase token from IndexedDB `firebaseLocalStorageDb`). The copy lands in about 10 s; read the docs again.
3. Copy still missing: Vercel runtime logs for that request (pass the deployment id; the `query` filter alone is ignored) show `[video-download]` / `[top-post-videos] copy failed` lines.

Do not measure copy coverage from `creators.top_posts_for_card` in Postgres: it never carries `videoCopy`. Sample the `topPosts` collection group instead.

## After a typed search (checked 2026-12-11)

- A typed search on Discover (`POST /api/recruit/creators`, `lastDoc.phase: "semantic"`) gives each card the posts the search service matched. They carry no `videoCopy` and no `previewUrl` (0 of 60 on a "Korean" search), and the popup uses these seed posts over the profile's `topPosts` (`components/creators/profile-card/creator-profile-card.tsx` `seedPosts`). Before #15637 the stage showed each cover for 5 s and moved on, so "no videos play" after a search. Without a search the same creators play.
- Since #15637 (live 2026-12-11) such a post shows a play button that opens the platform's own player (`InlineVideoPlayer`). Grid hover in search results still shows stills: it needs saved files from the search service.
- Reproduce with the exact typed search in prod (type it and press Enter; `?q=` in the URL does not run it). Branch previews have no topic search (they fall back to a name search).
