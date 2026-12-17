# SideShift design language

Read before you design or change SideShift UI. Distilled from Liam's reactions, 2026-09-25 to
2026-12-17 (history: `archive/ui-taste-diary.md`, not for loading). Craft rules for spacing,
colour, type, icons and motion are in `docs/frontend/unslop.md` in the monorepo; this file covers
the choices before them. Where the two disagree, this file wins.

## What it should feel like

Premium, calm and visual: a finished product, not a generated one. Pictures, logos and one big
number carry the meaning; text is short and has hierarchy. Every part looks like it came from
the kit of the page around it. Hero moments (an offer, a plan, the action that makes money) get
liquid metal and the dark featured face; working surfaces stay quiet and white. He judges the
decision before the polish: the wrong form, or an invented lookalike, fails however clean it is.

## A. Framing and choosing the form

1. **Give each surface one job, and cut scope before you restyle.** Six rounds polished an
   attribution page that held a funnel, an editor and four breakdowns: "This entire thing is very
   confusing"; the first version became one table that answers one question (11-16).
2. **Draw a picture where the data has a shape, with the exact numbers in a shipped table under
   it.** A funnel built as nine columns: "this looks awful"; he picked a flowing funnel band over
   the table (11-14).
3. **Lead a page about one piece of content with that content and its headline figure.** The post
   page: the video beside one big view count beat number tabs and the Analytics card frame (11-24).
4. **On a page whose job is a list, put the rows first and the summary in a rail beside them.**
   Workflow Runs: rows plus a right rail beat a report hero above the list (11-21).
5. **Give a wait before a result the whole screen, in the flow's own loading screen.** A small
   "Checking…" line above Submit: "this should be a whole loading screen" (11-23).
6. **Show a one-at-a-time decision as a centred popup over the greyed page.** "I dont think it
   needs to be a sidebar I think it should just be a popup that greys the bg" (11-17).
7. **Before you design a home for a new concept, check whether an existing object already is
   it.** Affiliates: "just rebrand the links in bios to be affiliate links" (12-05); the bootcamp
   is a normal job (11-22).
8. **Put results on Analytics, and put actions and setup on the object's page.** Per-link
   results: "Ideally this just lands in the analytics page" (12-01).
9. **Put a switch where the person sees the behaviour it controls; put rare setup in settings or
   the Edit menu, not the main flow.** Support-reply opt-out: "dont put it here, it should show
   for brands after it responds" (12-16).
10. **Make a per-row state that matters for one feature a filter, not a column.** "I dont like
    having a column for sidechat … just a filter" (11-30).
11. **Show no metrics before there is anything to measure.** "why does the chart show if they
    havent connected an ad account yet?" (11-05).
12. **When a control changes what the user gets, redraw the nearest preview; cut a decorative
    preview.** Header identities had no visible effect: "I havent seen it in practice" (10-29);
    "There doesn't need to be a preview for link" (11-20).
13. **Design a chart of named things for the real count, and keep every side of a comparison on
    screen.** A five-plus-other stacked bar: "this design wont be scalable" (12-03); three lists
    side by side beat one list behind a switch (12-04).
14. **Open the fix instead of showing an error.** "it should just queue it instead of showing an
    error" (10-22); after a cancelled sign-in, show only the way forward (11-24).
15. **Make one feature one screen; never put the same action on two tabs.** API keys sat on two
    tabs: "it can be compressed into one screen" (12-07).

## B. Reuse

1. **When a shipped screen does the same job, move onto its components and skip the directions
   round.** "Lets just reuse the same one we use for the campaign invite screen" (11-24); the
   creator API page: "reference the brand side API & MCP page" (12-03).
2. **Show any creator on the brand side in Discover's card, with context-aware content.** "just
   copy the design of discover but add top videos … with the brand" (12-07).
3. **When he names a sibling component, copy its shape exactly.** Connect store, asked "like
   connect ad account", built as rows with a button each: "This is awful"; the twin is logos,
   title, one line, one button that opens a chooser (12-01).
4. **Make a field in a filter panel match its neighbours.** Campaign multi-select hand-built from
   menu items: "this is awful"; he picked the same field Brief and Product use (12-14).
5. **Start a new view on a shipped page from a screenshot of its sibling view, on the page's own
   tabs.** "ensure we are retaining the design within our current design system using multiple
   tabs" (12-02).
6. **Check a new chart or list part by part against what shares its slot (card, colours, legend,
   hover).** A chart in stock shadcn colours: "will need to be redesigned a bit to match the
   design system" (12-03).
7. **Build every direction from `components/ui` parts before you show it.** Replace music: "C,
   make it fit the design system though" (12-11); "more aligned with design system" (12-15).
8. **When iOS already ships a treatment for the same state, copy it on web.** Unpaid post tiles:
   he picked the iOS `PostCountTag` look (11-29).
9. **When a familiar product solves the interaction, copy its pattern and its name.** "Can we
   just copy slack and discord here" (12-15); "rename to unreads" (12-07).
10. **Use the business kit on brand-side pages and the creator kit on creator-opened ones.**
    "This is creator side so it should follow that design" (10-28).
11. **Draw a new glyph in the finish of the shipped glyphs beside it; take a third-party logo
    from the brand's own asset.** Freehand coins "still look poor", library-finish coins won
    (12-15); simple-icons Pinterest: "its not the pinterest logo" (12-15).
12. **When he asks to tweak something he approved, change only what he named; the approved
    version is a valid option.** "These all suck the old card fan was good" (10-27); "Todays is
    good, it just needs to align" (11-30).

## C. Hierarchy and density

1. **Read "wordy" on approved content as flat same-size text: add hierarchy, do not cut.** "all
   the information was good … it just needs different size text etc" (11-08). Cut only what he
   calls unnecessary.
2. **Say it with a logo, icon or number before a sentence.** "you dont need the small text"
   (10-23); an icon-only action uses the icon of what it does: "invite button should be a message
   icon" (10-29).
3. **Put the logo with every platform name; a row of well-known logos needs no labels.** "No need
   to have the text for each just show the logos" (11-12); colour badge logos in brand lists
   (12-15).
4. **Keep brand colours in the logos; actions and tints use the one DS blue.** "I dont like the
   connect buttons all being different colors" (11-09).
5. **Never add a banner, notice block or explainer callout; put a needed explanation behind an
   ⓘ.** "These are terrible UI and should not be displayed" (09-30).
6. **Put the most important value big and first; secondary numbers go on a quiet meta line or
   one click away.** "I like the big number" (10-15); "221 applicants · 0 messaged" (11-09).
7. **Make a card's big number something the brand buys or has, never a forecast.** "Where are
   these number coming from? I think showing them is bad" (11-25).
8. **Show each number once.** "the 4200 is in there twice" (11-21).
9. **Give hero stats the Analytics grey liquid-metal icon tile; lower sections are a number and a
   few words.** "the stats need some icons" (11-24), over unslop's no-icon stat rule.
10. **Save liquid metal and the dark featured face for hero moments.** /pricing "should look
    exciting" (11-05); "not a fan of the liquid metal for the marketplace listing" (11-09).
11. **Count the things in a picture: one idea at a glance, the two common cases only.** "too much
    on the screen"; "Show only insta + tiktok" (11-09).
12. **Make a purchase dialog fit 1280×800 without scrolling.** "The goal is for this not to be
    scrollable" (11-21).
13. **Write what actually happens, in a positive light.** "the youre in isnt true" (10-26); "I
    dont like the negative direction" (11-08).
14. **Show only the name in a row the user picks from.** "can you just have the campaign names?"
    (11-09).
15. **Mark a value SideShift computes as SideShift's on its face.** "it needs to be obvious that we
    calculate this" (11-24).

## D. Controls and components

1. **Show a lifecycle status as a ring glyph plus word, and a named thing (tag, campaign) as a
   colour dot plus grey word, with no container.** "generic AI pills" (11-12); "no container
   grey" (11-23).
2. **Give controls with different meanings different shapes.** "I dont like how gender and age
   range look exactly alike" (12-15).
3. **Show a few options to compare as cards on the page, not a dropdown.** "this dropdown looks
   horrible. Maybe it shows the 3 options" (11-24).
4. **Use the stepped slider for discrete values, and a slider with the amount big above it for a
   sum.** "I don't like the slider component" (11-14); budget tiles became a slider (11-24).
5. **Size a control inside a compact host at the host's scale; never resize a DS control.**
   Entry limit as page fields in a popover: "wayyyy too large" (11-03); a squeezed segmented
   control: "the tab switcher is fucked" (11-08).
6. **Keep only the decision and the money action visible; utilities go in ⋮.** "copy, message,
   spark code, tags can stay in the 3 dots" (11-24).
7. **Make the action SideShift wants the big blue button and the alternative small.** "Its
   pushing to byok … should be the blue button" (12-16); remove is a red x (11-17).
8. **Remove a control the user almost always answers the same way.** "default to both for insta
   access, give them no option" (12-08).
9. **Merge look-alike actions into one picker and one button.** "too many similar buttons" (11-05).
10. **Name each level where the choice is made; drop placeholder letter avatars.** "the random
    letter icons are useless" (12-17).
11. **Read a term aloud as a sentence with inline fields.** Pay rules: "I like B" (12-16).
12. **Show at most one navigation beside the app's; side nav stays still while content
    scrolls.** "having 2 navbars is bad UI" (10-27); "triple nav bar … too overwhelming" (12-15).
13. **Make a greyed option inert, with the reason on hover.** "you got to do so via settings"
    (11-20).
14. **Rest an overlay control as its icon; it opens on hover and closes as the open in
    reverse.** "the closed should be just the pencil"; "the close is a little off" (12-13).
15. **Keep peer cards in one row; adapt the card instead of stacking the set.** "no like inline"
    (11-27).
16. **Never repeat a segmented control in every row of a list; name the options once as column
    heads and give each row one quiet control under them.** A grey Instant | Hourly | Daily tray
    per notification event: "the UI on these tab switchers is pretty poor" (12-17).

## E. Platform form factor

1. **Lay web out boxy, wide and short; a port from the phone is a redesign.** "On web it shouldnt
   be tall and thin it should be more boxy" (11-11).
2. **Build a phone port from the target platform's sibling screens; nothing wraps beside a
   button.** "the screen doesnt fit well UI wise" (12-04).
3. **Bring iOS design choices to web inside the web's own kit and nav.** "We lost the UI from the
   original creator side web" (10-27).
4. **Use the width on desktop; a phone list stretched wide is not elegant.** "this UI is horrible,
   come up with something elegant" (10-27).
5. **Size a phone button to its label, and check every button row at 390.** "I dont like the
   super wide button on mobile view" (11-17); a 1+2+1 wrap: "should be fixed" (10-27).
6. **Drop an app splash screen on web when the landing page does its job.** "this screen is
   unnecessary" (11-10).

## F. Options and rounds

1. **For a new screen, bring two or three structurally different directions, not skins.** "Be
   more creatve. This is why I asked for you to provide options" (10-23); three text-row layouts:
   "These are all poor, come up with some unique design approaches" (12-16).
2. **Make every option the thing he named.** "This isnt at all what I was thinking … I was looking
   for a floating step by step guide" (11-03).
3. **For an existing flow, iterate one page inside today's steps and shell.** "No not that much
   redesign" (11-24).
4. **Never build out a direction he did not pick as the page; show directions again.** Attribution
   tabs (12-02).
5. **Take ideas from a reference, not a copy, but keep the distinctive part he liked.** "now you
   just exactly mimiced it" (09-30); "alike the reference Id want … different colors" per step
   (11-14).
6. **Read "like X" as the same job, not the same visual.** Brief hero on the Ads orbit: "this is
   exactly the same as ads, I want something different" (11-08).
7. **After two rejected rounds, stop building and show real products that solved the job; open a
   named competitor first.** "take inspiration from existing platforms" (11-14); "look at Trybe"
   (11-28).
8. **Show directions as React on the preview, on real page data.** Injected CSS: "doesnt at all
   align with the design system" (11-28); the bar lost once seen on 10 real rows (12-02).
9. **When he combines options, build exactly that combination.** "combo of A + B" (11-23).
10. **Treat a discoverability ask as a layout change, not one more button.** "This is bad, can
    you come up with some design ideas" (12-14).
11. **When he asks for the decision, make it and ship it.** (11-08)

## Tells he has called AI-looking

- Tinted glyph tiles: a coloured icon on a light tint of its colour (12-16).
- Tinted text pills for status or trial state (11-12); tinted legend pills with logos (12-03).
- Floating label stickers ("Notion page", "Google Doc") (11-08).
- A "run by SideShift" pill and AI icons (10-20); "written by Sidekick" labels (10-31).
- Fabricated miniature screens and pastel cards (11-02).
- Boxes-and-arrows diagrams (11-08).
- Six equal stat tiles in one card (11-21).
- Grey placeholder tiles in a showcase (11-08).
- Letter or initials tiles in place of a logo or avatar (11-09, 12-17).
- Drawn or community-redrawn brand logos (11-21, 12-15).
- Frosted header and footer bands on a short prompt (12-03).
- Theme or pun names for paid tiers: "too corny" (11-18).
- Same-size grey sentences with link buttons as a result (11-21).
- A per-brand colour palette on buttons and tints (11-09).
- Two tints of one hue stacked, band on tray (12-10).
