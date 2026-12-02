# Invoice payments and receipts (creator or brand invoicing a customer)

Use when: a creator or brand who sends invoices through SideShift ("Invoicing" in the app) says a paid invoice
credited less than its total ("she paid in full but my balance is $40 short"), asks what a fee on an invoice is, or
a payer's receipt email or PDF looks wrong (a missing payer fee, two receipts). The amount is often only in a
screenshot of the invoice sheet and of the Available balance, so read the files first.

Facts below were checked on 2026-12-01 against Firestore and `origin/main`. If a file or field no longer
matches, fix this file (step 7 of the skill).

## The rule for this topic: price the gap from the invoice doc, then reply once

1. Do the subtraction first: invoice total minus the wallet balance. If it equals `merchantProcessingFeeCents`
   on the invoice doc, the gap is the processing fee. Nothing else is needed.
2. Do not say which payment methods carry the fee. `feeConfig.us_bank_account` is redacted by the dashboard
   tool, so only the method that was actually paid is proven (`paymentMethod`, `elementsPaymentAttempt.method`).
3. Do not look up `invoices/<inv_...>`: the Firestore doc id is not the id the app shows.

## How it works

- The invoice sheet shows the Whop invoice id (`inv_...`). That is `whopInvoiceId` on the Firestore doc in
  `invoices`, whose doc id is a different random string. `companyId` on the doc is the invoicing company (for a
  creator it is the creator's own user id), `customerEmail` is the payer.
- On payment the doc stores the split: `merchantFeePercent` (0.05 on a card in the case checked),
  `merchantFeeFixedCents`, `merchantProcessingFeeCents` (the fee the invoicer bears) and `walletCreditAmountCents`
  (what reaches the wallet). Credit = total minus `merchantProcessingFeeCents`. `whopProcessingFeeCents` is Whop's
  own cost, not the invoicer's fee. Code: `lib/invoices/whop-invoice-settlement.ts` (credit read at line 56,
  written at lines 186-187), `lib/api/invoices/data.ts` ~576.
- `collectCustomerFee` true with `feeCents` 0 and `totalCents` equal to the line items means the payer paid the
  plain total and the fee came out of the invoicer's side.
- The wallet row is `wallet_ledger` with `reason='invoice_payment'` and id `invoice_<firestore doc id>`; its
  `amount_cents` is null in the replica, so the credit amount comes from the invoice doc.
- An invoice can be re-issued: a payer may hold an older open invoice with the same line item that allows only
  bank payment (`allowedPaymentTypes`), next to the paid one. Check `status` on each.

## Symptom -> cause -> proof

| Report | Usual cause | Proof |
| --- | --- | --- |
| "Paid in full, balance is short by ~5%" | Processing fee deducted at settlement | Doc: `totalCents` - `merchantProcessingFeeCents` = `walletCreditAmountCents` = the credit. Seen: 81,300 - 4,065 = 77,235 at 5% |
| Balance shorter than the fee | Another wallet movement (withdrawal, payout) | `wallet_ledger` rows for the wallet, newest first |
| Two receipt emails, or a receipt with no payer fee | payment.succeeded and invoice.paid webhooks each send one (lead from an earlier run: Resend list showed two within a second) | Resend API list by subject `Receipt for Invoice <whop id>`; `/api/invoices/<id>/receipt` PDF text |

## Checks

1. Find the invoice by the payer's email or the Whop id (the dashboard `firestore_query_collection` takes `where`):
   `invoices where customerEmail == '<payer email>'` or `where whopInvoiceId == '<inv_...>'`. Read `status`,
   `paidAt`, `paymentMethod`, `totalCents`, `merchantFeePercent`, `merchantProcessingFeeCents`,
   `walletCreditAmountCents`.
2. Ledger: `select id, reason, status, amount_cents, created_at from wallet_ledger where wallet_id='<creator or company id>'
   and reason='invoice_payment' order by created_at desc limit 8` (read replica).
3. Account: `find_account <invoicer email>` gives the user id that `companyId` should equal.

## What to reply

- Short and plain: say the gap is the processing fee on the invoice, with the percent and dollar amount, the full
  total the payer paid, and what landed in the balance. Do not name which payment methods carry the fee, and
  promise no refund or change of the fee.
