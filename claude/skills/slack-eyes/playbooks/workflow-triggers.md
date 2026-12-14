# Workflow triggers, send-once guards, and deleting workflow messages

Use when: a brand or teammate says a workflow fired too early (for example "You're approved" sent to
unapproved applicants), missed creators who accepted an invite or are still held on accounts, sent
duplicate DMs to the same creator across campaigns or runs, asks for a "send only once per creator"
option or an "is not in collection" check, or asks how to delete messages a workflow sent by mistake.

Facts below were checked on `origin/main` and the read replica on 2026-12-14. Code moves: if a file or
line here no longer matches, fix this file (step 7 of the skill).

## The rule for this topic: check the run history and contract state first

Workflow symptoms look identical from the outside ("it sent twice", "it fired on an applicant", "no
Delete button on the message"). Check `workflow_engine_runs`, `workflow_engine_fired`, `contracts`,
and `chat.messages` on the read replica before answering or editing code. Never tell someone a
messaging change is live until BOTH Vercel production AND Cloud Run `messaging-api-prod` have rolled
out (`Messaging image deployment` workflow on `main`).

## How it works

- **Contract offer vs acceptance triggers** (`lib/workflows/engine/pollers/sources.sql.ts`, PR #16034):
  - `contractStatusChanged` (`offered`) skips applications with `awaiting_brand_approval = true` so
    pending applicants no longer trigger offer workflows before a brand approves them.
  - `creatorAccepted` fires once per contract when a creator is accepted into a campaign: either the
    first approved application/join `handle_requests.reviewed_at` (filtered structurally to
    `campaign-join` / null platform+handle or non-null `submission_id` so later typed handle adds
    never override it), or an invite-link / direct-invite acceptance (`invite_accepted = true` and
    `awaiting_brand_approval = false`, anchored on `LEAST(activated_at, accepted_at, seat_reserved_at,
    ad_performance_acceptances[0].acceptedAt)` so it fires even while held on `activation_blocked_by
    IN ('accounts', 'ad_authorization')`). Declined contracts and ghost handles are excluded.
- **Send-once per creator on message steps** (PR #16061):
  - `sideshiftDm` and `channel` output steps expose an optional **Send only once per creator**
    checkbox under **Additional options** (`oncePerCreator` in `packages/workflow-flow/src/registry.ts`
    and `stored-flow.ts`).
  - Turning `oncePerCreator` on routes the workflow through the workflow engine (`needsEngine` in
    `packages/workflow-flow/src/runtime/support.ts`, rejected by Simple mode in `simple-mapping.ts`).
  - At runtime (`lib/workflows/engine/deliver.ts`, `engine.ts`, `store.ts`), it claims a durable key
    `once:<companyId>/<workflowId>:<nodeId>:<creatorId>` in `workflow_engine_fired`. Because
    `lib/workflows/engine/retention.ts` only purges `occurrence_key ~ '^(act|if|rc):'`, `once:` claims
    survive retention permanently.
  - Pre-stage validation skips never burn the claim; permanent stage failure releases the claim
    (`releaseClaim(key, runId)`); a repeat run logs benign `already_sent_to_creator` (`reason-codes.ts`,
    `run-view.ts` `DEDUPE`) and stops downstream steps even if `skipIfFailed` is enabled.
- **"Is not in collection" check** (PR #16061):
  - The `inCollection` check (`packages/workflow-flow/src/registry.ts`,
    `lib/workflows/engine/conditions/own-data.ts`) takes `mode: 'in' | 'notIn'` (default `'in'`),
    shown in the inspector as **Is in collection** / **Is not in collection**, and round-trips through
    workflow file export/import (`lib/workflows-builder/workflow-file.ts`) and outline (`∉`).
- **Deleting workflow and automated messages** (PR #16066):
  - Workflow DMs and applicant auto-replies are stored in `chat.messages` as authorless company rows:
    `author_principal_id IS NULL`, `message_kind = 'system'`, `business_producer IN ('automation',
    'applications')`, `acting_account_id = <company chat account>`.
  - Company **Owners** and **Admins** (not Employees, not talent delegates, not creators, and not
    seats capped below admin by `messagingScopeCeiling`) can delete their own company's automation and
    application system messages from the message row's `⋯` menu (**Delete message…**). SideShift
    Support auto-answers (`statusType: 'sideshift_support'`), call/booking/payout/moderation notices,
    action cards, and migration notices are excluded on both server (`isOwnCompanySystemMessage` in
    `packages/data-repos/src/chat/chat-message.usecase.ts`) and web UI
    (`isDeletableActingCompanyAutomationMessage` in
    `components/chats/conversation/presentation-mode.ts`).
  - Deleting writes `delete_reason = 'company_author_deleted'` (reserved from caller input so it
    cannot be spoofed) and projects `deletionKind: 'author_deleted'` on both the command response and
    feed/sync/socket reads (`toDeletionKind` in `chat-message-feed.data.ts`).
  - **Two messaging pitfalls to remember**:
    1. On the wire, `toPublicMessageKind('system')` (`chat-message-content.data.ts`) maps DB
       `message_kind = 'system'` to wire `kind: 'user'`. Never gate client UI on
       `message.kind === 'system'` alone.
    2. Support DMs where only a workflow has spoken have no membership row for brand admins yet
       (`account_home_read` only). `getVisibleMessageConversationForAction`
       (`chat-authorization.data.ts`) uses `LEFT JOIN chat.conversation_memberships` +
       `accountHomeEvidence` so `writeWithCompanySeatAdmission` (`lib/api/messaging/message-mutations.usecase.ts`)
       admits the admin's seat after pre-checking `isDeletableOwnCompanySystemMessage`.
  - Production web `/chat-api/v1` rewrites to Cloud Run `messaging-api-prod` (`us-east4`), so server
    changes in `packages/data-repos/src/chat/` or `lib/api/messaging/` reach users only after
    `Messaging image deployment` deploys a new `messaging-api-prod` revision.

## Symptom → cause → how to prove it

| What they report | Cause | Proof |
| --- | --- | --- |
| Workflow sent "You're approved" / offer DM to unapproved applicants | Older `contractStatusChanged` (`offered`) fired on contracts with `awaiting_brand_approval = true` (fixed in PR #16034), or workflow uses an application trigger instead of `Creator accepted` | Query `contracts` (`awaiting_brand_approval`, `status`, `created_at`) and `workflow_engine_runs` for the workflow and contract |
| Workflow missed creators who accepted an invite link while held on connecting accounts | Trigger used `contractStatusChanged` (`active`) instead of `Creator accepted` (`creatorAccepted`, PR #16034) | Query `contracts` (`invite_accepted`, `activation_blocked_by`, `ad_performance_acceptances`) |
| Workflow sent duplicate DMs to the same creator | Message step did not have **Send only once per creator** enabled, or inverted `In collection` check routed down the wrong branch | Inspect workflow flow JSON (`oncePerCreator` on `sideshiftDm`/`channel`, `mode` on `inCollection`) and `workflow_engine_fired` for `once:` keys |
| Workflow skipped a creator on a second run with `oncePerCreator` enabled | Expected dedupe: a prior run already claimed `once:<companyId>/<workflowId>:<nodeId>:<creatorId>` | Query `workflow_engine_runs` (`reason = 'already_sent_to_creator'`) and `workflow_engine_fired` (`occurrence_key LIKE 'once:%'`) |
| No **Delete message…** button on a workflow message | Caller is an Employee (not Owner/Admin), acting as a talent delegate, or viewing a non-deletable system card (`sideshift_support`, `payout`, `call`, `booking`, `moderation`, `action`) | Check caller's role in `chat.account_roles` and the message row's `author_principal_id`, `message_kind`, `business_producer`, `acting_account_id`, and `content` in `chat.messages` |

## Checks (read replica: `execute_sql`)

1. Recent runs and skip reasons for a workflow:
   ```sql
   SELECT at, run_id, node_id, outcome, reason, evidence
   FROM workflow_engine_runs
   WHERE company_id = '<company id>' AND workflow_id = '<workflow id>'
   ORDER BY at DESC
   LIMIT 25;
   ```
2. Durable once-per-creator claims for a workflow (never purged by retention):
   ```sql
   SELECT occurrence_key, fired_at, outputs
   FROM workflow_engine_fired
   WHERE company_id = '<company id>'
     AND workflow_id = '<workflow id>'
     AND occurrence_key LIKE 'once:%'
   ORDER BY fired_at DESC
   LIMIT 25;
   ```
3. Check whether a contract qualified for `creatorAccepted` vs was awaiting approval:
   ```sql
   SELECT id, status, awaiting_brand_approval, invite_accepted, activation_blocked_by,
          created_at, activated_at, accepted_at, seat_reserved_at,
          ad_performance_acceptances->0->>'acceptedAt' AS signed_at
   FROM contracts
   WHERE company_id = '<company id>' AND id = '<contract id>';
   ```
4. Inspect a workflow/automated message and who can delete it:
   ```sql
   SELECT m.id, m.conversation_id, m.author_principal_id, m.acting_account_id,
          m.message_kind, m.business_producer, m.deleted_at, m.delete_reason,
          c.kind AS conversation_kind, c.home_account_id, c.history_policy
   FROM chat.messages m
   JOIN chat.conversations c ON c.id = m.conversation_id
   WHERE m.id = '<message id>';
   ```
5. Check the caller's company role in chat (`owner` or `admin` required to delete company automation messages):
   ```sql
   SELECT p.source_principal_id, ar.role, ar.state, a.source_account_id
   FROM chat.account_roles ar
   JOIN chat.principals p ON p.id = ar.principal_id
   JOIN chat.accounts a ON a.id = ar.account_id
   WHERE a.source_account_id = '<company id>' AND ar.state = 'active';
   ```
6. Verify live `messaging-api-prod` revision after merging a chat PR:
   ```sh
   gcloud run services describe messaging-api-prod --region us-east4 --project sideshift-d84ee \
     --format="json(status.latestReadyRevisionName,spec.template.spec.containers[0].image)"
   ```

## What to reply

- **Asking for send-once or negative collection checks:** point them to **Send only once per creator**
  under **Additional options** on the `SideShift DM` / `Campaign channel` step, and **Is not in
  collection** on the `In collection` condition.
- **Asking to delete workflow messages sent by mistake:** brand Owners and Admins can delete them
  directly from the message's `⋯` menu (**Delete message…**) in Messages. Employees cannot delete
  company workflow messages.
- **Workflow firing on unapproved applicants or missing invite-link signers:** tell them to use the
  **Creator accepted** trigger (fires once per contract on brand approval or invite-link acceptance,
  skipping unapproved applications).
