# Campaign pay settings and the brief (wizard)

Use when: a brand says a campaign cannot be saved or launched because "The brief does not match the pay
settings" (red text under the brief editor, often only in the screenshot), says it only reformatted the
brief, or asks why the wizard or job listing blocks a pay shape ($0 CPM, base plus CPM, bonuses).

Facts below were checked on `origin/main` and the read replica on 2026-12-03. Code moves: if a file or
line here no longer matches, fix this file (step 7 of the skill).

## How the check works

- A model compares the brief to `campaigns.payment_structure` and quotes each brief line it says the
  settings contradict (`lib/api/briefs/brief-pay-check.usecase.ts`). A quote the brief does not contain
  is dropped. The refusal is 422 `brief_pay_conflict` (`lib/api/campaigns/campaign-brief-pay-gate.ts`,
  message built by `conflictMessage` in `lib/campaigns/brief-pay-conflicts.ts`).
- The check runs on create, update and duplicate. If the model fails or times out, the save goes through.
- The check reads the whole brief on every save, so a brief the brand only reformatted is checked again
  and can be flagged for old wording. "I did not change the pay text" does not mean it passes.
- A brand can keep a flagged line (Reject on its suggestion). Kept lines go in `briefPayKept` and are
  skipped on the next save (`isKeptLine`).
- The message text itself names each flagged quote and what the settings say. Quote those lines in the
  reply; do not guess about lines it did not name.

## Checks

1. Find the campaign by name inside the channel's company only (a brand has many same-named accounts):

```sql
select id, name, status, payment_structure->'perPostRate' ppr, payment_structure->'tiers' tiers,
       payment_structure->'mixedBaseType' mbt, payment_structure->'maxPayout' cap, payment_structure->'bonuses' bonuses
from campaigns where company_id='<channel company id>' and name ilike '%<part of name>%';
```

The screenshot title can drop a "(Copy)" suffix: if exactly one campaign matches, it is that one; if
several match, say so and ask.

2. Compare the settings with each quote in the red text: per-post base, CPM tiers, cap, bonuses (empty
   list = none), no view milestones.

## Reply

Say what the settings are in one line, name the flagged lines the message quotes, and tell them to
reword those lines to match, or change the pay settings if they meant something else. Do not claim
anything about lines the message did not flag.

## Related lead (not re-checked this session)

An earlier run found the server accepts $0 CPM brackets (`lib/payment-structure-validation.ts`) while
the wizard and job-listing validators blocked them; relaxing only the validators left "$0/1k views"
on about ten displays. Grep every `cpmRate`/`tiers` display before relaxing a pay rule.
