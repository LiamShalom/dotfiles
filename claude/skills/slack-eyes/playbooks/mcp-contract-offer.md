# MCP contract offers and invite links

Use when: a teammate or brand builds creator contracts through the brand SideShift MCP (Claude
connector, API key or OAuth app) and asks why a call was refused, how to make an unsent draft, how to
check a contract before sending, or why building a contract is slow. Also when they ask for new MCP
contract tools (copy a contract, clause edits, deal terms).

Facts below were checked on `origin/main` on 2026-12-10, after #15564 merged. Code moves: if a file or
line here no longer matches, fix this file (step 7 of the skill).

## How it works

- **Two ways to give a creator a contract.**
  - `contracts_offer` (`lib/sideshift-ai/consolidated-tools/namespaces/contracts.ts:302`) offers a
    contract to one known creator and sends the invitation.
  - `creators_manage(kind="invite_link", action="create", campaign_id, fields={...})` makes a campaign
    invite link. **Creating a link sends nothing**, so a link is the unsent draft. Do not promise a
    separate "draft" state on `contracts_offer`.
- **Read a link's contract back before anyone joins** (since #15564): `creators_query(view="invite_link",
  invite_id)` → MCP tool `get_invite` → `GET /api/oauth/v1/invites/{id}`
  (`lib/sideshift-ai/consolidated-tools/namespaces/creators.ts:51`). It returns `paymentStructure`,
  `requirements`, label, expiry, uses, and `contract` (document, format, `brandFieldValues`) only with
  the `contracts:read` scope. **No `contract` in the result = the link uses the campaign's own
  contract.** Signature answers (image data URLs) are left out of `brandFieldValues`
  (`lib/api/campaigns/campaigns-leftovers-invites.usecase.ts:756`). A missing, other-company or team
  invite is 404.
- **null post counts:** since #15564 a `null` on an optional, non-nullable argument is dropped before
  validation on the remote MCP (`omitNullForOptionalArgs`, `lib/mcp/catalog.ts:771` and the
  consolidated catalog). `minPosts: null` / `maxPosts: null` on a link then use the campaign's value.
  Before #15564 that was "Expected number, received null".
- **Brand fields:** a link or offer is refused until every brand field of the campaign's contract is
  filled (`assertBrandFieldsCompleteForCampaign`, `campaigns-leftovers-invites.usecase.ts:442`). Lead
  from an earlier run (not re-proved here): the refusal lists every field, the signature included.
- **Whole-document edits only (today):** `fields.contract_content` replaces the whole document. A
  redline means the agent resends the whole contract (about 36 KB); that is where the 2+ minutes per
  contract go. Clause-level edits and copy-from are only specced (`docs/mcp-contract-spec` branch,
  `docs/features/2026-12-10-mcp-contract-from-standard/spec.md`), not built.

## Refusal text → cause

| What they see | Cause | Where |
| --- | --- | --- |
| "This campaign's rate is set per creator. Use Set terms to give this link a rate, then copy it." | The campaign has per-creator pay, and the link has no `payment_structure`. | `lib/campaigns/rate-set-per-creator.ts:42` |
| "Invalid payment_structure — Payment schedule is required and must be a number" | A fixed fee needs `paymentSchedule` (days, e.g. 30) unless pay is per post or analytics only. | `lib/payment-structure-validation.ts:364` |
| "The contract document changed. Refresh it before sending the invitation." | Lead: a pending contract for the same creator and campaign is reused and its old file no longer matches. Cancel the old pending invite first. | `lib/api/campaigns/misc/send-campaign-invite.usecase.ts:233` |
| "Before adding creators, a team member with contract or payout permissions must review and accept how payouts and liability work" (428 → 409 `payout_liability_ack_required` since #16699; 500 `internal` before) | The target company (`companies.payout_liability_acknowledged`) has not accepted the one-time payout & liability terms. Never set the flag for them (legal consent + audit evidence). Send them `https://app.sideshift.app/dashboard?acceptPayoutTerms=1&companyId=<companyId>` (opens `PayoutLiabilityGate` directly, including for contracts-only members who lack Payouts access). | `lib/contracts/payout-liability-gate.ts:36`, `components/payout-liability/payout-liability-host.tsx` |
| A tool the thread says exists is missing | The chat loaded its tool list before the deploy. Reconnect the connector or start a new chat. | — |

## Checks

1. Is the change live? `node scripts/prod-live.mjs <PR> --wait` (do not judge from the merge commit).
2. Reproduce on a preview as the test brand, with no browser:
   - Firebase token: `testAccountRecord('brand')` from `~/session-board/scripts/signed-in-check.mjs`
     under `.codex/with-test-secrets` (`value.stsTokenManager.accessToken`).
   - Mint a live key: `POST /api/oauth/manage/api-keys` with Bearer and
     `{name, mode:'live', scopes:[...]}`. The secret is `data.apiKey` and the id is `data.key.id`.
   - MCP: `POST /api/mcp` with `x-api-key`, `accept: application/json, text/event-stream`, JSON-RPC
     `tools/call`. The answer is one `data:` SSE line.
   - Test brand campaigns are per-creator rate: a working link is
     `fields: { requirements: { minPosts: null, maxPosts: null }, payment_structure: { type: 'fixed', fixedAmount: 100, paymentSchedule: 30 }, max_uses: 1, expires_in_days: 1 }`.
   - Clean up: `DELETE /api/oauth/v1/invites/{token}` and `DELETE /api/oauth/manage/api-keys/{id}`.
   - `agent-signin.mjs` can fail with "Failed to find browser context": the API path above does not
     need a browser.

## What to reply

- One line, the answer first. Name the tool call they should use (`creators_query view="invite_link"`
  to check a link, a link as the unsent draft).
- After a deploy, add "reconnect the connector or start a new chat".
- Do not promise dates for specced items. Say "specced" only with a plain word for it ("planned"):
  a teammate asked what "specced" means.
