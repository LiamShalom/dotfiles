# brand-review-removal

Use when: a brand (or a teammate for a brand) asks to delete or withdraw a review the brand left on
a creator ("delete my review on this creator", "remove the two reviews they left"). Not for a
creator asking to remove an abusive brand review: that is moderation (`scripts/remove-creator-review.ts`,
Actions workflow `remove-creator-review.yml`), which archives to `removedReviews` and blocks that brand
from reviewing the creator again.

## Facts (proved 11-25 and 11-30)

- Brands and staff have no UI to delete a creator review. A brand that tries edits the text down to
  "." or "," (seen 11-30). Reviews live at `users/<creatorId>/reviews/<id>` with `businessId` = the brand's company id.
- Find the brand by its email with internal-dashboard `find_account` (gives the company id). Find the
  creator with the replica: `select id, contractor_id, contractor_name from contracts where company_id='<co>' and contractor_name ilike '%<name>%'`
  (contracts has `id`, not `contract_id`). Then read `users/<creatorId>/reviews` (small; no
  collection-group index on businessId).
- The creator totals live on the users cone: Firestore `users/<id>` reviewCount/reviewRatingSum/averageRating
  and PG `creators` review_count/review_rating_sum/average_rating (join `persons p on p.id=c.person_id`, `p.user_id=<uid>`).

## Delete (withdraw, not moderation)

Script template: `playbooks/brand-review-removal.ts` next to this file (copy it to your job tmp; set W,
BUSINESS and TARGETS; W is a current worktree with node_modules and `packages/data-repos/dist`). It checks businessId, then in `runInTransaction` deletes
the review and calls `usersDomainRepo.setReviewAggregates(id, recountReviews(docs, reviewId), {kind:'tx',tx})`.
Run from that worktree: `PG_ALLOW_PRODUCTION=1 npx tsx <script>` (dry run), then `--apply`. Without
`PG_ALLOW_PRODUCTION=1` it fails `PRODUCTION_DATABASE_REFUSED`. Output shows `[pgwrite-done] cone=users`.

Verify: the reviews subcollection is empty of that brand's doc, and both Firestore and PG totals match the recount.
#product-bugs (C09AYPYCXE3) is a SideShift-only channel (its saved scope is wrong): post with `ACCOUNTS=none`.
