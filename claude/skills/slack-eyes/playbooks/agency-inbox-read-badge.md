# Agency / team inbox: what a teammate sees, read badges

Use when: a brand or agency says a teammate (VA, Employee seat) "does not see all the messages" or chats
the owner sees, a client account's chat badge stays lit after reading, or chats look different between
seats of one company or between the agency view and a client account.

Facts below were checked on `origin/main` and the read replica on 2026-12-02. Code moves: if a file or
line here no longer matches, fix this file (step 7 of the skill).

## How visibility works

- Messaging lives in Postgres schema `chat` (read replica MCP `cloud-sql-postgres-read-replica`).
  `chat.accounts.source_account_id` = the company id; `chat.principals.source_principal_id` = the user
  uid. Seats are `chat.account_roles` (role `owner|admin|member`; an Employee seat projects `member`).
  Agency children link by `chat.accounts.parent_account_id`.
- The inbox (`packages/data-repos/src/chat/chat-inbox.data.ts`, `candidates` CTE) shows a room when:
  1. the viewer has a membership (`chat.conversation_memberships`, same principal + acting account)
     that is `active` AND has an active `chat.membership_grants` row; OR
  2. the viewer has NO membership row there at all and the room passes `accountHomeReadable`
     (`chat-read-access.data.ts`): homed to the acting account, `visibility='account'`, kind
     `direct|support`, not deleted, not a `shadow` authority, inside the seat's campaign limit.
  A membership row in any state turns off arm 2, so a membership without an active grant HIDES the room.
- Raw membership counts mislead: a VA can hold far fewer memberships than the owner (eromify: 1,533 vs
  4,307 on one client) and still see every room through arm 2. Apply the full rule before you call a gap.
- A seat with `campaignIds` on `users/<companyId>/members/<uid>` is campaign-limited
  (`campaignLimitAdmits`): it sees only rooms of those campaigns. Check this first.
- Agency view (`chat-agency-view.data.ts` `readAgencyChildSeats`) = root + each child account where the
  principal has an active role. A client with no `chat.accounts` row is not in anyone's view.
- Team read sync is per account (`chat.account_settings.team_read_sync`); off (null) means each seat
  has its own unread state.

## Checks (in order)

1. Seats: Firestore `users/<companyId>/members` for root and every sub-account (role, status,
   `campaignIds`, `permissions.messages`).
2. Visible-room count per seat, last 30 days, by the inbox rule:

```sql
with p as (select id, source_principal_id s from chat.principals where source_principal_id in ('<ownerUid>','<seatUid>')),
a as (select id, display_name from chat.accounts where source_account_id in ('<companyId>', '...')),
v as (select a.display_name, p.s, m.id mid, m.state mstate,
  exists(select 1 from chat.membership_grants g where g.membership_id=m.id and g.state='active' and g.starts_at<=now() and (g.ends_at is null or g.ends_at>now())) granted,
  (c.visibility='account' and c.kind in ('direct','support') and c.status<>'deleted' and not exists(select 1 from chat_private.conversation_authority sha where sha.conversation_id=c.id and sha.mode='shadow')) homearm
 from chat.conversations c join a on a.id=c.home_account_id cross join p
 left join chat.conversation_memberships m on m.conversation_id=c.id and m.principal_id=p.id and m.acting_account_id=a.id
 where c.deleted_at is null and c.status='active' and c.last_message_at > now()-interval '30 days')
select display_name, s, count(*) total,
 count(*) filter (where (mid is not null and mstate='active' and granted) or (mid is null and homearm)) visible,
 count(*) filter (where mid is not null and not (mstate='active' and granted)) hidden_by_membership
from v group by 1,2 order by 1,2;
```

   (Ignores campaign limits: add them by hand for a limited seat.)
3. Inside a room: `conversation_memberships.history_visible_from_seq > 1`, and
   `member_conversation_state.cleared_through_seq > 0` / `archived_at` for the seat.
4. Saved filters: `chat.inbox_filter_preferences` by `principal_id`.

## Symptom → cause → proof

- **Seat misses rooms, `hidden_by_membership` > 0** → memberships with no active grant. Proof: query 2.
- **Seat misses rooms, counts equal** → not an access problem on the server. Ask for one creator whose
  chat is missing and which account the seat was in, then open that room's rows
  (eromify: va misses messages, 2026-12-02: equal on every account; no history cut, filter or archive).
- **Client chat badge stays lit after reading** → fixed in #11915 (read echo); proven with a CDP probe,
  blocking the socket and incremental `/v1/sync`.

## What to reply

Counts equal: say the seat has the same chat access as the owner and ask for one example (creator +
account). Do not guess a client-side cause in the thread.
