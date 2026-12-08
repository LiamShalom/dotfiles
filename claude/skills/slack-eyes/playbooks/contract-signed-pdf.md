# Contract signed PDF missing

Use when: a creator "can't open her contract" in the app (iOS toast "Couldn't open the contract. Try again."), the contract is signed and active, or a brand or creator says the signed contract PDF is missing.

## How opening works (proven 12-08, dr melaxin: ios contract won't open)

- iOS "View contract" (`ActiveJobCoordinator.viewContract`) opens `otherSignedUrl || fileUrl`. With neither, it calls `GET /api/contracts/{id}/preview-pdf`.
- For a signed contract, `generatePreviewContractPdf` (`lib/contracts/generate-preview-contract.ts`) returns only the stored file. Since #15073 (12-08), a signed reviewed contract with no file first publishes its retained execution there.
- Signed in the app since about November 2026 = a "reviewed offer": `contractSignatureHeads/<contractId>` has `reviewedOffer`. The executed PDF receipt is `contractSignatures/executed:<signatureId>`, with `url`.

## Checks

1. Firestore `contractsv2/<id>` with select `fileUrl, otherSignedUrl, signedPdfSignatureId, previewFileUrl, creatorSignedName, status`. Do not trust Postgres `contracts.file_name` or `requested_handles`: they are null for contracts that have a file in Firestore.
2. `contractSignatureHeads/<id>`, then `contractSignatures/executed:<signatureId>`. A receipt with `url` and no `fileUrl` on the contract = the publish was skipped (before #15073: any contract write during the render skipped it).
3. After #15073, the creator (or the brand) opening the contract once publishes it. Re-check `fileUrl` afterwards to confirm.

## Dead ends

- Vercel logs older than about a day: `ExceedsBillingLimitError`. The logs tool window is 60 minutes.
- PostHog iOS (project 202481) has no error event for the toast; `active_job_viewed` only shows that she opened the campaign.
