const W = '/Users/liamshalom/sideshift-monorepo/.claude/worktrees/fix+payout-method-label-last4';
const BUSINESS = 'jZ79XRHWPAg2iZnwC97cV8uS6Pt1';
const TARGETS = [
  { student: '9pIodJXtcShO4WY7yEZnCEmhuzt1', review: 'qZVPXUQesKLxDJ59dRu7' },
  { student: 'nOzV8xhq2FeQDR4guYlpLGvz3pO2', review: 'AFia19Mtv4jeKKLiCQHR' },
];
const apply = process.argv.includes('--apply');

async function main() {
  await import(`${W}/scripts/env`);
  await import(`${W}/scripts/_server-only-shim`);
  const { db } = await import(`${W}/utils/firebase/admin`);
  const { runInTransaction } = await import(`${W}/lib/repos`);
  const { usersDomainRepo } = await import(`${W}/lib/repos/users-repo`);
  const { recountReviews } = await import(`${W}/lib/api/misc/utility/data`);

  for (const { student, review } of TARGETS) {
    const userRef = db.collection('users').doc(student);
    const reviewsCol = userRef.collection('reviews');
    const reviewRef = reviewsCol.doc(review);
    const snap = await reviewRef.get();
    const u = (await userRef.get()).data() ?? {};
    console.log(student, 'review exists', snap.exists, 'business', snap.data()?.businessId,
      'before', JSON.stringify({ reviewCount: u.reviewCount, reviewRatingSum: u.reviewRatingSum, averageRating: u.averageRating }));
    if (!snap.exists || snap.data()?.businessId !== BUSINESS) { console.log('skip: missing or not this brand'); continue; }
    const all = await reviewsCol.get();
    console.log('  after totals', JSON.stringify(recountReviews(all.docs, review)));
    if (!apply) continue;
    await runInTransaction(async (tx: any) => {
      const s = await tx.get(reviewRef);
      if (!s.exists || s.data()?.businessId !== BUSINESS) throw new Error('changed');
      const docs = await tx.get(reviewsCol);
      tx.delete(reviewRef);
      await usersDomainRepo.setReviewAggregates(student, recountReviews(docs.docs, review), { kind: 'tx', tx });
    });
    console.log('  applied');
  }
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
