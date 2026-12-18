---
name: design
description: "Design and build the real UI for a SideShift feature (web or iOS) the way a product designer works: frame the job, find the shipped component and the sibling screen, study how strong products solved the same job, build 2-3 structurally different directions with real components, scan and critique them with an independent Opus critic, and only then let the operator pick. Use after brainstorm when a feature has new or changed UI, whenever execute or quick-fix meets a new screen, flow, modal, component or visible layout change, or when the operator asks to design, mock up, redesign or prototype UI."
---

# Design

The output is approved UI that is production code, not a mockup. `execute` wires these
components to real data. The operator steps in once, to pick a direction from reviewed
options. Then he sees the finished screen on real data.

**Why the steps are fixed.** In 10-01 → 12-16 he rejected 66% of first rounds outright. Most
misses came before any code was written:
- the wrong form;
- a lookalike of a component we already ship;
- one idea in three skins;
- a tile or pill that passes every written rule and still reads as AI-made.

So the reasoning comes first, it is written down, and hooks check it:
- `design-brief-gate` refuses a new UI file without a complete brief.
- `ask-check` refuses a "pick a direction" message without a passing critique.

The operator's rules win over this skill:
- the repo `AGENTS.md` and `components/AGENTS.md` (reuse, design system, one modal at a time,
  a CTA is never disabled for invalid input)
- `DESIGN_SYSTEM.md`
- `~/.claude/CLAUDE.md`
- agent memory

For a Figma handoff, also use `figma-to-code`.

## Size: which path

- **Large:** a new screen, flow, modal or component, or a visible layout change. This is the
  "large UI" test in `~/.claude/CLAUDE.md`. Run every stage.
- **Small:** copy, spacing, one state, a colour or icon fix, or a change that restores intended
  UI. Run stages 2, 6 and 7 only, with one critic round, and write a small brief
  (`size`, `platform`, `reuse` or `new_parts`).
- **Unsure:** treat it as large.

A port (an iOS screen to web, or web to iOS) is large. It is a new design for its target
platform, not a copy.

## Files

Everything goes in the feature folder: `docs/features/<date>-<slug>/design/` (in the mobile
repo for an iOS-only change).

| File | Content |
|---|---|
| `brief.json` | Stages 1–4; contract in the monorepo `docs/features/2026-12-16-design-harness/plan.md` |
| `references.md` | Stage 3 notes and links |
| `shots/` | Your own screenshots |
| `critique-<n>.json` | Stages 7–8 |

Check the brief with `node ~/.claude/bin/design-brief-check.mjs design/brief.json`.

Competitor captures go to `~/sideshift-design-refs/captures/<slug>/` and are never committed.
Never store screenshots from Mobbin, Refero, SaaSFrame, Dribbble, Behance or Land-book: their
terms forbid it. Keep the link and your notes instead.

**Read first:**
- `~/dotfiles/claude/references/design-language.md` (the operator's taste, about 2,500 words)
- `docs/frontend/unslop.md` (the craft passes)

Where they differ, `design-language.md` wins. The old diary
(`references/archive/ui-taste-diary.md`) is history: do not load it.

## Stages

### 1. Frame

Work on the feature branch in a worktree, following the operator's worktree rules.

Write the first fields of `brief.json` and their readable form at the top of `design.md`:

- **The surface.** Name the exact shipped surface the ask means, and where users meet it. If
  the words fit two surfaces, ask which one, naming both. (11-08: "redesign the screens for
  the new sign + oauth flow" meant the release popup, not the in-flow screens.)
- **The host.** A feature that is an object the product already has (a job, campaign,
  contract, chat or payout) lives on that object's own pages. Any other host needs the
  operator's own words. (11-22 bootcamp: "I want bootcamp to be an actual job".)
- **The user and job**, one sentence each. **The hierarchy**: what they must see first,
  second and third.
- **The kind** of screen: modal, settings, table-list, dashboard-chart, form-wizard-step,
  card-tile, picker-filter, navigation, onboarding, empty-loading, detail-page or other. The
  critic uses it to retrieve his past reactions to the same kind.
- **The sibling.** The closest shipped screen he approved. Take 1280 and 390 screenshots of it
  with `node ~/.claude/bin/agent-signin.mjs [--as creator] <url>` on an account that has data.
  On iOS, take simulator screenshots of the sibling screen.
- **Peers.** Check who else is redesigning this page: `ListAgents` (where you have it), and
  `git branch -r --sort=-committerdate | head -30`. Read their `design.md`. (11-07: "check the
  other chat".)
- **Real counts.** For anything that draws one mark or row per named thing, read the real
  counts from production (median, p90, max) and write them down. Fixtures use the max.
  (12-03 channel mix: "this design wont be scalable".)

### 2. Look inside: the component and the twin

Search before you design. The order matters: this is where most of his rejections came from.

```bash
node scripts/design-catalog.mjs --search "<job words> <component words>"   # monorepo
```

It returns shipped components with their purpose, the routes they appear on, and a crop of a
real instance. Open the crops. If the catalog is older than 7 days, rebuild it for the routes
you need first (`node scripts/design-catalog.mjs --routes <list>`). Also `rg` the visible copy
and the domain words.

Write what you find into `brief.json`:
- `reuse`: each component you will use, and for what.
- `new_parts`: each part you will build, with why no existing one fits. A failed first search
  is not evidence.

Three shapes end the search early:
- **A twin already exists.** The brand page that does this job (for a creator surface), the
  creator page (for a brand surface), or any shipped screen or component with the same job
  (for example the same field in a neighbouring filter panel). There is no directions round:
  set `twin: {file, route}` in `brief.json`, write one direction (the twin), and skip stage 3.
  The gates then need one passing direction. Build it in this side's kit, with a table of what
  you took and what you dropped. (12-03 API keys: "reference the brand side API & MCP page"; 11-24: "reuse the
  same one we use for the campaign invite screen".)
- **A new kind of something the product already lists.** It goes inside that list's own
  control. (11-28: "use the same commission rules modal".)
- **A creator shown anywhere on the brand side.** It wears Discover's card. (12-07.)

### 3. Look outside: references

Collect 5–8 references from at least 3 different products that solved the same job. Use only
these sources (decision 2 of the spec, free only):

- **SaaSFrame MCP.** Pro plan: full result lists, measured styles, 300 calls a day shared by
  all agents. Search with `type: "product"` for app screens and name the data job in its
  domain words ("funnel analytics conversion rate per stage"), not the shape: "steps" alone
  returns onboarding wizards. Open in full (`get_screen` with `detail: "full"`) only the one
  or two you build from, and read their measured fonts, colours and radii.
- **shadcn registries**, for block structure and code. Use the CLI, not an MCP, so no server
  runs in every session. Search with one word at a time, since phrases match nothing:
  `npx shadcn@latest search @shadcn -q "<word>"` and
  `npx shadcn@latest view @shadcn/<item>` (other public registries work the same way). Never
  paste the code; rebuild it on `components/ui`.
- **Design-system docs**, for the pattern name, its anatomy, its states and its do's and
  don'ts. Fetch them with WebFetch:
  - Carbon: `carbondesignsystem.com/patterns`, `…/components`
  - Primer: `primer.style/product/ui-patterns`
  - Atlassian: `atlassian.design/patterns`
  - Polaris: `polaris-react.shopify.com/patterns`
- **component.gallery**, for the vocabulary of a component across systems.
- **Figma Community:** specific CC BY 4.0 files only, credited. Never crawl search results.
- **Competitor captures.** Public pages, or apps we hold a test login for, through the shared
  agent Chrome (never a new browser). Save to `~/sideshift-design-refs/captures/<slug>/`.
  Borrow structure only.
- **Our own shipped screens**, from the catalog.

For each reference, write in `references.md` and `brief.json`:
- the product
- the source and link
- what it does for this job
- what to borrow (structure or interaction only)
- what not to borrow

Then write two lines:
- `convention`: what most of them share. A convention is a strong default, not a rule.
- `our_choice`: where they differ, and which way we go and why.

If a source is down or out of calls, use the others and list it in `missing_sources`. Never
invent a reference.

A reference is an idea, not a copy. Never copy its skin, copy text or illustrations.
(09-30: "now you just exactly mimiced it. I want ideas but it should be different".) When the
operator names a reference, keep its distinctive part. (11-14: Dub's per-step colours.)

### 4. Diverge

Write 2–3 directions into `brief.json` (`directions`). Each direction has:
- a one-line **structure** that no other direction shares;
- the references and components it uses.

Different structures look like "list with rows that expand in place", "split view: list and
detail", "poster grid", "single column with a summary card", "a table with grouped rows". The
same layout with different colours, icons or spacing is one direction, not three. (10-23,
11-02, 12-14.)

When a twin from stage 2 exists, skip this stage: there is one direction, the twin.

Run `design-brief-check`. It must pass before you write any new UI file: the hook blocks it
otherwise. If the hook blocks a legitimate change (a file move, a generated file), write one
line with the reason to `<repo>/.design-brief-skip`, then delete the file after the write.
Every skip is logged and reviewed.

### 5. Build

**Write the props type first.** It is the shape the backend must deliver, and the handover to
`execute`.

**Build each direction** as real components in their final location:
- Use props only, with no fetching inside presentational components.
- Put the directions behind one prop, with a switcher.
- Cover every state: loading, empty, error, populated, long content, busy, and each role's
  variant.
- Add motion to every state change, from `components/ui/motion.ts` (`DESIGN_SYSTEM.md` §12b).

**Web.** Add the preview route `app/dev-<slug>-preview/` (`page.tsx` + `preview.tsx`, copied
from an existing `dev-*-preview`). It 404s outside development and Vercel preview, and renders
inside the real page's scope (`.design-system-scope`). Fixtures stay in the route. When the new
UI goes into a shipped page, measure that page's host width first (the card or column it sits
in, on the preview at 1440 and 1280) and wrap the preview's component in `w-full max-w-[<that
width>]`: container-query breakpoints fire on the host, so a wider preview shows a layout the
real page never draws (2026-12-17: timing B drawn in an 896px preview, absent from the 640px
Settings card). Wire it into that page once a direction is chosen, and show the operator the
chosen direction on the real page, not the dev route. Then run the
width sweep: `node scripts/responsive-sweep.mjs --tab <id>`. Fix every failure and look at
every screenshot.

**iOS.** Build in the app's SwiftUI design system, with preview data. Run it in the simulator
(the mobile repo's `ios-harness` skill). The layout must hold on the smallest and the largest
iPhone.

**Screenshot each direction** at 1280 and 390 (on iOS, two iPhone sizes) into
`design/shots/`, named `<direction>-<width>.png` (for example `A-1280.png`). Sibling shots go
there too, listed in `brief.json` under `sibling.shots`.

### 6. Scan

```bash
node scripts/design-tell-scan.mjs <preview-url> --width 1280
node scripts/design-tell-scan.mjs <preview-url> --width 390
```

Fix every `error` hit in what you built. Fix each `warn` hit, or write in `design.md` why it
is right. A hit in a shipped part of the page that you did not change: list it in chat, and
leave it alone. The scan also flags the design system's own tinted `Badge` variants (`ds-blue`,
`ds-purple`, `ds-orange`, `ds-amber`). He called tinted pills AI-looking, so new UI uses a
ring glyph plus a word for a status, and a dot plus a grey word for a named thing
(`design-language.md` D1). The scan
covers:
- tinted glyph tiles and tinted status pills
- gradient text, hue gradients and glows
- uppercase tracked labels
- explainer blocks
- emoji
- hand-built buttons
- nested cards
- Impeccable's rules

Then run the `unslop.md` passes. In the copy pass, delete every string that does not change what
the user does next.

**List the kinds of content per state.** A kind that appears twice (a hero above a card, a rail
that repeats the main column) keeps the bigger one only. (11-07: "no need to have 3 creator
sections".)

On iOS the scan does not run: walk the same list by eye on the simulator screenshots.

### 7. Critique

```bash
node ~/.claude/bin/design-critic.mjs --dir docs/features/<date>-<slug>/design --round <n>
```

It runs the `design-critic` agent (Opus, fresh context, read-only). The agent reads:
- your screenshots beside the sibling's
- the brief and the references
- `design-language.md`
- 8 labelled examples of his past reactions to the same kind of screen
  (`~/sideshift-design-refs/examples/`)

It writes `critique-<n>.json`:
- typed issues, each in one category: reuse, sibling-fit, hierarchy, generic-tell, density,
  form-factor, intent, structure
- a verdict for each direction
- its pick, with the reason

If the critic cannot run, stop and say so. Never show directions it has not reviewed.

### 8. Fix, one issue per round

In each surviving direction, fix only its single highest-severity issue. Re-screenshot, then
run the critic again with `--round <n+1>`. It reads the earlier rounds as history.

- Stop after 3 rounds.
- A direction that still fails is dropped or replaced: a new direction with its own structure
  goes back through stages 4–7.
- When the critic says two directions share one structure, keep the one with fewer parts
  (fewer columns, controls and numbers), even if the critic preferred the other one. It
  answers the job with less. Then replace the dropped one with a truly different structure,
  or show only the two that differ.
  - Pilot 1 (funnel, 12-17) did the opposite. It kept a column per funnel step over a ranked
    list of one goal number. The ranked list was what he had accepted, and "one table that
    answers one question" was his later rule.
- If fewer than 2 directions pass (1 for a small change or a twin), go back to stage 4 once.
- If the second pass also ends short, stop. Tell the operator in chat which directions failed
  and the critic's reason for each, and ask whether to proceed with the one that passed.
  Do not ask him to pick.

Whole-page rewrites between rounds are not allowed. In the research they made results worse
than the first draft.

### 9. The operator picks

**Commit, then build a preview.** A push builds none, so run `npm run vercel:preview` and add
`/dev-<slug>-preview` to the address it prints.

**Put one round on the feature's canvas** (`visual-companion`):
- each passing direction at 1280 and 390, with its preview link;
- the sibling as "before" (production, same account and width) when a shipped screen changes;
- the references beside them;
- the critic's pick and your pick, each with one line of why.

The command is:

```bash
node ~/session-board/scripts/board-canvas.mjs add "<feature>" <round.json> "<what to decide>"
```

iOS rounds go to the simulator in the pane instead, launched on the screen.

He answers on the canvas or in chat. Before you change anything, run
`board-canvas.mjs read "<feature>"`, look at its PNG, and treat every item with `"by": "you"`
as feedback.

### 10. Build out the pick

**Build the chosen direction exactly as it was shown, plus only the changes he named.** Never
carry over a treatment from an option he did not pick, your own pick included. Put the chosen
shot and the built screen side by side, and list every difference. (11-03: "whyd you do the
circles, I said B".)

Then delete the other directions and finish the work:
- every state
- motion
- the scan
- one critic round

**Show the finished screen on an account with real data:** empty and full when it shows
records. That is the UI approval before merge.

**When he rejects a piece of UI, replace it on the preview in the same turn** with your best
alternative. Never leave the rejected UI up while you ask. (10-23.)

If a subagent built part of it, read its "decided differently" and "could not" items first.
Revert or fix each one that changes a shipped behaviour. (12-04.)

### 11. Learn

After every reaction he gives (reject, approve, or "this feels off"), do this in the same turn:

```bash
node ~/.claude/bin/design-examples.mjs add --label accept|reject --words "<his words>" \
  --kind <kind> --platform web|ios --screen "<screen>" --round <n> --shots <png…>
```

If the reaction states a rule that `design-language.md` lacks or contradicts, edit that rule:
one imperative sentence plus a dated example. Commit both to dotfiles and push.

When his verdict differs from the critic's, the example set teaches the critic next time.
Say in chat that it disagreed.

### Write `design.md`

It holds:
- the brief in prose
- the references and the convention
- the directions and what the critic said
- the operator's decisions
- the preview route
- the components and their props types
- the states and the screenshots

Commit it with the components and the preview route on the feature branch. Do not open a PR.

## Rules

- No fake backend. Fixtures live only in the preview route; components never import them.
- No new palette, no hard-coded colour, and no lookalike of an existing component.
- No hand-drawn mockups of product UI, on the canvas or anywhere else. Real components only.
- No explainer notice blocks.
- `execute` removes the preview route once the real page is verified, unless the operator
  wants to keep it.
