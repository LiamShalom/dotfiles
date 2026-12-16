# Campaign submissions (upload review, link-only, and revisions)

Use when: a creator says a campaign only lets them submit a link instead of uploading a video (or vice versa), a creator has two active contracts for the same brand with different submission settings, a brand or creator asks about a submission stuck on "Awaiting creator" (`revisions_requested`) or a missing revision notification/Resubmit card, or a brand asks for a way to nudge creators on requested revisions. Also when a brand says the Submissions page shows 0 or too few videos for a creator, or calls submissions "glitchy" in a dispute.

Facts below were checked on `origin/main` and the read replica on 2026-12-14. Code moves: if a file or line here no longer matches, fix this file (step 7 of the skill).

## How submissions work

- **Submission modes live on the campaign, not on the creator.** In `components/modals/contract-detail-modal.tsx` (`submissionCapabilities`, lines 249–255; `openSubmissionFlow`, lines 746–757):
  - `video`: `videoReviewsEnabled` (or `contentMode === 'video_submissions'`) opens the video upload flow (`directToDriveEnabled` routes uploads straight to Drive).
  - `links`: `linkSubmissionsEnabled` (or `contentMode === 'link_submissions'`) opens the link submission flow.
  - When both are enabled, the creator sees a submission-method picker. When only `linkSubmissionsEnabled` is true (`videoReviewsEnabled = false`), clicking Submit opens the link-only flow.
  - On Postgres `campaigns`, these flags are `setting_video_reviews_enabled`, `setting_link_submissions_enabled`, `setting_direct_to_drive_enabled`, `setting_split_video_submissions`, `setting_require_manual_approval_for_payout`, and `setting_require_script_approval`.
- **Upload-only with no social handle required (`coldtrace-sideshift: upload video without handle`, 2026-12-15):**
  - `ugc` (Canvas UGC) campaigns always collect a handle (`campaignCollectsHandles` in `lib/ads/ad-auth-platforms.ts:89-96`) even with "Verify creator accounts" off (`handleOAuthPlatforms: []`) and `postsByPlatform` set to `0` (`resolveAccountsRequirement` in `lib/campaign-join/accounts-gate.ts:383-384` falls back to `rule: 'any'`).
  - The campaign type that lets creators upload video files with zero handle prompt is **`Paid ads`** (`campaignType: 'paid-ads'`) with **Settings → Run ads from creator accounts → Require ads access from creators** turned **off** (it starts ON by default in the wizard; checked live on `app.sideshift.app/campaigns/create`). With it off, `persistedPlatforms` (`components/campaigns/wizard/types.ts:1418`) writes `[]`, `effectiveVideoReviewsEnabled` (`types.ts:1218`) stays `true`, `campaignCollectsHandles` returns `false`, and `resolveAccountsRequirement` returns `NOT_REQUIRED`.
  - Editing an existing `ugc` campaign to `paid-ads` is allowed (`components/campaigns/wizard/campaign-wizard.tsx:2676`), drops `requirements.platforms` to `[]`, and `relaxesAccountsRequirement` (`lib/api/campaigns/campaigns-leftovers-update.usecase.ts:793,1085`) releases existing `activation_blocked_by = 'accounts'` contracts via `releaseContractsUnblockedByCampaign`.
- **One creator can hold multiple active contracts for the same brand.** A creator who reports "I can only submit a link for this brand" may have opened a link-only contract instead of the brand's upload-review contract. Always check all of the creator's contracts for that company before assuming a campaign setting is wrong.
- **Submission review statuses (`video_submissions.status`):**
  - `pending` — awaiting brand review.
  - `revisions_requested` — displayed in the brand review workspace as `"Awaiting creator"` (`components/video-reviews/review-status-badge.tsx`) with `"Sent back <ago>"` (turns red at >=14 days in `components/video-reviews/video-composer-pane.tsx`). Brands can still Reject, Revise, or Approve a `revisions_requested` submission (`lib/api/video-submissions/review.usecase.ts` only blocks verdicts on terminal `approved`, `rejected`, or `library`).
  - `approved`, `rejected`, `library` — terminal statuses.
- **What happens when a brand requests revisions (`PUT /api/video-submissions/[submissionId]/review`):**
  - `lib/api/video-submissions/review-notifications.ts` sends a brand DM plus a clickable `RevisionChatWidgetV1` URL (`${getBaseUrl()}/chat-widgets/revision/<token>`, CTA `/video-submissions?filter=revisions&postId=<submissionId>&action=resubmit`) in the creator's DM conversation.
  - A bell notification (`createNotification`, `review-notifications.ts:160-174`) is persisted only when `status === 'approved'`, not on `revisions_requested`.
- **Nudging creators:**
  - `POST /api/contracts/[contractId]/nudge` (`lib/api/contracts/nudge.usecase.ts`) only applies to influencer-deal contracts (`listsCreatorTerms`); it does not nudge video submissions.
  - Revision nudge for `revisions_requested` submissions (`POST /api/video-submissions/[submissionId]/nudge` + single and bulk `Nudge` buttons on `/submissions`) was built in PR #16145 (check `origin/main` to confirm whether it has merged before claiming it is live).
- **Code guard for new submission endpoints:** `lib/api/video-submissions/submission-scope.ts` (`assertSubmissionEditAccess`, line 74) owns the 3-part authorization check (`assertSubmissionAccess`, masked `assertSubmissionCampaignAllowed`, and `memberAllowsRequestScope(..., 'video-submissions:write')`). Reuse it rather than calling `getContractV2` directly, or `__tests__/contracts/readers/vs-contract-mask-callsites.test.ts` fails in CI.

## Symptom → cause → proof

| What they see | Likely cause | How to prove it |
| --- | --- | --- |
| Creator can only submit a link (no video upload button) | Campaign has `setting_video_reviews_enabled = false` and `setting_link_submissions_enabled = true`, or creator opened the wrong one of two active contracts for the brand | Check 2 (`contracts JOIN campaigns` on `contractor_id`) shows each active contract's `setting_video_reviews_enabled` and `setting_link_submissions_enabled`. |
| Creator says they cannot submit on a newly accepted campaign | Contract is still `pending` (held on `activation_blocked_by = 'accounts'`) — `startSubmission` in `contract-detail-modal.tsx:763-765` redirects pending contracts to the "You're in" popup | Check 2 (`contracts.status` and `activation_blocked_by`). If held on accounts, see `campaign-joining.md`. |
| Brand sees submission stuck on `"Awaiting creator"` / `"Sent back …"` | `video_submissions.status = 'revisions_requested'` and creator has not uploaded a new version yet | Check 3 (`video_submissions` row: `status`, `current_version`, `submitted_at`, `reviewed_at`, `feedback`) + Check 4 (`chat.messages` for `/chat-widgets/revision/`). |
| Brand's Submissions search for a creator shows "No videos match" or fewer than they have | Search matched only `video_submissions.creator_name`, the name typed at signing (often a first name, and it can differ between one creator's submissions), not `persons.name` that disputes and payouts show. Fixed in PR #17453 (search also reads the account name) | `select creator_name, count(*) from video_submissions where contract_id=… group by 1` vs `persons.name`. The brand's dispute counter-evidence (`get_dispute_evidence` include brand) shows the search box text. |
| Brand asks for a nudge button on revisions | `POST /api/contracts/[contractId]/nudge` is influencer-deal only; submission revision nudges live under `POST /api/video-submissions/[submissionId]/nudge` (PR #16145) | Check whether `app/api/video-submissions/[submissionId]/nudge/route.ts` is on `origin/main`. |

## Checks (read replica + Firestore)

Postgres has **no `users` table** — resolve a creator's `uid` from their email in Firestore `users` first (`query_collection` on `users` where `email == '<email>'`). When checking analytics/telemetry from BigQuery, note `scripts/bq-q.mjs` lives on `origin/main` (an older main checkout may not have it).

1. **Resolve the creator UID (Firestore):**
   Query `users` where `email == '<creator email>'` (or read `creator_id` directly from `video_submissions` if you have a `submissionId` from a `/submissions?submissionId=<id>` URL).

2. **All contracts and submission-mode flags for the creator (Postgres read replica):**
   The creator column on `contracts` is `contractor_id`, and the campaign foreign key is `campaign_id` (not `program_id`).
   ```sql
   SELECT c.id AS contract_id, c.status AS contract_status, c.campaign_id,
          p.name AS campaign_name, p.company_id,
          p.setting_video_reviews_enabled,
          p.setting_link_submissions_enabled,
          p.setting_direct_to_drive_enabled,
          p.setting_split_video_submissions,
          p.setting_require_manual_approval_for_payout,
          p.setting_require_script_approval
   FROM contracts c
   JOIN campaigns p ON p.id = c.campaign_id
   WHERE c.contractor_id = '<creator id>';
   ```

3. **Submission state and revision history (Postgres read replica):**
   ```sql
   SELECT vs.id, vs.status, vs.format, vs.current_version,
          vs.submitted_at, vs.reviewed_at, vs.feedback,
          vs.contract_id, vs.program_id, vs.company_id, vs.creator_id
   FROM video_submissions vs
   WHERE vs.id = '<submission id>';
   ```
   To list a creator's submissions on a campaign, filter by `vs.creator_id = '<creator id>' AND vs.program_id = '<campaign id>' ORDER BY vs.submitted_at DESC`.

4. **Confirm revision DM / Resubmit widget landed in chat (Postgres read replica):**
   `chat.messages` stores message text in `plain_text` (there is no `body_text` or `sender_id` column).
   ```sql
   SELECT m.id, m.conversation_id, m.message_kind, m.plain_text, m.created_at
   FROM chat.messages m
   WHERE m.plain_text ILIKE '%/chat-widgets/revision/%'
   ORDER BY m.created_at DESC
   LIMIT 10;
   ```
   Filter further with `AND m.conversation_id = '<conversation id>'` or `AND m.plain_text ILIKE '%<submission id>%'` (if the submission ID is not only inside the base64 token, join through the creator's DM conversation).

## What to reply

- **Creator in two contracts (one link-only, one video upload):** Tell them which campaign is link-only and which campaign accepts video uploads, and tell them to open the upload-enabled campaign in their active contracts to submit the video. Remember that if a creator asks about a brand they have a contract with, widen channel scope only for proven accounts on that creator's contracts (never leak another brand's data).
- **Campaign intentionally link-only:** State that the campaign currently has link submissions enabled and video review uploads turned off, and that the brand can toggle video reviews in campaign settings if they want file uploads.
- **Submission awaiting revisions:** State the exact status (`Awaiting creator`), when revisions were requested, whether the Resubmit card landed in chat, and that the brand can either wait for the creator to resubmit or still Approve/Reject directly from the submission drawer.
