# Company chat email and Slack notifications

Use when: a brand owner, agency teammate, or SideShift teammate says they are still getting chat email
notifications ("New message from …", "N new messages from …") after turning email off, suddenly started
getting a flood of chat emails for client sub-accounts or another company's inbox, or reports missing or
misrouted chat Slack webhook alerts. Check the screenshot first: the sender and timestamp pin the exact
`notification_deliveries` rows.

Facts below were checked on `origin/main` (through PR #16123, `a2e8b10bf40`) and the read replica on
2026-12-14. Code moves: if a file or line here no longer matches, fix this file (step 7 of the skill).

## How the flow works

- **Runs in `messaging-consumer`, not Vercel.** Chat email and Slack webhook delivery live in
  `services/messaging-consumer/src/{delivery-worker,email-transport,slack-transport,notification-preferences,recipient-profile,firebase-firestore}.ts`.
  A merged PR does not reach production until `.github/workflows/messaging-images.yml` promotes the
  tested `messaging-consumer` digest from `messaging-preview.yml`. Never reply "fixed" until that
  workflow succeeds and `chat_private.notification_deliveries` shows the new behavior.
- **Where preferences live.** Firestore `users/{uid}.notificationSettings` holds `candidateMessages`
  (`all`, `email`, `sms`, `slack`, `email+slack`, `sms+slack`, `email+sms`, `off`, or legacy boolean /
  `none`) and `messages` (`off` / `none` / `false` silences every external channel). Missing or empty
  `notificationSettings` defaults to `all` (email ON). The web Settings → Notifications page edits them
  through `lib/api/misc/utility/notification-preferences.usecase.ts` (`scope`: `user`, `company`, or
  `agency-subaccounts`).
- **The ceiling law (`companyCeilingIdsFor` in `services/messaging-consumer/src/notification-preferences.ts`).**
  `effectiveNotificationSettings(own, company)` intersects channel booleans (a channel needs every
  applicable row to allow it, and `messages: off` on any row wins). For a delivery with
  `actingAccountSourceId` (stored on `chat_private.notification_plans.policy_snapshot`):
  - If `actingAccountSourceId === profile.uid`, returns `[]` (personal chat or owner acting on their own
    company reads no extra company doc).
  - Otherwise includes `actingAccountSourceId` — enforces the acting company's ceiling on every seat,
    including `Employer`-typed Admins and `Student`-typed teammates (PR #16062).
  - Also includes `profile.companyId` when `profile.type === 'Member'` and distinct — keeps an agency or
    home company's email-off ceiling in force when a `Member` receives messages in a client sub-account
    whose own `notificationSettings` is unset or permissive (PR #16123).
  - Never use `profile.agencyId` as a ceiling for `Employer` accounts: external client brands managed by
    an agency also carry `agencyId` pointing at that agency. `Employer` accounts with a stale
    `profile.companyId` also intentionally skip `profile.companyId`.
  - Never gate the `Member` home-company ceiling on `actingCompany.parentCompanyId === profile.companyId`:
    managed client accounts frequently have no `parentCompanyId` (or a different one) even when agency
    members act in them via `syncAllAgencyCompanies`.
- **Slack webhooks (`decideSlackRecipient` in `services/messaging-consumer/src/slack-transport.ts`).**
  Preference ceilings intersect every ID from `companyCeilingIdsFor` (fetched in parallel via
  `Promise.all`), while webhook lookup checks only `[profile.notificationSettings?.slackNotificationWebhook, companies[0]?.slackNotificationWebhook]`
  (the recipient's own webhook or the primary/acting company's). A home company caps preferences without
  receiving another company's messages on its own Slack webhook. Many companies set
  `candidateMessages: 'slack'` with no webhook as a way to turn off email and SMS, so high
  `suppressed_no_webhook` volume on the `slack` channel is normal.
- **Creators vs company seats.** A `Student` with `actingAccountSourceId === null` is emailed like a
  customer unless their address is missing, invalid, or `@privaterelay.appleid.com`. A `Student` acting
  on a company seat (`actingAccountSourceId !== null`) obeys the acting company ceiling, never falls back
  to `resolveManagers`, and gets `/messages?channelId=...` links instead of `/chat`.
- **Batching and memoization.** Brand-side chat emails coalesce into at most one summary per 15 minutes
  (`state = 'retryable'`, `error_code = 'email_summary_held'` while waiting; `suppressed_read` if the
  chat is read before the window ends). `createEmailTransportPort` memoizes `readCompanySettings` per
  batch across all deliveries.

## Symptom → cause → proof

| What they see | Likely cause | Proof |
| --- | --- | --- |
| Teammate gets emails after owner turned company email off, while owner is suppressed | `actingAccountSourceId` missing on plan, or stale `messaging-consumer` image, or `Employer`-typed user acting without acting ceiling | Check 2 + Check 3 (`policy_snapshot->>'actingAccountSourceId'`) + Check 4 (owner doc has `candidateMessages` without email). |
| Agency / multi-company `Member` suddenly flooded with emails from client sub-accounts | Client sub-account has unset (`null`) or permissive `notificationSettings` while `Member`'s home company (`profile.companyId`) has email off (regression in #16062, fixed in #16123) | Check 2 shows sudden jump from 0 delivered / high `suppressed_preference` to `delivered`; Check 3 shows `actingAccountSourceId != profile.companyId`; Check 4 shows `profile.companyId` has email off and acting company is unset/`all`. |
| `Employer`-typed staff or client seat gets emails from a client sub-account | Their own `users/{uid}.notificationSettings` allows email AND the acting client sub-account's `notificationSettings` is unset or allows email | Check 1 + Check 4 show `type = 'Employer'` and email enabled on both recipient doc and acting company doc. |
| Teammate stopped getting emails right after the complaint | They manually toggled their own `users/{uid}.notificationSettings` in Settings | Check 1 shows personal `notificationSettings` without email, and Check 2 shows `suppressed_preference` starting after their edit. |

## Checks (read replica + Firestore)

Check `gh pr list --state open` before opening a fix PR: an internal forward and the original channel can
spawn sibling runs for the same bug (PR #16062 vs #16067).

1. **Recipient profile (Firestore `users`):** query `users` where `email == '<reporter email>'` (or
   `get_document` by uid). Note `_id`, `type`, `companyId`, `agencyId`, `syncAllAgencyCompanies`, and
   `notificationSettings`.
2. **14-day delivery breakdown (read replica):**
   ```sql
   SELECT nd.state, nd.error_code, COUNT(*) AS cnt,
          MIN(nd.created_at) AS first_at, MAX(nd.created_at) AS last_at
   FROM chat.principals p
   JOIN chat_private.notification_plans np ON np.recipient_principal_id = p.id
   JOIN chat_private.notification_deliveries nd ON nd.plan_id = np.id
   WHERE p.source_principal_id = '<uid>'
     AND nd.channel = 'email'
     AND nd.created_at >= NOW() - INTERVAL '14 days'
   GROUP BY nd.state, nd.error_code
   ORDER BY cnt DESC;
   ```
   A sudden start of `delivered` rows after a deploy timestamp alongside thousands of prior
   `suppressed_preference` rows points straight at a `messaging-consumer` regression.
3. **Which acting companies sent the delivered emails (read replica):**
   ```sql
   SELECT np.policy_snapshot->>'actingAccountSourceId' AS acting_account,
          COUNT(*) AS delivered_cnt,
          MIN(nd.created_at) AS first_at, MAX(nd.created_at) AS last_at
   FROM chat.principals p
   JOIN chat_private.notification_plans np ON np.recipient_principal_id = p.id
   JOIN chat_private.notification_deliveries nd ON nd.plan_id = np.id
   WHERE p.source_principal_id = '<uid>'
     AND nd.channel = 'email'
     AND nd.state = 'delivered'
     AND nd.created_at >= NOW() - INTERVAL '48 hours'
   GROUP BY 1
   ORDER BY delivered_cnt DESC;
   ```
4. **Compare ceiling docs (Firestore `get_documents`):** fetch `users/<uid>`, `users/<profile.companyId>`,
   and each `users/<acting_account>` from Check 3 with
   `select_fields: ["name", "type", "companyId", "agencyId", "parentCompanyId", "notificationSettings"]`.
5. **Measure blast radius across all live accounts (read replica):** replace `<cutoff>` with the suspect
   deploy UTC timestamp:
   ```sql
   WITH by_user AS (
     SELECT p.source_principal_id,
            COUNT(*) FILTER (WHERE nd.created_at >= '<cutoff>' AND nd.state = 'delivered') AS after_del,
            COUNT(*) FILTER (WHERE nd.created_at < '<cutoff>' AND nd.state = 'delivered') AS before_del,
            COUNT(*) FILTER (WHERE nd.created_at < '<cutoff>' AND nd.error_code = 'suppressed_preference') AS before_sup
     FROM chat_private.notification_deliveries nd
     JOIN chat_private.notification_plans np ON np.id = nd.plan_id
     JOIN chat.principals p ON p.id = np.recipient_principal_id
     WHERE nd.channel = 'email'
       AND nd.created_at >= '<cutoff>'::timestamptz - INTERVAL '24 hours'
     GROUP BY p.source_principal_id
   )
   SELECT COUNT(*) AS affected_users, SUM(after_del) AS total_leaked_emails
   FROM by_user
   WHERE after_del > 0 AND before_del = 0 AND before_sup >= 1;
   ```
6. **Verify a `messaging-consumer` deploy in production:** watch `gh run list --workflow="messaging-images.yml"`
   until the merge commit's run completes `Deploy guarded messaging image updates`, then query
   `chat_private.notification_deliveries` for affected `source_principal_id`s with
   `nd.updated_at >= '<deploy_ts>'` and confirm rows on the previously leaking `actingAccountSourceId`s
   now settle as `state = 'suppressed'`, `error_code = 'suppressed_preference'` (zero new `delivered` or
   `email_summary_held` rows).

## What to reply

- **After fixing and verifying the `messaging-consumer` deploy in production:** keep it to one line
  (`fixed and live now, those emails should stop`), and add `:white_check_mark:` to the original message.
  Never say "fixed" before `messaging-images.yml` promotes the image and Check 6 confirms suppression.
- **When settings really allow email (not a bug):** tell them which setting is still on (their own
  Settings → Notifications → Messages toggle, or the client sub-account's when they are an `Employer`
  seat) and where to switch it off.
