# Activity declaration on the fiscal profile: design

**Date:** 2026-12-16
**Status:** approved 2026-12-16
**Builds on:** [Phase 4c, obligation attachments](./2026-09-29-phase-4c-obligation-attachments-design.md)

## 1. Intent

When setting up a client's fiscal profile, the user can attach the client's
declaration of start of activity (*declaração de início de atividade*), and
can attach or replace it later when editing the profile. From the client's
page they can download it, either to supply it to another entity that
requires it or to look something up in it.

## 2. Scope

**In:**

- One optional document per fiscal profile: the current one.
- Attach or replace it in the fiscal profile dialog, on create and on edit.
- Download it from the fiscal profile card, under its original filename.

**Out:**

- A history of earlier declarations, and other document types.
- Deleting the document without replacing it. Not requested.
- In-app preview, and reading data out of the document.

**Must not happen:** a failed upload loses the fiscal profile the user just
filled in, or a failed replacement loses the document that was there before.

## 3. Approaches

1. **A dedicated table, one row per fiscal profile. Chosen by the user.**
   Reuses the receipts' storage and validation and leaves existing receipts
   alone. Costs one table and one endpoint pair.
2. **Generic attachments for obligations and clients.** Ready for further
   document types, but migrates the receipts table and changes working code
   for a need that does not exist yet.
3. **Columns on `FiscalProfile`.** No new table, but mixes file metadata with
   fiscal data, with several columns empty when there is no document.

## 4. Data and storage

```prisma
model ActivityDeclaration {
  id          String   @id @db.Uuid
  clientId    String   @unique @db.Uuid
  filename    String
  contentType String
  sizeBytes   Int
  sha256      String
  uploadedAt  DateTime @default(now()) @db.Timestamptz(3)

  fiscalProfile FiscalProfile @relation(fields: [clientId], references: [clientId], onDelete: Cascade)
}
```

- The unique `clientId` enforces "one per profile" in the database.
- Bytes go to `<ATTACHMENTS_DIR>/<clientId>/<id>` through the existing
  `FileStorageService`, so the nightly backup already covers them.
- `FileStorageService` moves to a small module of its own that both features
  import. Its `obligationId` parameter becomes `ownerId`. Paths on disk do not
  change.
- Same rules as receipts: PDF, PNG or JPEG, checked against the file's leading
  bytes, 10 MiB at most.

**Replacing.** Each upload gets a new id. Write the new file, point the row at
it, then remove the old file. If either of the first two steps fails, the old
document is still intact. If the last one fails, log it and report success:
the leftover file is invisible to readers and shows up in the restore
reconciliation.

**Retention.** The document is kept while the fiscal profile exists. A replaced
file leaves the server immediately, but remains in encrypted backups taken
before the replacement. Local backups are pruned after 30 days; `docker/backup.sh`
never prunes the offsite copies, so there it stays until removed by hand. That
already applies to receipts, and changing it is outside this work.

## 5. API

```
PUT /api/v1/clients/:clientId/fiscal-profile/activity-declaration   multipart, field "file"
GET /api/v1/clients/:clientId/fiscal-profile/activity-declaration   the bytes
```

- `PUT` creates or replaces, and answers with the document's metadata. It
  answers `common.not_found` (404) when the client has no fiscal profile.
- `GET` always sends `Content-Disposition: attachment`. It answers
  `common.not_found` when there is no document and `attachments.file_missing`
  (410) when the row exists but the file does not.
- Both fiscal profile responses gain
  `activityDeclaration: { filename, contentType, sizeBytes, uploadedAt } | null`,
  so the card needs no second request.
- Type and size errors reuse the existing `attachments.*` codes.
- Attaching and replacing are each recorded in the audit log against the
  fiscal profile. The document does not enter the profile's own field diff.

## 6. Interface

```
Dialog "Perfil fiscal"                     Card on the client page
  Início            [2024-03-01]             Início        01/03/2024
  Declaração de início de atividade          Declaração de início de atividade
  declaracao.pdf   [Substituir]                declaracao.pdf (download link)
  PDF, PNG ou JPEG, até 10 MB
             [Cancelar] [Guardar]
```

- The button reads "Anexar" when there is no document, "Substituir" when there
  is one.
- Choosing a file only selects it, and the selection can be cleared. Nothing is
  sent until "Guardar". An oversized file is refused on selection.
- "Guardar" saves the profile first, then uploads the file if one was chosen.
- If the upload fails, the dialog stays open, says the profile was saved but
  the document was not, and keeps the selected file. Pressing "Guardar" again
  retries; resending the same profile is harmless.
- With no document, the card shows no row for it.
- All text in `pt` and `en`.

## 7. Security and operations

- **Plaintext on disk, as with receipts.** The declaration may carry more
  personal data than a receipt, such as an address or IBAN, and the production
  host has no disk encryption. `docs/security-model.md` currently justifies
  plaintext for receipts only, so it gains this document and that difference.
- **Never cached in the browser.** The service worker's `NetworkOnly` rule
  covers only obligation downloads today. It must also cover this `GET`, or the
  document would sit in Cache Storage for 24 hours. Downloading therefore needs
  a connection to the server.
- **Restore reconciliation.** `docs/operations.md` compares files on disk with
  `ObligationAttachment` alone and calls the surplus safe to delete. Its query
  must include `ActivityDeclaration`, or following the runbook would delete
  these documents.

## 8. Testing

- **API integration:** attach, replace (old file gone, one row left), download
  with an accented filename, no profile, no document, missing file, wrong type,
  too large, no session; a failed replacement keeps the previous document.
- **Web:** save with and without a file, replace, clear the selection, upload
  failure then retry, card with and without a document.
- **End to end:** create a profile with a document, download it from the client
  page, and confirm it is absent from the browser cache.

## 9. Left to the builder

Component boundaries, whether the file picker is shared with
`ObligationAttachments`, audit action names, and exact wording.
