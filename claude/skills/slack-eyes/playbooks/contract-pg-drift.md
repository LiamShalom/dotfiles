# Contract status differs between the list and the action

Use when: a brand's Creators tab shows a creator as Invited/Active, but a row action (Cancel, Remove) fails with "Cannot cancel contract with status declined" (or another status), or a count on the Creators tab does not match what the creator did. The error is often only in a screen recording: crop the toast at the video's own resolution (`ffprobe` the width first).

Facts proven on 2026-12-10 (sideshift-eng: cancel declined contract error):

- The Creators list reads Postgres `contracts`. Cancel re-reads Firestore `contractsv2/<id>` and refuses a terminal status (`lib/api/contracts/cancel-cas-result.ts`). So the toast means the two stores disagree. Compare `contracts.status` with the Firestore document's `status`.
- Postgres `updated_at` can be newer than the Firestore `updatedAt` and the row can still be stale. A bulk stamp (`scripts/backfill-contract-awaiting-brand-approval.ts`, 2026-11-21) moved `updated_at` without syncing the other columns, so the hourly reconcile (`reconciliation_findings`, cone `contracts`, class `real_stale`) does not report these rows.
- To find every drifted row for one status: list the Firestore ids with that status (`where('status','==',X).select()`, ADC from `.env.local` works locally, ~1 minute for 80k), then compare counts per first id character with `select left(id,1), count(*) from contracts where status=X group by 1`. Narrow to two characters, then diff the ids. `test-contract-*` and `ios-*` ids are fixtures: ignore them.
- Repair: `scripts/repair-unmirrored-contract-declines.ts` (workflow `repair-unmirrored-contract-declines.yml`, main only, dry run by default) replays CT7 with the values Firestore holds. Copy it for another status with that status's own typed command. `replay-doc-ids.yml` refuses the contracts cone.
- The Firestore `declinedAt` is a Timestamp. String range filters in the dashboard and Firestore MCP tools return 0 for it.
- `PGWRITE_CONTRACTS_RECOVERY` has no row in `rollout_flags` (off), and the contracts reconcile is report-only by the owner's decision. Changing either belongs to the data-repos owners, not to this job.
