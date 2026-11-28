# Custom contract upload (a brand's own PDF agreement in the campaign contract editor)

Use when: a brand uploads its own agreement (PDF) in the campaign contract editor and says "the formatting
doesn't carry over", headings or signature blocks are broken, `{{PLACEHOLDERS}}` stay as text, a list turned
into a table, or asks us to "fix it from the backend" like last time.

Checked 2026-11-18 (pump fun tiers) and 2026-11-28 (pump coaches, campaign CnqTtKOtwPpeeBvYU2Gu).

## How it breaks

The importer on `main` (`lib/contracts/convert-uploaded-to-html.ts`) cuts long legal PDFs badly: numbered
clauses become headings cut mid-sentence, paragraphs split at page breaks, hanging `(g)/(h)/(k)` list items
become 2-column tables, a `{{PLACEHOLDER}}` that wraps a line is split across two paragraphs, and signature
lines run together. The class fix, PR #10913, merged 2026-11-28 17:02Z (prod checked: Kade's Coach
Agreement uploads with 0 tables and no leftover `{{`). A new report after that is a new importer bug: run
`convertUploadedToHtml` on the brand's file in a worktree and fix `lib/contracts/extract-pdf-structure.ts`
or `populate-brace-placeholders.ts`; the hand rebuild below is the fallback while the fix ships.

## Check

- `campaigns` row (read replica): `contract_content_format` (tiptap-json), `custom_contract_content`.
  Count node types: `select e->>'type', count(*) from campaigns, jsonb_array_elements(custom_contract_content::jsonb->'content') t(e) where id='<id>' group by 1`.
  `table` nodes in a legal agreement = the importer broke it. `information_schema` is refused by
  `postgres_query`; use `postgres_describe_table`.
- Contracts on the campaign: `select status, count(*) from contracts where campaign_id='<id>' group by 1`
  (none = no creator has signed the broken text).

## Repair (data only, no PR)

1. Get the PDF from the thread: `mcp__claude_ai_Slack__slack_read_file <file id>` saves it locally.
   `pdftotext -layout` (structure) and `pdftotext` (plain, for the word check).
2. Rebuild paragraphs with a script (2026-11-28 copy: `/tmp/kade/scripts/build.py`, may be gone; rules:
   drop page-number lines; new block at an indented `(a)`/`1.` item, at a `N. Title.` clause after a sentence
   end, at signature lines, and after a line that ends a sentence and leaves room for the next word; join
   indented continuation lines; join `word-` line ends without a space). Check every word against the plain
   text before you save.
3. Map placeholders to HTML the editor parses: variables `<span class="contract-variable" data-variable="creatorName|creatorEmail|effectiveDate">`,
   fields `<span class="contract-fill-field" data-field-id data-field-type="text|name|jobTitle|address|signature|dateSigned" data-field-name data-field-role="recipient-1|admin" [data-field-required="true"]>`.
   Creator details → `recipient-1`; per-deal terms the brand sets (commission, retainer, bonus, products) →
   `admin` (the brand fills them before sending, from the Add creators modal), optional when the PDF says a
   blank item does not apply. Creator `By:`/`Date:` lines → `signature`/`dateSigned`; the company's stay as rules.
4. Convert with `prepareContractContent` (`components/contract-editor/useContractEditor`) under JSDOM in a
   worktree, run with `tsx --env-file=.env.local` (needs the Firebase key). Keep the stored doc's
   `attrs.recipients` and its `protectedBlock` PLATFORM_ADDENDUM.
5. Test on Dev Testing Liam's campaign `qch5kht6AtrumntVKeMN` first: PUT `/api/programs/<id>/contract-template`
   `{content, contentFormat:'tiptap-json'}`, then GET `/api/programs/<id>/preview-pdf` (returns `previewFileUrl`),
   and open `/campaigns/<id>/contract` with `agent-signin.mjs` (People panel shows Brand/Creator field counts).
6. Save to the brand: mint the owner token (`SIDESHIFT_REAL_ACCOUNT_OK=1 npx tsx --env-file=.env.local
   .claude/skills/move-campaign/scripts/mint-id-token.ts <owner uid>` from the main checkout; the :eyes: on a
   request for this repair approves it), back up the GET, PUT, read back, render the preview, delete
   `/tmp/tok-<uid>.json`. The PUT response `syncPlan` lists signed contracts and open invites the change touches.

## Reply

Say it is rebuilt, what now fills in by itself, which items are brand fields vs creator fields, and to refresh
the editor. If `syncPlan` lists signed contracts, ask before using "Update creator contracts…".
