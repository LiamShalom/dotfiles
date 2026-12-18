# Talent manager accounts and managed creators

Use when: a teammate asks to "create a talent manager account" for an email, asks how a manager gets a
creator on a campaign (contract, invite link), or a brand reports that a managed creator's contract shows
a Join request but no accounts to approve.

Facts checked on `origin/main` and the read replica on 2026-11-19. If a file here no longer matches, fix
this file (step 7 of the skill).

## The rule for this topic: say only what a manager session was proven to do

Two runs posted a claim about what a manager can do after switching into a creator without testing it;
the finish check bounced it. Prove a manager action from code or a real session before you promise it.

## How it works

- **A manager is a user with `talentManagerOnly: true`** (read in `lib/api/talent/users.data.ts:108`,
  used as the manager test in `requests.usecase.ts:107` and `switch.usecase.ts:95`). A manager account
  cannot itself be a creator on a contract (`representations.usecase.ts:275` refuses it as the creator).
- **An email that already has a creator login cannot self-serve this.** Staff convert the user in place
  (sign-up as a manager only sets the flags on a first onboarding, `onboarding.usecase.ts` `becomesManager`).
  Proven recipe (2026-11-23, request: talent manager account): first check `contracts` where
  `contractor_id = <uid>` are all cancelled/ended and the doc is `type: 'Student'`. Then from a fresh
  worktree (`sideshift-setup`), a throwaway script calls
  `authAccountData.updateUser(uid, { talentManagerOnly: true, excludeFromRecruit: true, creatorKind: 'manager' })`
  (`lib/api/auth/account/data.ts`; plus `hasUGCExperience: USERS_REMOVE_FIELD` if set), run with
  `PG_ALLOW_PRODUCTION=1 NODE_OPTIONS=--conditions=react-server npx tsx`. The PG mirror logs
  "unmapped field talentManagerOnly": harmless, talent code reads it from Firestore (`users.data.ts` FIELDS).
  No email is sent; the person signs in with their existing login.
  Once monorepo #11803 and dashboard #325 merge, staff do this themselves in the internal dashboard tab
  "Talent Managers" (Admin Growth): it lists every manager with its creators and has "Make talent manager".
  Every manager login carries `creatorKind: 'manager'` (the 51 older ones were backfilled on 2026-11-23);
  the list reads `creators.creator_kind`, so a hand conversion must set it too.
  An active creator contract on the login does not block it when the teammate asked for this email
  (gill job 2026-11-23): the creator layout still draws for a manager login
  (`__tests__/app/creator-layout-manager-only-login.test.tsx`) and nothing reads the flag on existing
  contracts. Put the script under the worktree's `scripts/` (a file in job tmp cannot resolve `dotenv`). A brand login (Employer/Member) needs
  the longer reset in memory `talent-at-sideshift-is-a-manager`.
- **The manager email is a creator login with live contracts of the SAME person's other login** (undercurrent,
  12-10): move them with `scripts/repair-move-contracts-to-creator.ts --from <uid> --to <uid> --contracts <ids>
  [--cancel-duplicate <pending id on TO>]` (dry run default, `--write` applies; resumable). Not on main: PR #15604 was
  closed because its handle-request write needs a new campaignsDomainRepo command; check out branch
  `fix/move-contracts-between-creator-logins` to run it. It moves contract, posts,
  handle requests, roster and campaign chat through the app write paths; verify with `contracts.contractor_id`,
  `contract_posts.contractor_id`, `handle_requests.person_id`. A first `--write` can die on "pg app replica connection
  init timed out" with nothing written: dry-run again, then retry. Then dashboard `admin-tools/talent-managers`
  make-manager by email works, and rename the login (`authAccountData.updateUser(uid,{name})`): creators see that
  name on her requests. Money already on the old login's Whop stays unless you prove whose it is (`whop_list_payouts`
  metadata names the source).
- **Putting existing creators under a manager:** staff `link-creator` needs a talent agency (unmerged as of 12-10),
  so the manager sends it: account switcher > "Add creators" (`company-switcher-modal.tsx`), name + email. An email
  with an account gets a request the creator accepts; an email with none gets a created profile and a claim link
  (`invite-influencer.usecase.ts`). After accept, a manager with no agency receives the creator's deal pay
  (`lib/api/talent/payout-recipient.ts`): say so.
- **The contract belongs to one of the manager's creators**, never the manager. The manager opens the
  campaign invite link signed in, picks or adds the creator it is for, and signs.
- **"Set her up and move these creators under her": check first, it is often done.** A manager makes
  her own creator profiles (`talent_representations` origin `managed_profile`, `created_by_user_id` = the
  manager). Query `talent_representations where manager_user_id = <uid>` before any write (stride social,
  12-09: both creators were already hers). An older creator LOGIN of the same person is not a profile
  she made: staff `linkCreator` needs a talent agency; without one, only the manager's request
  (origin `manager_request`) that the creator accepts links it.
- **A managed creator can have no email.** `find_account` by that creator's name returned nothing; find
  the creator id from the campaign's contracts (`contracts.contractor_id`), then `find_account` by id.
- **Sign first, accounts after** applies here too: see `campaign-joining.md`. A manager signs through
  the invite link, so since #10964 (live 2026-11-19 ~15:00Z) the join is decided on Applicants → job
  picker "Via invite link", not Requests (`isPendingInviteLinkApplication`,
  `lib/api/applications/handle-requests-applicants.ts`). The contract stays `pending` with no accounts
  and a brand cannot write handles on it. Since #10964, handles a creator adds after the brand
  accepted are approved at once; a handle another creator holds, or any after a rejected one, still
  goes to the brand.
- **A manager can add the creator's accounts.** Switched into the creator, the session is the creator's
  login with talent claims (`request-credential.ts:101-130`). `talentRouteClass`
  (`lib/api/talent/talent-route-policy.ts:519-523`) refuses only routes classed `never` or `payouts`;
  everything else is `open`, including handle submit and `internal/creator/social-oauth/connect/*`
  (lines 248, 262-274). Not tested in a live manager session.

- **Staff in Switch Users inside a manager:** manager writes (invite/add, import, claim link, pay, requests)
  refuse the session on purpose (`requireOwnSession`, code `talent_switched_session`, 403). Reads must not
  use that guard: My Creators (`GET /api/internal/talent/creators`) showed "Something went wrong" for staff
  until #15815 (live 12-11) moved it to `requireManagerAccount`; the write buttons hide there via
  `useIsNotSwitchUsers`. Proof of a staff session at a time: `account_switch_events` by `operator_email`,
  `session_kind = 'switch_users'`, then `logs_search_webapp` on the route for 403s in that window.
- **Find a manager's creators on a campaign:** since #11926 (11-24) the Creators tab search matches the
  "represented by" label under the creator's name (manager name, or agency name for an agency-run
  creator). A manager's email is never sent to brands (`representedByOf` fallback `brand`), so email
  search is not offered.
- **MCP lookups (dashboard #430, live 12-10):** `find_account` returns `talentManager` and `managedBy`;
  `talent_managers` lists managers, or one manager's creators with each contract's `signedByManager`,
  `waitingOn` and linked accounts. Dashboard `postgres_query` (connector login) can read
  `talent_representations`; the dashboard's own `runReplicaRead` login (`analytics_reader`) cannot.
- **"Can't send the second invite" for a manager's next creator:** first list the campaign's pending
  contracts with `contractor_name`; spacexsi 11-24: the second creator's contract already existed (made
  ~90 min after the first), held on accounts too.

## Symptom → cause → proof

| What they report | Cause | Proof |
| --- | --- | --- |
| Brand signed-contract creator shows Join row, "no accounts" | Join request only; accounts come after Accept | Check 1: `pending`, 0 profiles, requests `JOIN:pending` |
| Brand cannot find the managed creator | No email on the user | `find_account` by the contractor id |

### Checks (read replica)

1. The managed creator's contract (find the campaign's newest contracts, then the one for the creator):
   ```sql
   select c.id, c.status, c.activation_blocked_by,
          (select count(*) from contract_social_profiles p where p.contract_id = c.id) as profiles,
          (select string_agg(coalesce(h.platform,'JOIN')||':'||h.status, ',')
             from handle_requests h where h.contract_id = c.id) as requests
   from contracts c where c.id = '<contract id>';
   ```

## What to reply

- **Join row, no accounts / "he is not in Requests":** accept him on Applicants → "Via invite link";
  accounts come from the creator's side and go through on their own after the accept. The creator
  row's "Review request" opened Requests until #11121.
  Do not say what the manager does inside the creator session until it is tested.
- **Manager account request:** convert the user in place, then tell the teammate the person signs in as
  usual and the contract goes through the campaign invite link.

- **Terms landed on the wrong managed creator** (dr melaxin: swapped creator contracts, 12-08). Brand invite
  links are reusable (`programInvites/<token>`, `unlimitedUses: true`), so a manager can redeem one creator's
  link for another profile. Trace it: each contract's `programInviteCreatedAt` equals the `createdAt` of the
  link it came from (query `programInvites` where `programId ==`; terms are in `paymentStructure.perPostRate`
  and `contractAnswers`, usage days in the `fmt…` answer that reads 60/90). Fix without a data write: the
  manager opens the right link (`/campaign-invite/link/<token>`) and picks the right creator. A link created
  later than the draft replaces an unsigned pending draft (`canReplaceInviteDraft`,
  `lib/contracts/invite-contract-revision.ts`); the cancelled draft shows "Replaced by a newer campaign invite".

- **"Put this email on the account" / two accounts for one creator, one with no email** (dm: jamie stone,
  12-16). The no-email account is usually a manager-made profile: `find_account` shows `managedBy` with
  `origin: managed_profile`, and `talent_representations` has `contact_email` null, `claimed_at` null. The
  creator then signed up again with their own email. The account-merge/link engine cannot take it (it needs
  both logins to sign in). Fix: if the self-made login is empty (0 contracts, ledger, job_applications,
  memberships), retire it with the same writes as self-delete (`authAccountData.deleteUser` +
  `defaultAuthAccountPorts.deleteAuthUser`, one-off via ADC), check `emailUsedElsewhere` is false, then
  dashboard `admin-tools/talent-agencies:POST` `send-claim-link { representationId, contactEmail }`. The
  creator opens the link, enters the code, and that email becomes the profile's verified login. If the
  self-made login holds data, do not delete it: that is a merge, bring it to Liam.

- **"Add a contact email first" on Home's "Send account claim link"** (talent manager: claim link needs email,
  12-18). Manager-made profiles with `talent_representations.contact_email` null (89 active on 12-18) hit it:
  the Add accounts dialog (`components/talent/creator-roster/add-accounts-dialog.tsx`) used the accounts nudge,
  which refuses without an email (`creator-accounts.usecase.ts` `sendAccountsClaimLink`). PR #18671: the
  accounts reads return `hasContactEmail`, and the dialog asks for the email and sends through
  `POST /api/internal/talent/creators/[creatorId]/claim-link { email }`, which saves it. Works for an agency
  owner (checked on the preview with test manager `liam+tm-tb0ed36-m1`, profile `trp_0mDEkcXGXaPkW2F72CXj`).
