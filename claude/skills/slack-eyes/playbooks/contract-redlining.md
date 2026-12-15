# Contract redlining (creator ↔ brand contract negotiation)

Use when: a teammate or brand reports a problem in the contract negotiation flow: the creator's
"Propose changes" editor (`/contracts/<id>/propose`), the brand's "Review changes" side, a creator
who cannot sign after the brand answered, "Send to <brand>" with nothing to send, or the invite
page buttons "Review their changes / Share contract / Decline invite".

## Where things live (checked 2026-11-25, #12236)

- Editor page: `app/(creator)/contracts/[contractId]/propose/page.tsx` hosts `NegotiationWorkspace`
  (`components/agreements/negotiation-workspace.tsx`); the creator side is `CreatorComposer`.
  Back goes to `/campaign-invite/<id>`, or to `/contracts/<id>/agreement` with `?from=agreement`
  (a staged new agreement on a live contract).
- The brand's answer message links to `/campaign-invite/<id>?updateReview=1&answered=1`, which forwards
  to the editor (`answerReviewPath` in `lib/api/agreements/answer.usecase.ts`).
- Since #12236 the composer footer shows **Sign contract** once the brand answered and nothing is left to
  send (every change accepted, no own edits/terms/comments). It goes to `/campaign-invite/<id>?sign=1`
  (panel `initialAction: 'sign'` opens `acceptProgramInvite` once the agreement read says signing is next)
  or the agreement page for `?from=agreement`.
- An invite created by an open listing (`contractsv2.openApplicationJobId` set) never shows the invite
  page: it forwards to `/explore?tab=my&sign=<id>` (Sign & apply). Check that field before you test.

## Data

- State: Postgres `agreement_states` (`state`: null = never negotiated, `awaiting_sender` = waiting on the
  brand, `awaiting_recipient` = creator's turn, `signed`), versions in `agreement_versions`.
- Drive a test negotiation over the API with Firebase ID tokens (test creator + Dev Testing Liam via
  `.codex/with-test-secrets`): `GET /api/agreements/<id>`, creator `POST .../proposals
  {baseVersionId, terms:{perPostRate}}`, brand `POST .../proposals/<versionId>/answer {action:'send', terms}`.
  Test contract used: `bqj4dQfp7oD2TOrTQcFH` (open-listing, Dev Testing Liam × test creator).

## New contract on a live contract: creator's app says "This contract is already signed" (ngl: new contract shows already signed, 12-09)

- A brand's "Send new contract" (raise a base, change terms) writes `agreement_versions` `origin new_agreement`,
  `agreement_number 2`, `signed_at null`; the contract row and payouts keep the old terms until the creator signs
  (`lib/api/agreements/send-draft.usecase.ts`). So "payouts still show 600" is expected until then.
- iOS 2.30 (store build 651) never reads the agreement: it calls `GET /api/internal/creator/contracts/<id>/pending-details`
  (400 on an active contract) and shows "This contract is already signed". iOS reads `GET /api/agreements/<id>` and
  routes to the new contract only from 2.31 (`routeToNewContract`, mobile #469, build 653+). Proof: webapp logs for the
  contract id show `pending-details` 400 and no `/api/agreements/<id>` from the creator; PostHog project 202481
  `$app_version` 2.30.
- Workaround until 2.31 is live: the creator signs on the web at `app.sideshift.app/contracts/<id>/agreement`
  (25 agreement-2 signatures in the 14 days to 12-09). Check her view with a minted token: `GET /api/agreements/<id>`
  → `stagedAgreement true, turn creator`. 12-09: 77 open agreement 2+ (63 on active contracts, 56 creators; 14 on
  expired/cancelled ones). 47 of the 56 opened the app in 14 days on iOS 2.30 (PostHog 202481 `Application Opened`),
  so every iOS creator is in this state until 2.31 ships. Android has no new-contract screen at all (no port issue).
- App Store state (read-only) from the Mac Studio: ES256 JWT with `~/testflight/secrets` there, run over
  `ssh -i ~/.config/sideshift-pool/macbook_ed25519 -o UserKnownHostsFile=~/.config/sideshift-pool/known_hosts`
  with `PATH=/opt/homebrew/bin:$PATH` (12-09: 2.31 WAITING_FOR_REVIEW, build 654).

## Redlines on a campaign invite link "not showing up" (checked 2026-12-15)

- A signed-out creator or talent manager opening `/campaign-invite/link/<token>` can click **Propose changes**
  (`InviteContractEditor` in `app/(public)/campaign-invite/link/[token]/client-page.tsx`) and mark up the contract
  before having an account. Edits stay only in browser `sessionStorage` (`invite_agreement_draft` in
  `components/campaign-invite/invite-agreement-draft.ts`).
- Clicking **Send** while signed out saves the draft to `sessionStorage` and opens `InviteAuthDialog`
  ("Create an account to send your changes"). Closing the dialog clears the draft; nothing reaches SideShift until
  they finish signing up or logging in (and for a manager, picking/adding the influencer via `ContractLinkPicker`),
  which creates the contract and redirects to `/contracts/<contractId>/propose` with `initialCarried`, where they
  must click **Send** to call `submitProposal`.
- Checks: Firebase Auth `getUserByEmail` + Postgres `persons`, `agreement_guest_links`, `agreement_states`, and
  `agreement_versions` (`version_number > 1`); Firestore `programInvites` `usedCount` for the campaign's links;
  `GET /api/programs/invite/<token>` (`contractEditable`) and `.../agreement` (`negotiable`). If the email has no
  account and `usedCount` is 0, no proposal was ever sent.
