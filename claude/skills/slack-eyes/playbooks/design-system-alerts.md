# Design-system drift alerts

Use when: the Launches bot posts `*Design system: <PR title> (#N)*` in `#feature-launches` flagging a merged PR for new fixed widths, hardcoded colours, undefined tokens, Buttons without a design-system variant, or a new `eslint-disable` exception.

Facts below were checked on `origin/main` on 2026-12-13. Code moves: if a file or line here no longer matches, fix this file (step 7 of the skill).

## How the alert and ratchet work

- **The watch runner** (`scripts/watches.mjs` `maybeDesignSystem`, formatting in `scripts/lib/design-system-alerts.mjs`) lints every non-bot PR merged into `main` against its first parent (`<mergeOid>^1..<mergeOid>`) using `scripts/lib/design-system-drift.mjs`.
- **Scope (`eslint.config.mjs`):** `app/(business)/**/*.{jsx,tsx}` and `components/**/*.{jsx,tsx}`, ignoring `CREATOR_SURFACES` and `**/__tests__/**`. Four rules are `warn` so `eslint . --quiet` never fails on pre-existing hits: `design-system/no-hardcoded-hex`, `design-system/no-fixed-width`, `design-system/no-undefined-token`, and `design-system/button-ds-variant`.
- **What blocks PR CI vs. what reaches `main`:** `scripts/ci/design-system-ratchet.mjs` ("Design system: no new drift") fails a PR when the net count over changed files rises for a blocking rule. Four cases still reach `main` and trigger a Slack alert:
  1. `design-system/no-fixed-width`, which is in `REPORT_ONLY_RULES` (`scripts/lib/design-system-drift.mjs`) so its rise reports in Slack rather than failing PR CI.
  2. A reasoned exception (`// eslint-disable-next-line design-system/<rule> -- <reason>`): it passes the PR ratchet and posts its reason in Slack. An unreasoned `eslint-disable` or inline `/* eslint design-system/...: off */` still counts as a hit.
  3. A revert PR (runs with `--report-only` in `.github/workflows/pr.yml`).
  4. A PR whose checks ran before the gate judged it.
- **Net delta vs. listed files:** `formatDriftAlert` prints `added = rule.head - rule.base` (the net rise across all changed files in the PR) alongside up to 3 files that hold new hits. A message saying "1 new fixed width in A, B" can have several new hits (for example 3 added minus 2 removed = net +1), plus pre-existing twin hits in those same files. Always run the ratchet and plain `eslint` on the named files to see every hit.
- **Keep `CREATOR_SURFACES` honest:** `components/talent/**` is intentionally outside `CREATOR_SURFACES` because `app/(public)/talent-team-invite/[token]/page.tsx` wraps it in `employer-ds design-system-scope`. Neutral creator-side constants belong in `components/layout/creator-kit.tsx` (for example `FIELD_LABEL = 'text-sm font-medium text-[#344054]'`), not by widening `CREATOR_SURFACES` or adding an `eslint-disable` comment.

## Alert line → what it means → how to fix it

| Alert line | Rule (`eslint-rules/`) | What triggers it and the real fix |
| --- | --- | --- |
| `N new fixed width(s) in ...` | `no-fixed-width.mjs` | Unprefixed `w-*` or `min-w-*` of `>= 240px` (`w-[240px]`, `min-w-[320px]`, `w-96`) without a capping `max-w-*` in the same class string. **Rails hidden below a breakpoint (`hidden w-[240px] ... lg:block`):** move the width behind the same breakpoint (`hidden ... lg:block lg:w-[240px]`). Check whether the real component toggles `block` via JS (e.g. `ContractWorkspace.tsx` `pane` mode) before touching non-alerted files. **Content/skeleton pills (`w-[248px]`):** add `max-w-full` (`w-[248px] max-w-full`, and `min-w-0 max-w-full` on a `flex-wrap` wrapper inside `lg:flex-row`). Avoid `w-full max-w-[248px]` on a child of an auto-sized `flex-row` item with no text content — `width: 100%` can collapse to `0px`, whereas `w-[248px] max-w-full` keeps `248px` on desktop and shrinks below `248px` on narrow screens. |
| `N new hardcoded colour(s) in ...` | `no-hardcoded-hex.mjs` | Hardcoded hex inside Tailwind arbitrary classes in DS scope. Replace with the matching `--ds-*` token, or if it is shared creator-only markup outside `CREATOR_SURFACES`, extract to `components/layout/creator-kit.tsx` instead of suppressing. |
| `N new undefined token(s) in ...` | `no-undefined-token.mjs` | `var(--ds-*)` not defined in `app/globals.css`. Fix the token name or use an existing `--ds-*` token. |
| `N new Button without a design-system variant in ...` | `button-ds-variant.mjs` | `<Button>` in business scope with no variant or a stock shadcn variant. Pass an explicit `ds-*` variant and size (`DESIGN_SYSTEM.md` section 2). |
| `Exception to <rule> in <file>: <reason>` | any `design-system/*` | A reasoned `eslint-disable` was added. Confirm whether the exception is genuinely unavoidable; if a token, guard, or shared creator helper removes it, ship the cleanup PR so the exception goes away. |

## Checks

Run these from a fresh worktree branched off `origin/main` (the main checkout may be dirty or behind `origin/main`):

1. Get the merged PR's merge commit SHA:
   ```sh
   gh pr view <pr> --json mergeCommit,mergedAt,title,url
   ```
2. Reproduce the exact hits that triggered the alert:
   ```sh
   node scripts/ci/design-system-ratchet.mjs --base <mergeOid>^1 --head <mergeOid> --report-only
   ```
   Also run plain ESLint on each alerted file so you see any pre-existing twin warnings in the same file:
   ```sh
   npx eslint <flagged files>
   ```
3. Check for sibling copies before committing. Escape Tailwind brackets so `copy-sweep` does not treat `[248px]` as a regex character class:
   ```sh
   ~/.claude/bin/copy-sweep 'w-\[248px\]'
   ```
4. After editing, verify 0 warnings and a negative/zero drift count:
   ```sh
   npx eslint --max-warnings=0 <edited files>
   node scripts/ci/design-system-ratchet.mjs --base origin/main
   node scripts/agent-preflight.mjs
   node --test __tests__/scripts/design-system-ratchet.test.mjs __tests__/scripts/design-system-alerts.test.mjs
   ```
   Check whether `agy-code-review --fix` introduced an unwanted `eslint-disable` comment before pushing/merging.
5. Verify layout on the Vercel preview (`npm run vercel:preview`) across desktop (`1440px`, `1024px`) and narrow/phone (`390px`, `< 248px`) widths — especially that `w-[Npx] max-w-full` inside `lg:flex-row` stays `Npx` on desktop and shrinks without horizontal overflow on narrow containers.
6. After squash-merging via `.claude/skills/pr-approve/scripts/gh-approve <pr> --merge`, wait for production readiness with `node scripts/prod-live.mjs <pr> --wait` and verify on `app.sideshift.app` before claiming fixed.

## What to reply

- The parent alert is from the **Launches** bot (`bot_id` set): tag **nobody**, and **never add a reaction** (`slack-eyes` step 5c forbids reacting on bot messages).
- Match Liam's internal voice: lowercase start, no trailing period, one short line naming the fix PR and that it is live (for example `fixed in #16028 and live now, both skeletons are down to 0 fixed-width warnings`).
