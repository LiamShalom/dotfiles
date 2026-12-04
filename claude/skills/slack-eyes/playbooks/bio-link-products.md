# Creator bio links (SideShift link in bio)

Use when: a creator or brand says a "link in bio" or creator link shows the wrong products, too few
products, products they did not order, an error ("This page couldn't load") or a blank page, or a brand
asks what a bio link is for or why a link shows its whole catalog. Read the screenshot first: it shows
which host the link is on.

Facts below were checked on `origin/main` and live HTTP on 2026-11-20. Code moves: if a file or line
here no longer matches, fix this file (step 7 of the skill).

## How it works

- Each active contract gets a link row. The page `/b/<brand>/<creator>` (use case
  `lib/api/bio-links/bio-links.usecase.ts`, `destinationFor`, around line 81) picks what to show:
  1. a website-mode setting with a valid URL: send the tap to that website, no product read;
  2. else the products the brand picked on the campaign's bio-link setting (`productIds`), in its order;
  3. else, if none of the pick is on sale (a resync archived it): the campaign's assigned products
     (`commerce_campaign_products`) that have an outbound URL;
  4. else the brand's whole catalog (`data.catalog`, capped at `BIO_LINK_PRODUCTS_MAX`).
  So "it shows products nobody ordered" means no pick and no assigned product: the catalog is the fallback.
- A tap goes to the product URL with bio UTMs. When the URL is on one of the brand's connected stores, the
  creator's `ss` tracking code is added (`outboundUrl`). A failed code lookup still sends the tap, without
  the code (log event `bio_link_tracking_code_failed`).
- `melaxin.shop` IS served by SideShift: `lib/white-label/host-routing.ts` `BIO_LINK_HOSTS` rewrites
  `melaxin.shop/<creator>[/<code>]` to `/b/dr-melaxin/<creator>/<code>` and serves the brand's static site
  (`public/melaxin-shop/`) on `/`, `/us`, `/uk`, `/tiktok`. Creator slugs there look like `m-<handle>`.
  Since #12853 a website-mode link answers 200 with a meta refresh (`BioLinkRedirect`), not `redirect()`.

## Symptom to cause to proof

| Symptom | Cause | Proof |
|---|---|---|
| Link shows 3 products the creator did not order, or the wrong ones | No pick and no assigned products, so the catalog fallback shows; or a new store product was never assigned | `commerce_campaign_products` rows for the campaign; the campaign's bio-link setting `productIds` |
| New product missing | Catalog not synced or product not assigned to the campaign | Run the store catalog sync, then assign the product to the campaign |
| melaxin.shop link sometimes lands on `melaxin.shop/signup?returnTo=/uk…` with SideShift's 404 "This page had a bad hook" | Fixed in #12853 (dr melaxin, 2026-12-01). The `/b/` page streams, so `redirect()` came back as `NEXT_REDIRECT` inside a 200 body, and the app router followed it in-page. A same-host target (`/uk`) fetched as RSC matches the business `[...catchAll]` page, and ProtectedRoutes sends signed-out visitors to `/signup`, which is a creator slug on that host, so the 404 | Prod repro: on any Next page on melaxin.shop, `window.next.router.replace('/uk')` lands on `/signup?returnTo=…`. `curl -H 'RSC: 1' https://melaxin.shop/uk` shows `x-matched-path: /[...catchAll].rsc`. The proxy cannot see the `rsc` header: Next strips flight headers before middleware |
| "This page couldn't load" in Instagram's in-app browser | Not proven for any case yet. On 2026-11-20 (melaxin) every melaxin.shop URL returned 200 in under 1 s with an Instagram iPhone user agent, so it could not be reproduced | see checks |

## Checks

1. Read the host in the screenshot (address bar). `melaxin.shop` or a `*.vercel.app` host is the brand's
   own page; `app.sideshift.app/b/...` (or the SideShift bio host) is ours.
2. Fetch the exact link with an Instagram user agent and time it:
   `curl -s -o /dev/null -w "%{http_code} %{time_total}s\n" -m 20 -A "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Instagram 350.0.0.0.0" <url>`.
   Also fetch `/products.json` on a brand's own page: the page loads it on start.
3. A tool cannot tell which link a screenshot shows. If the screenshot has no path (the error page hides
   it), ask for the exact link before you search Vercel logs.
4. For wrong products, read the campaign's bio-link setting and `commerce_campaign_products` (Firestore or
   replica) and follow the `destinationFor` order above.

## What to reply

- Wrong products: say what the link shows now and what the brand must pick or assign; once fixed, say it is fixed.
- Error that does not reproduce: one line, it loads on your side, and ask for the exact link and whether
  reload or Safari works. Do not name a cause.

## "How do I get a link for creator X"

Every activated contract already has one (made on accept, `lib/bio-links/activation.ts`). Find it on the
replica: `contracts` by `company_id` and `contractor_name` gives the contract id, then
`creator_bio_links` (join `bio_link_brands` on `company_id`) by `contract_id` gives the slug. The URL is
`app.sideshift.app/b/<brand slug>/<creator slug>/<ig|tt|yt>`. The creator sees it on her contract under
"Link in bio" (web `contract-detail-modal.tsx`, iOS ActiveJob overview). `contracts.creator_id` can be
null in PG: match on `contract_id`, not creator. (afina: creator bio link, 2026-11-30)

## "Make links for her second account"

A link is unique per (company, creator) (`creator_bio_links_company_creator_key`), so a creator with two accounts on
one contract gets one slug. Since #13553 (2026-12-03) a second slug opens the same link: dispatch
`add-bio-link-alias.yml` on main with `company`, `link` (current slug), `alias` (new slug); run `execute=false` first,
read the `link … | contract …` line, then `execute=true`. Rows land in `creator_bio_link_aliases`. Proof: curl
`<domain>/<alias>/ig` and a `/go/<product>` tap. Website taps carry the alias in `utm_content`; a campaign on Amazon
provider links (Melaxin since 2026-12-03, `melaxin-amazon-attribution-setup`) gives both slugs the same per-contract
Amazon tag, so Amazon shows them as one creator. (melaxin: second account links, 2026-12-03)
