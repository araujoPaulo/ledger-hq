# Activity documents on the fiscal profile: design

**Date:** 2026-12-17
**Status:** approved 2026-12-19
**Builds on:** [Phase 4c, obligation attachments](./2026-09-29-phase-4c-obligation-attachments-design.md)
**Replaces:** the single-document design approved on 2026-12-16, never built (in this branch's git history)

## 1. Intent

A client's activity is described by three kinds of document:

- **Start** (*declaração de início de atividade*): issued once, when the
  activity opens.
- **Change** (*declaração de alterações*): issued at each change, and
  describes only what changed.
- **Current situation** (*situação atual*): describes the activity as it
  stands now.

The user wants to keep the start and every change as a history, and the latest
current situation on its own. They download these to supply them to another
entity that requires them, or to look something up.

## 2. Scope

**In:**

- A history: at most one start document and any number of changes.
- One current situation document. A new one replaces it.
- While the start document is the only one, it also serves as the current
  situation.
- Add, download and delete. Everything is optional.
- Attach the start document while creating the fiscal profile.

**Out:**

- A history of current situation documents.
- Editing a stored document's date. Delete it and add it again.
- A description or notes per document, preview, reading data out of the files.
- Updating the fiscal profile from a document.

**Must not happen:**

- A failed upload loses the fiscal profile just filled in.
- A failed replacement loses the current situation document that was there.
- The start document is presented as the current situation once a change exists.

## 3. Approaches

**Where the documents are managed:**

1. **A card of their own on the client page. Chosen by the user.** Each file is
   sent on its own, as with receipts, so a failure concerns only that file.
   Editing the profile and adding a document are separate steps.
2. **Everything in the fiscal profile dialog.** One place for a change and its
   document, but a long dialog, several uploads behind one "Guardar", and
   opening the profile just to add a file.

**How they are stored** (builder's call):

1. **One table with a kind. Chosen.** The three kinds share every field, rule
   and route except the date and the limit of one.
2. **One table for the history, another for the current situation.** Two of
   everything, to separate rows that differ by one column.
3. **Generic client documents, with receipts moved in.** Migrates working data
   for document types nobody has asked for.

## 4. Data and storage

```prisma
enum ActivityDocumentKind {
  START
  CHANGE
  CURRENT
}

model ActivityDocument {
  id          String               @id @db.Uuid
  clientId    String               @db.Uuid
  kind        ActivityDocumentKind
  /// CHANGE only: the day the change took effect.
  changedOn   DateTime?            @db.Date
  filename    String
  contentType String
  sizeBytes   Int
  sha256      String
  uploadedAt  DateTime             @default(now()) @db.Timestamptz(3)

  fiscalProfile FiscalProfile @relation(fields: [clientId], references: [clientId], onDelete: Cascade)

  @@index([clientId])
}
```

- The database enforces both limits: a partial unique index on
  `("clientId", "kind")` where the kind is not `CHANGE`, and a check that
  `changedOn` is set for `CHANGE` and empty for the others.
- Documents belong to the fiscal profile. Without a profile there are none, and
  none can be added. (Decided by the user.)
- The start document has no date of its own. It shows the fiscal profile's
  start date.
- Bytes go to `<ATTACHMENTS_DIR>/<clientId>/<id>` through the existing
  `FileStorageService`, so the nightly backup already covers them. The service
  moves to a small module that receipts and these documents both import. Paths
  on disk do not change.
- Same rules as receipts: PDF, PNG or JPEG, checked against the leading bytes,
  10 MiB at most.

**Order of operations.** Adding writes the file, then the row. Deleting removes
the row, then the file. Replacing the current situation writes the new file,
swaps the rows in one transaction, then removes the old file. If that last step
fails, it is logged and the request succeeds: the leftover file is invisible to
readers and shows up in the restore reconciliation.

**Retention.** A document is kept until the user deletes or replaces it. It then
leaves the server, but remains in earlier encrypted backups: 30 days locally,
and offsite until removed by hand, because `docker/backup.sh` never prunes the
remote. That already applies to receipts and is outside this work.

## 5. Rules

**Date of a change.** Prefilled with today and editable. It may not be in the
future, checked in the form and in the API. It may precede the profile's start
date: that date may itself be wrong, and refusing would block filing a real
document.

**What the current situation shows:**

| Documents that exist | Current situation shows |
|---|---|
| None | Nothing attached yet |
| Only the start | The start document, labelled as such |
| A change, no current situation | "Em falta" |
| A current situation | That document |

**Possibly out of date.** The current situation carries a warning when the
latest change took effect after the day that document was uploaded. Comparing
with the change's date, not its upload, avoids a false warning when the user
files an old change later, or uploads both documents on the same day. The warning
never blocks a download.

## 6. API

```
GET    /api/v1/clients/:clientId/fiscal-profile/activity-documents           all, metadata only
POST   /api/v1/clients/:clientId/fiscal-profile/activity-documents           multipart: file, kind (START | CHANGE), changedOn
PUT    /api/v1/clients/:clientId/fiscal-profile/activity-documents/current   multipart: file; creates or replaces
GET    /api/v1/clients/:clientId/fiscal-profile/activity-documents/:id       the bytes
DELETE /api/v1/clients/:clientId/fiscal-profile/activity-documents/:id
```

- Metadata is `id`, `kind`, `changedOn`, `filename`, `contentType`,
  `sizeBytes` and `uploadedAt`. `sha256` stays internal.
- New codes: `activity_documents.start_exists` (409) and
  `activity_documents.date_in_future` (422). Type, size and missing-file errors
  reuse `attachments.*`; an unknown client or document, or a
  client with no fiscal profile, is `common.not_found`.
- Downloads are always `Content-Disposition: attachment`, with the original
  filename. A document is only found under its own profile's URL.
- The rules in section 5 live in `packages/domain`, as pure functions over the
  list.
- Adding, replacing and deleting are each recorded in the audit log.
- The existing fiscal profile routes and responses do not change.

## 7. Interface

A card below the fiscal profile on the client's overview, shown once the profile
exists:

```
Declarações de atividade                                 [Adicionar]
Situação atual
  situacao-2026.pdf                     [Substituir] [Eliminar]
  ! Pode estar desatualizada: há uma alteração de 10/05/2026.
Histórico
  10/05/2026  Alteração   alteracao-iva.pdf          [Eliminar]
  01/03/2024  Início      inicio.pdf                 [Eliminar]
```

- **Histórico** lists the newest change first, with the start last.
- **Situação atual** has its own button, "Anexar" or "Substituir". Choosing the
  file sends it at once.
- **Adicionar** opens a dialog with the kind, the date for a change, and the
  file. "Início" is offered only while there is none. A failed upload keeps the
  dialog open with everything filled in.
- **Eliminar** asks for confirmation in place, as receipts do.
- **Creating the fiscal profile** offers an optional picker for the start
  document. "Guardar" saves the profile first, then sends
  the file. If the upload fails, the dialog stays open, says the profile was
  saved but the document was not, keeps the file, and "Guardar" retries.
- **The profile dialog must keep its contents when its data reloads.** Today, on
  a client with no profile, a reload behind the dialog clears the form, and
  returning from a phone's file picker can trigger one.
- All text in `pt` and `en`.

## 8. Security and operations

- **Plaintext on disk, as with receipts.** These documents may carry more
  personal data than a receipt, such as an address or IBAN, and the production
  host has no disk encryption. `docs/security-model.md` gains them and that
  difference.
- **Never cached in the browser.** The service worker's `NetworkOnly` rule for
  receipts must also cover these downloads, or each would sit in Cache Storage
  for up to 24 hours. Downloading needs a connection to the server. The list of
  names and dates is cached like the rest of the client's data.
- **Restore reconciliation.** `docs/operations.md` compares the files on disk
  with `ObligationAttachment` alone and calls the surplus safe to delete. Its
  query must include `ActivityDocument`, or following the runbook would delete
  these documents.

## 9. Testing

- **Domain:** every row of the current situation table; the warning before, on
  and after the upload day; future dates.
- **API integration:** add, list, download and delete each kind; accented
  filename; second start refused; change without a date or with a future one;
  replacing leaves one row and one file; a failed replacement keeps the previous
  document; another client's URL; no fiscal profile; missing file; wrong type; too large; no
  session.
- **Web:** each state of the card, no card without a profile, adding with today's date and with another,
  replacing, deleting, upload failure then retry, profile creation with a
  document, and the dialog surviving a reload.
- **End to end:** create a profile with the start document and see it as the
  current situation; add a change and see "Em falta"; attach the current
  situation; download it and confirm it is absent from the browser cache.

## 10. Left to the builder

Component boundaries, sharing the file picker and the confirm-to-delete row with
`ObligationAttachments`, audit action names, and exact wording.
