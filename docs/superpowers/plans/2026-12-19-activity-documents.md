# Activity Documents Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep a fiscal profile's activity documents (a start declaration and every change as a history, plus one current situation document), with add, replace, download and delete.

**Architecture:** One `ActivityDocument` table, owned by `FiscalProfile`, with a `kind` column. The database enforces one start and one current situation per profile. Bytes go to disk through the existing `FileStorageService`, which moves to a `files` module shared with receipts. The rules for what the current situation shows are pure functions in `packages/domain`, used by the web card.

**Tech Stack:** NestJS + Prisma 7 + Postgres (apps/api), zod (packages/domain), React 19 + TanStack Query v5 + Vitest/Testing Library (apps/web), Workbox, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-17-activity-documents-design.md`

## Global Constraints

- Work on branch `feat/activity-declaration`, never `master`. Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Accepted files: `ACCEPTED_ATTACHMENT_TYPES` (PDF, PNG, JPEG, checked against leading bytes) and `MAX_ATTACHMENT_BYTES` (10 MiB). Type, size and missing-file errors reuse `attachments.*`.
- New error codes, exactly: `activity_documents.start_exists` (409) and `activity_documents.date_in_future` (422). The API sends codes, never prose (ADR 0004).
- "Today" is `new Date().toISOString().slice(0, 10)`, the project's convention. A change's date may not be after it, and may precede the profile's start date.
- Receipts keep their behaviour, responses and paths on disk (`<ATTACHMENTS_DIR>/<ownerId>/<id>`). Fiscal profile routes and responses do not change.
- `sha256` never appears in a response. Downloads are always `Content-Disposition: attachment`.
- All interface text in both `pt` and `en`.
- Apply migrations with `prisma migrate deploy` only. `migrate dev` can drop SQL that Prisma does not model (see `20260929171716_search_vectors/migration.sql`).
- After changing `packages/domain`, run `pnpm --filter @ledger-hq/domain build`: the apps consume its `dist`. Integration tests need Docker running.

## Review Focus

1. A failed upload while *creating* the profile. After the profile is saved, the card behind receives it and the form's `initial` prop stops being `null`. The start picker must not vanish, or the chosen file goes with it. Test: Task 7, `keeps the dialog and the file when the upload fails, and retries`.
2. The profile query refetches while the dialog is open on a client with no profile (on a phone, returning from the file picker does this). An error-state query with no data goes back to `pending`, which today unmounts the form. Test: Task 7, `keeps the chosen file when the profile refetches behind the dialog`.
3. Two writes to the same profile at once, such as a double-clicked "Substituir" or two tabs. Neither may fail with a 500, and exactly one current situation must remain. Test: Task 3, `serialises two replacements of the current situation`.
4. A document id from another client's profile. It must answer 404 and touch nothing. Test: Task 3, `finds a document only under its own profile`.
5. The change date field is cleared, or set to a future date through the keyboard. The form must refuse it before sending. Test: Task 6, `refuses an empty or future date without sending`.

---

### Task 1: Shared `files` module

A refactor with no behaviour change: the existing tests are the safety net.

**Files:**
- Move (`git mv`, with their tests) from `apps/api/src/attachments/` to `apps/api/src/files/`: `file-storage.service.ts`, `content-disposition.ts`, `multer-error.filter.ts`
- Create in `apps/api/src/files/`: `accepted-file.ts`, `accepted-file.test.ts`, `single-file-upload.ts`, `send-download.ts`, `files.module.ts`
- Modify: `apps/api/src/attachments/attachments.{controller,service,module}.ts`, `attachments.service.test.ts`

**Interfaces:**
- Produces, all under `apps/api/src/files/`:
  - `FilesModule`: provides and exports `FileStorageService`
  - `FileStorageService`: same methods; first parameter renamed `obligationId` to `ownerId`
  - `sniffContentType(bytes: Buffer): AcceptedAttachmentType | null` and `assertAcceptable(declaredType: string, bytes: Buffer): AcceptedAttachmentType` in `accepted-file.ts`, moved unchanged
  - `SINGLE_FILE_UPLOAD: NonNullable<Parameters<typeof FileInterceptor>[1]>` in `single-file-upload.ts`: the options object now inline in `AttachmentsController.upload`, with its comments
  - `sendDownload(response: Response, file: { bytes: Buffer; filename: string; contentType: string }): void` in `send-download.ts`: the status, header and `end` chain now in `AttachmentsController.download`
  - `MulterErrorFilter`, `contentDisposition`: unchanged

- [ ] **Step 1: Run the baseline**

Run: `pnpm --filter @ledger-hq/domain build && pnpm --filter @ledger-hq/api test`
Expected: PASS. Note the test count.

- [ ] **Step 2: Change the test that pins the new name, and see it fail**

In `file-storage.service.test.ts`, the traversal test expects `toThrow(/owner id/i)` for a bad first argument.

Run: `pnpm --filter @ledger-hq/api test file-storage`
Expected: FAIL, the message still says "obligation id is not a uuid".

- [ ] **Step 3: Move and extract**

Make the moves and extractions above. `pathFor` throws `owner id is not a uuid: …`. Move the `sniffContentType` and `assertAcceptable` describes to `accepted-file.test.ts`. `AttachmentsModule` imports `FilesModule` and stops providing `FileStorageService`. Reword comments in the moved files that speak only of obligations or receipts.

- [ ] **Step 4: Verify nothing changed for receipts**

Run: `pnpm --filter @ledger-hq/api test && pnpm --filter @ledger-hq/api typecheck && pnpm --filter @ledger-hq/api lint && pnpm --filter @ledger-hq/api test:integration attachments`
Expected: all PASS, with the same unit test count as Step 1.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src
git commit -m "refactor: share file storage and upload helpers in a files module"
```

---

### Task 2: Domain rules, schemas and error codes

**Files:**
- Create: `packages/domain/src/schemas/activity-documents.ts`, `activity-documents.test.ts`
- Modify: `packages/domain/src/index.ts`, `packages/domain/src/errors.ts`
- Modify: `apps/web/src/i18n/locales/{pt,en}/errors.json`

**Interfaces:**
- Produces, exported from `@ledger-hq/domain`:

```ts
export const ACTIVITY_DOCUMENT_KINDS = ['START', 'CHANGE', 'CURRENT'] as const
export type ActivityDocumentKind = (typeof ACTIVITY_DOCUMENT_KINDS)[number]

/** The fields the rules read; API rows and web responses both satisfy it. */
export type ActivityDocumentFacts = { kind: ActivityDocumentKind; changedOn: string | null; uploadedAt: string }

export type CurrentSituation<T> =
  | { state: 'NONE' }
  | { state: 'START'; document: T }
  | { state: 'MISSING' }
  | { state: 'CURRENT'; document: T; outdatedBy: string | null }

export function currentSituation<T extends ActivityDocumentFacts>(documents: readonly T[]): CurrentSituation<T>
/** Changes newest first (by changedOn, then uploadedAt), then the start. No CURRENT. */
export function activityHistory<T extends ActivityDocumentFacts>(documents: readonly T[]): T[]

export const activityDocumentParamsSchema   // { clientId: uuid, id: uuid }, strict
export const addActivityDocumentSchema      // multipart text fields, strict:
                                            // { kind: 'START' } | { kind: 'CHANGE'; changedOn: isoDate }
export type AddActivityDocumentInput
```

`outdatedBy` is the `changedOn` of the latest change when it is later than `document.uploadedAt.slice(0, 10)`, else `null`. `clientParamsSchema` (`{ clientId: uuid }`, strict) is added beside `obligationParamsSchema` in `schemas/attachments.ts`.

- [ ] **Step 1: Write the failing tests**

`currentSituation`, one test per row of the spec's table (section 5): `[]` gives `NONE`; only a start gives `START` with it; a start and a change give `MISSING`; a current situation gives `CURRENT`, with or without a start and changes.

`outdatedBy`, with a current situation uploaded `2026-05-12T09:00:00.000Z`:
- change `changedOn: '2026-05-13'` gives `'2026-05-13'`
- change `changedOn: '2026-05-12'`, uploaded later that day, gives `null` (same day)
- change `changedOn: '2025-01-10'`, uploaded `2026-06-01`, gives `null` (an old change filed late)
- changes on `'2026-05-13'` and `'2026-05-20'` give `'2026-05-20'`

`activityHistory`: changes `'2025-01-10'`, `'2026-05-10'` and the start come back as `[2026-05-10, 2025-01-10, start]`; two changes on the same date come back with the later upload first; a `CURRENT` is excluded.

`addActivityDocumentSchema`: accepts `{ kind: 'START' }` and `{ kind: 'CHANGE', changedOn: '2026-05-10' }`; rejects `CHANGE` without `changedOn`, `START` with one, `kind: 'CURRENT'`, and `changedOn: '2026-02-30'`.

`ERROR_CODES` contains both new codes.

Run: `pnpm --filter @ledger-hq/domain test`
Expected: FAIL, the module does not exist.

- [ ] **Step 2: Implement**

Add the two codes to `ERROR_CODES`, and their messages to both `errors.json` files:

| Code | pt | en |
|---|---|---|
| `activity_documents.start_exists` | Este perfil já tem declaração de início. Elimina-a primeiro para a substituir. | This profile already has a start declaration. Delete it first to replace it. |
| `activity_documents.date_in_future` | A data não pode ser futura. | The date cannot be in the future. |

- [ ] **Step 3: Run the tests**

Run: `pnpm --filter @ledger-hq/domain test && pnpm --filter @ledger-hq/domain build && pnpm --filter @ledger-hq/web test locales && pnpm --filter @ledger-hq/web i18n:check`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add packages/domain/src apps/web/src/i18n
git commit -m "feat: add the activity document rules to the domain"
```

---

### Task 3: API for activity documents

**Files:**
- Modify: `apps/api/prisma/schema.prisma` (enum, model, `activityDocuments ActivityDocument[]` on `FiscalProfile`)
- Create: `apps/api/prisma/migrations/20261219120000_activity_documents/migration.sql`
- Create: `apps/api/src/fiscal-profiles/activity-documents.{service,controller}.ts`, `activity-documents.service.test.ts`
- Modify: `apps/api/src/fiscal-profiles/fiscal-profiles.module.ts` (import `FilesModule`, register both)
- Modify: `apps/api/test/schema-constraints.integration.test.ts`
- Modify: `docs/operations.md` (reconciliation, about lines 261-289; storage table, line 334)
- Test: `apps/api/test/activity-documents.integration.test.ts`

**Interfaces:**
- Consumes: Task 1's `files` module; Task 2's schemas and codes; `AuditService.record`.
- Produces:
  - `type ActivityDocumentResponse = { id: string; kind: ActivityDocumentKind; changedOn: string | null; filename: string; contentType: string; sizeBytes: number; uploadedAt: string }`
  - `ActivityDocumentsService(prisma, storage, audit)`: `list(clientId: string): Promise<ActivityDocumentResponse[]>`, `add(clientId: string, input: AddActivityDocumentInput, file: UploadedBytes): Promise<ActivityDocumentResponse>`, `replaceCurrent(clientId: string, file: UploadedBytes): Promise<ActivityDocumentResponse>`, `download(clientId: string, id: string): Promise<{ bytes: Buffer; filename: string; contentType: string }>`, `remove(clientId: string, id: string): Promise<void>`, where `UploadedBytes = { originalname: string; mimetype: string; buffer: Buffer }`
  - The five routes of spec section 6. `POST` answers 201, `PUT …/current` 200, `DELETE` 204.

- [ ] **Step 1: Add the model and the migration**

Model as in spec section 4, with the relation `fiscalProfile FiscalProfile @relation(fields: [clientId], references: [clientId], onDelete: Cascade)` and `@@index([clientId])`. Write the migration's table, index and foreign key as Prisma would generate them, then append:

```sql
-- Not expressible in schema.prisma. Guarded by schema-constraints.integration.test.ts.
CREATE UNIQUE INDEX "ActivityDocument_one_start_and_one_current"
  ON "ActivityDocument"("clientId", "kind") WHERE "kind" <> 'CHANGE';

ALTER TABLE "ActivityDocument" ADD CONSTRAINT "activity_document_changed_on"
  CHECK (("kind" = 'CHANGE') = ("changedOn" IS NOT NULL));
```

In `schema-constraints.integration.test.ts`, add a `describe('activity documents')`: a second `START`, and a second `CURRENT`, for one profile are rejected; two `CHANGE`s are accepted; a `CHANGE` without `changedOn`, and a `START` with one, are rejected; deleting the fiscal profile deletes its documents.

Run: `pnpm --filter @ledger-hq/api generate && pnpm --filter @ledger-hq/api test:integration schema-constraints`
Expected: PASS.

- [ ] **Step 2: Write the failing unit tests**

`activity-documents.service.test.ts`, with in-memory fakes in the style of `attachments.service.test.ts`:

- `never writes a row when writing the file fails`
- `removes nothing when the row swap fails`: replacing, with the transaction throwing; `storage.remove` is not called and the old row remains.
- `reports success and logs when the old file cannot be removed`: replacing, with `storage.remove` throwing; resolves, `Logger.prototype.error` called once, audit recorded.
- `deletes the row before the file, and logs a file that cannot be removed`

- [ ] **Step 3: Write the failing integration tests**

`activity-documents.integration.test.ts`, with the setup of `attachments.integration.test.ts`. `aProfile(taxId)` creates a client and fiscal profile through Prisma and returns `clientId`. `PDF` and `PDF_2` are different bytes that both start with `%PDF-`.

| Test name | Assertions |
|---|---|
| `adds a start document and round-trips its bytes` | POST `kind=START` 201; body equals the 7 fields of `ActivityDocumentResponse` with `changedOn: null`, no `sha256`; GET by id returns `PDF` |
| `adds changes with their dates` | two POSTs `kind=CHANGE`; list holds both with their `changedOn` |
| `keeps an accented filename` | `Declaração de início.pdf`; `content-disposition` starts `attachment;` and contains `filename*=UTF-8''Declara%C3%A7%C3%A3o%20de%20in%C3%ADcio.pdf` |
| `refuses a second start` | 409 `activity_documents.start_exists`; one row; one file on disk |
| `refuses a change dated after today` | tomorrow's date gives 422 `activity_documents.date_in_future`; no row; no file |
| `accepts a change dated before the profile's start` | 201 |
| `refuses a change without a date` | 422 `common.validation_failed` |
| `replaces the current situation, removing the old file` | PUT `PDF`, then PUT `PDF_2`; one `CURRENT` row; `readdir(join(ATTACHMENTS_DIR, clientId))` holds only the start's and the new id; the new id's GET returns `PDF_2`; the old id answers 404 |
| `keeps the previous current situation when the replacement is refused` | PUT `PDF`, then PNG bytes declared as PDF gives 415 `attachments.type_not_allowed`; the old id still returns `PDF` |
| `serialises two replacements of the current situation` | two PUTs with `Promise.all`; both 200; exactly one `CURRENT` row; its file is the only `CURRENT` file on disk |
| `deletes a document and its file` | DELETE 204; GET by id 404; file gone |
| `finds a document only under its own profile` | document of profile A; GET and DELETE under profile B's URL give 404; the document still exists |
| `refuses everything for a client with no fiscal profile` | list, POST and PUT give 404 `common.not_found`; no directory for that client |
| `answers 410 when the file is missing` | file deleted from disk; GET 410 `attachments.file_missing` |
| `refuses a file over the limit` | 413 `attachments.too_large`; no row |
| `refuses a body with no file` | 422 `common.validation_failed` |
| `refuses every route without a session` | 401 `auth.session_expired` on list, POST, PUT, GET and DELETE (mutations with the CSRF header) |
| `audits adding, replacing and deleting` | events with `entityType: 'FiscalProfile'`, `entityId: clientId`, in order: `activity_document.added` `{ kind: 'START', filename }`, `activity_document.replaced` `{ kind: 'CURRENT', filename, previousFilename }`, `activity_document.deleted` `{ kind, filename }` |

Run: `pnpm --filter @ledger-hq/api test activity-documents; pnpm --filter @ledger-hq/api test:integration activity-documents`
Expected: both FAIL, the module and routes do not exist.

- [ ] **Step 4: Implement the service**

- Every method first finds the fiscal profile; none gives `AppError('common.not_found', {}, 404)`. Build paths from `profile.clientId`, never from the URL: zod accepts an uppercase uuid and `pathFor` does not.
- Look documents up by `{ id, clientId }`, never by id alone.
- `add`: validate the bytes, compare `changedOn` with today (`activity_documents.date_in_future`), write the file, then insert inside an interactive transaction. Lock the profile first with ``tx.$queryRaw`SELECT 1 FROM "FiscalProfile" WHERE "clientId" = ${clientId}::uuid FOR UPDATE` ``, then refuse a second start with `activity_documents.start_exists`. On any failure after the write, remove the new file.
- `replaceCurrent`: validate, write the new file, then in the same kind of locked transaction delete the old `CURRENT` row and insert the new one. After commit, remove the old file inside `try`/`catch`, logging with `Logger.error`.
- `remove`: delete the row, then the file, logging a failed file removal.
- Record each audit event after the row change, with the actions and metadata in the table above. `changedOn` goes out as `YYYY-MM-DD`.

- [ ] **Step 5: Implement the controller**

`@Controller('clients/:clientId/fiscal-profile/activity-documents')` with `SessionGuard` and `MulterErrorFilter`. Validate params with `clientParamsSchema` or `activityDocumentParamsSchema`. `POST` and `PUT current` use `FileInterceptor('file', SINGLE_FILE_UPLOAD)` and reject a missing `file` with `AppError('common.validation_failed', {}, 422)`. `POST` validates `@Body()` with `addActivityDocumentSchema`. Declare `@Put('current')` before `@Get(':id')`. `GET :id` calls `sendDownload`.

- [ ] **Step 6: Run the tests**

Run: `pnpm --filter @ledger-hq/api test && pnpm --filter @ledger-hq/api test:integration && pnpm --filter @ledger-hq/api typecheck && pnpm --filter @ledger-hq/api lint`
Expected: all PASS.

- [ ] **Step 7: Fix the restore runbook**

In `docs/operations.md`, replace the reconciliation query:

```bash
docker compose exec -T postgres psql -U "${POSTGRES_USER}" -d restore_drill -At \
  -c 'SELECT "obligationId" || $$/$$ || id FROM "ObligationAttachment"
      UNION ALL
      SELECT "clientId" || $$/$$ || id FROM "ActivityDocument"' | sort > /tmp/rows.txt
```

Add "or a replaced or deleted activity document whose file could not be removed" to the causes of files on disk with no row. Say "document" where the note on missing files says "receipt". Rename the storage table's row to "Obligation attachments and activity documents".

Check that the query runs against a migrated database: `docker compose up -d --wait postgres && pnpm --filter @ledger-hq/api exec prisma migrate deploy`, then the query with `-d "${POSTGRES_DB}"`.
Expected: exits 0. If that database holds data you did not create, stop and ask before migrating it.

- [ ] **Step 8: Commit**

```bash
git add apps/api docs/operations.md
git commit -m "feat: store activity documents on the fiscal profile"
```

---

### Task 4: Web upload building blocks

**Files:**
- Modify: `apps/web/src/api/upload.ts`, `upload.test.ts`, `apps/web/src/obligations/attachmentsApi.ts`
- Create: `apps/web/src/ui/FilePicker.tsx`, `FilePicker.test.tsx`; export from `ui/index.ts`
- Modify: `apps/web/src/obligations/ObligationAttachments.tsx` (use `FilePicker`)

**Interfaces:**
- Produces:
  - `apiUpload<T>(path: string, file: File, options?: { method?: 'POST' | 'PUT'; fields?: Record<string, string> }): Promise<T>`. Method defaults to `POST`. Text fields are appended before the file, which stays under `file`. Replaces the unused third parameter `field`.
  - `FilePicker(props: FilePickerProps)`:

```ts
type FilePickerProps = {
  /** The button's visible text. */
  children: ReactNode
  /** Accessible name when the visible text alone is ambiguous. */
  inputLabel?: string | undefined
  accept: string
  maxBytes: number
  isLoading?: boolean | undefined
  disabled?: boolean | undefined
  inputRef?: Ref<HTMLInputElement> | undefined
  onPick: (file: File) => void
  /** The file was over `maxBytes` and was not picked. */
  onTooLarge: () => void
}
```

- [ ] **Step 1: Write the failing tests**

`upload.test.ts`:
- `sends a PUT when asked to`: `method` of the fetch call is `'PUT'`.
- `sends text fields beside the file`: with `fields: { kind: 'CHANGE', changedOn: '2026-05-10' }`, `body.get('kind')` is `'CHANGE'`, `body.get('changedOn')` is `'2026-05-10'`, and `body.get('file')` is the file.

`FilePicker.test.tsx`:
- `hands over the chosen file`
- `hands over the same file when it is chosen twice`: `onPick` is called twice, and the input's `value` is `''` after each.
- `refuses a file over the limit`: `maxBytes={3}` and a 4-byte file; `onTooLarge` is called once and `onPick` never.
- `uses inputLabel as the accessible name`: visible text `Anexar`, `getByLabelText('Anexar situação atual')` finds the input.
- `disables the input while loading`

Run: `pnpm --filter @ledger-hq/web test upload FilePicker`
Expected: FAIL.

- [ ] **Step 2: Implement**

`FilePicker` is the label-dressed-as-button block at the end of `ObligationAttachments.tsx`, moved with its classes, icons and comments. It clears the input after every change. `ObligationAttachments` passes `accept={ACCEPTED_ATTACHMENT_TYPES.join(',')}`, `maxBytes={MAX_ATTACHMENT_BYTES}` and its `inputRef`, and drops the clearing from `upload.onSuccess`.

- [ ] **Step 3: Run the tests**

Run: `pnpm --filter @ledger-hq/web test && pnpm --filter @ledger-hq/web typecheck && pnpm --filter @ledger-hq/web lint`
Expected: PASS, with `ObligationAttachments.test.tsx` unmodified.

- [ ] **Step 4: Commit**

```bash
git add apps/web/src
git commit -m "refactor: extract the file picker and let uploads carry fields and PUT"
```

---

### Task 5: The activity documents card

**Files:**
- Create: `apps/web/src/clients/activityDocumentsApi.ts`, `ActivityDocumentsCard.tsx`, `ActivityDocumentsCard.test.tsx`
- Modify: `apps/web/src/clients/FiscalProfileCard.tsx` (render the card after its section, once `profile.data` exists)
- Modify: `apps/web/src/clients/ClientOverviewTab.test.tsx`, `ClientDetailPage.test.tsx`, `FiscalProfileForm.test.tsx` (mock `./activityDocumentsApi`, with `listActivityDocuments` resolving `[]`)
- Modify: `apps/web/src/i18n/locales/{pt,en}/clients.json`

**Interfaces:**
- Consumes: Task 2's `currentSituation`, `activityHistory`; Task 4's `apiUpload`, `FilePicker`.
- Produces, in `activityDocumentsApi.ts`:
  - `type ActivityDocument = { id: string; kind: ActivityDocumentKind; changedOn: string | null; filename: string; contentType: string; sizeBytes: number; uploadedAt: string }`
  - `activityDocumentsKey(clientId: string)`, returning `['activity-documents', clientId]`
  - `listActivityDocuments(clientId: string): Promise<ActivityDocument[]>`
  - `addActivityDocument(clientId: string, file: File, input: AddActivityDocumentInput): Promise<ActivityDocument>`
  - `replaceCurrentSituation(clientId: string, file: File): Promise<ActivityDocument>`
  - `deleteActivityDocument(clientId: string, id: string): Promise<void>`
  - `activityDocumentUrl(clientId: string, id: string): string`, returning `/api/v1/clients/${clientId}/fiscal-profile/activity-documents/${id}`
- Produces `ActivityDocumentsCard({ clientId, startedAt }: { clientId: string; startedAt: string })`, and these keys under `activityDocuments` in `clients.json`, some used only by Tasks 6 and 7:

| Key | pt | en |
|---|---|---|
| `title` | Declarações de atividade | Activity declarations |
| `add` | Adicionar | Add |
| `current` | Situação atual | Current situation |
| `history` | Histórico | History |
| `kind.START` | Início | Start |
| `kind.CHANGE` | Alteração | Change |
| `none` | Ainda não há documentos. | No documents yet. |
| `startServesAsCurrent` | Declaração de início, enquanto não houver alterações. | The start declaration, while there are no changes. |
| `missing` | Em falta | Missing |
| `missingHint` | Há alterações; anexa a situação atual. | There are changes; attach the current situation. |
| `outdated` | Pode estar desatualizada: há uma alteração de {{date}}. | May be out of date: there is a change from {{date}}. |
| `attachCurrent` | Anexar | Attach |
| `attachCurrentNamed` | Anexar situação atual | Attach current situation |
| `replaceCurrent` | Substituir | Replace |
| `replaceCurrentNamed` | Substituir situação atual | Replace current situation |
| `download` | Transferir {{filename}} | Download {{filename}} |
| `delete` | Eliminar {{filename}} | Delete {{filename}} |
| `confirmDeleteAction` | Apagar definitivamente | Delete for good |
| `confirmDeleteNamed` | Apagar definitivamente {{filename}} | Delete {{filename}} for good |
| `hint` | PDF, PNG ou JPEG, até 10 MiB. | PDF, PNG or JPEG, up to 10 MiB. |
| `form.title` | Adicionar declaração | Add a declaration |
| `form.kind` | Tipo | Type |
| `form.changedOn` | Data da alteração | Date of the change |
| `form.file` | Escolher ficheiro | Choose a file |
| `form.fileRequired` | Escolhe um ficheiro. | Choose a file. |
| `form.dateRequired` | Indica a data da alteração. | Enter the date of the change. |
| `profile.label` | Declaração de início de atividade | Start of activity declaration |
| `profile.attachNamed` | Anexar declaração de início de atividade | Attach the start of activity declaration |
| `profile.pending` | Por guardar | Not saved yet |
| `profile.clear` | Retirar | Remove |
| `profile.clearNamed` | Retirar {{filename}} da seleção | Remove {{filename}} from the selection |
| `profile.notSaved` | O perfil foi guardado, mas o documento não. | The profile was saved, but the document was not. |
| `profile.notSavedHint` | Guarda outra vez para repetir o envio, ou retira o ficheiro. | Save again to retry the upload, or remove the file. |

- [ ] **Step 1: Write the failing tests**

`ActivityDocumentsCard.test.tsx` mocks `./activityDocumentsApi`; `startedAt` is `'2024-03-01'`. Fixtures: `start`, `change` (`changedOn: '2026-05-10'`), `current` (uploaded `2026-05-12`).

| Test name | Assertions |
|---|---|
| `says there is nothing yet` | `[]`: text `Ainda não há documentos.`; the attach button (`getByLabelText('Anexar situação atual')`) is present |
| `shows the start as the current situation while it is alone` | `[start]`: under Situação atual, a download link for it and `startServesAsCurrent`; in Histórico, `Início` with `01/03/2024` |
| `marks the current situation missing once a change exists` | `[start, change]`: `Em falta` and `missingHint`; no download link under Situação atual |
| `links the current situation and warns when a later change exists` | `[start, current, { ...change, changedOn: '2026-05-13' }]`: link to `/api/v1/clients/1/fiscal-profile/activity-documents/<current.id>` with a `download` attribute; text `Pode estar desatualizada: há uma alteração de 13/05/2026.` |
| `lists the history newest first` | two changes and the start: the order of the history's links is the newer change, the older, the start |
| `replaces the current situation as soon as a file is chosen` | `[current]`: upload on `getByLabelText('Substituir situação atual')`; `replaceCurrentSituation` called with `('1', file)`; the list is fetched again |
| `asks again in place before deleting` | Eliminar, then `Apagar definitivamente <filename>`; `deleteActivityDocument` called with `('1', id)` only after the second click |
| `refuses an oversized file without sending it` | too-large text from `errors:attachments.too_large`; no call |
| `shows the server's message when replacing fails` | `replaceCurrentSituation` rejects with `ApiError('attachments.type_not_allowed', …)`; its message is shown |

In `FiscalProfileForm.test.tsx` (it holds the card's tests): `shows the documents card only once a profile exists`. With `common.not_found`, there is no heading `Declarações de atividade`; with a profile, there is.

Run: `pnpm --filter @ledger-hq/web test ActivityDocumentsCard FiscalProfileForm`
Expected: FAIL.

- [ ] **Step 2: Implement**

`ActivityDocumentsCard` is a `Card` titled `title`, with an "Adicionar" button whose dialog Task 6 fills. Render "Adicionar" disabled until then. Situação atual follows `currentSituation`. Histórico follows `activityHistory`. A start row shows `startedAt`, and a change row its `changedOn`, both through `formatDate`. File names wrap (`break-words`), never truncate. Deleting follows `ObligationAttachments`' in-place confirmation, including its focus handling. Mutations invalidate `activityDocumentsKey(clientId)`.

- [ ] **Step 3: Run the tests**

Run: `pnpm --filter @ledger-hq/web test && pnpm --filter @ledger-hq/web i18n:check && pnpm --filter @ledger-hq/web typecheck && pnpm --filter @ledger-hq/web lint`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add apps/web/src
git commit -m "feat: show and manage activity documents on the client page"
```

---

### Task 6: Add a document from the card

**Files:**
- Create: `apps/web/src/clients/AddActivityDocumentForm.tsx`
- Modify: `apps/web/src/clients/ActivityDocumentsCard.tsx` (enable "Adicionar", open the dialog)
- Test: `apps/web/src/clients/ActivityDocumentsCard.test.tsx`

**Interfaces:**
- Consumes: Task 5's API and keys; Task 4's `FilePicker`.
- Produces: `AddActivityDocumentForm({ clientId, canAddStart, onAdded }: { clientId: string; canAddStart: boolean; onAdded: () => void })`, rendered inside `Dialog.Content` with a `Dialog.Footer`, like `FiscalProfileForm`.

- [ ] **Step 1: Write the failing tests**

| Test name | Assertions |
|---|---|
| `adds a change dated today by default` | open Adicionar; `Tipo` is `CHANGE`; `Data da alteração` holds today and has `max` today; choose a file; Guardar calls `addActivityDocument('1', file, { kind: 'CHANGE', changedOn: today })`; the dialog closes |
| `adds a change with another past date` | type `2025-01-10`; the call carries `changedOn: '2025-01-10'` |
| `refuses an empty or future date without sending` | clear the date: `form.dateRequired` shown; type tomorrow: `errors:activity_documents.date_in_future` shown; no call either time |
| `offers the start only while there is none` | with a start, the `Tipo` select has no `START` option; without one it does, and choosing it hides the date and sends `{ kind: 'START' }` |
| `asks for a file` | Guardar with no file: `form.fileRequired`; no call |
| `keeps everything when the upload fails` | `addActivityDocument` rejects with `ApiError('common.offline', {}, 0)`: the dialog stays open, the server message shows, and the date and file name are kept |

Run: `pnpm --filter @ledger-hq/web test ActivityDocumentsCard`
Expected: the new tests FAIL.

- [ ] **Step 2: Implement**

Field validation happens on submit, in the form. The date input uses `max={today}` but does not rely on it: the keyboard can bypass it. `canAddStart` is true when the list holds no `START`.

- [ ] **Step 3: Run the tests**

Run: `pnpm --filter @ledger-hq/web test && pnpm --filter @ledger-hq/web typecheck && pnpm --filter @ledger-hq/web lint`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add apps/web/src
git commit -m "feat: add start and change declarations from the client page"
```

---

### Task 7: Attach the start document when creating the profile

**Files:**
- Create: `apps/web/src/clients/StartDocumentField.tsx`
- Modify: `apps/web/src/clients/FiscalProfileForm.tsx`, `FiscalProfileCard.tsx`
- Test: `apps/web/src/clients/FiscalProfileForm.test.tsx`

**Interfaces:**
- Consumes: `addActivityDocument`, `activityDocumentsKey` and the `activityDocuments.profile.*` keys (Task 5); `FilePicker` (Task 4).
- Produces: `StartDocumentField({ file, disabled, onChange }: { file: File | null; disabled: boolean; onChange: (file: File | null) => void })`

- [ ] **Step 1: Write the failing tests**

Make `addActivityDocument` in the file's `./activityDocumentsApi` mock a `vi.hoisted` spy. `pdf` is a small `File` named `inicio.pdf`.

| Test name | Assertions |
|---|---|
| `offers the start document only when creating` | `initial={null}`: `getByLabelText(/anexar declaração de início/i)` exists; with a profile it does not |
| `saves without uploading when no file was chosen` | upload not called; `onSaved` called |
| `saves the profile first, then uploads the start document` | pick, nothing sent yet; Guardar; `addActivityDocument` called with `('1', pdf, { kind: 'START' })` after `putFiscalProfile` (compare `mock.invocationCallOrder`); `onSaved` once |
| `clears the selection` | pick, `Retirar inicio.pdf da seleção`; name gone, focus on the file input; Guardar uploads nothing |
| `refuses an oversized file on selection` | too-large text; Guardar uploads nothing |
| `does not upload when the profile itself fails to save` | upload not called; file name still shown; `profile.notSaved` absent |

In `describe('FiscalProfileCard')`:

```ts
it('keeps the dialog and the file when the upload fails, and retries', async () => {
  getFiscalProfile.mockRejectedValue(new ApiError('common.not_found', {}, 404))
  putFiscalProfile.mockResolvedValue(profile)
  addActivityDocument
    .mockRejectedValueOnce(new ApiError('common.offline', {}, 0))
    .mockResolvedValueOnce(startDocument)
  renderCard()
  await userEvent.click(await screen.findByRole('button', { name: /^preencher$/i }))
  await userEvent.upload(screen.getByLabelText(/anexar declaração de início/i), pdf)
  await userEvent.click(screen.getByRole('button', { name: /^guardar$/i }))

  expect(await screen.findByText('O perfil foi guardado, mas o documento não.')).toBeInTheDocument()
  expect(screen.getByText('inicio.pdf')).toBeInTheDocument()
  // The card behind the dialog already shows the saved profile.
  expect(screen.queryByText(/ainda não há perfil fiscal/i)).not.toBeInTheDocument()

  await userEvent.click(screen.getByRole('button', { name: /^guardar$/i }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(addActivityDocument).toHaveBeenCalledTimes(2)
})

it('keeps the chosen file when the profile refetches behind the dialog', async () => {
  getFiscalProfile.mockRejectedValueOnce(new ApiError('common.not_found', {}, 404))
  getFiscalProfile.mockReturnValue(new Promise(() => undefined))
  renderCard()
  await userEvent.click(await screen.findByRole('button', { name: /^preencher$/i }))
  await userEvent.upload(screen.getByLabelText(/anexar declaração de início/i), pdf)

  act(() => {
    focusManager.setFocused(false)
    focusManager.setFocused(true)
  })
  await waitFor(() => expect(getFiscalProfile).toHaveBeenCalledTimes(2))
  expect(screen.getByText('inicio.pdf')).toBeInTheDocument()
})
```

Reset with `focusManager.setFocused(undefined)` in `afterEach`.

Run: `pnpm --filter @ledger-hq/web test FiscalProfileForm`
Expected: the new tests FAIL.

- [ ] **Step 2: Implement `StartDocumentField`**

A `role="group"` labelled by `profile.label`. It shows the chosen file's name with `profile.pending` and the clear button, a `FilePicker` with `inputLabel` `profile.attachNamed`, and `activityDocuments.hint`. The oversized state is local, shown with `errors:attachments.too_large` and `role="alert"`, and leaves an earlier selection alone. Clearing moves focus to the file input, because the clear button unmounts.

- [ ] **Step 3: Implement the save in `FiscalProfileForm`**

`const [creating] = useState(initial === null)`: decided once, at mount. Once the profile is saved, the card passes a non-null `initial`, and the picker must not disappear with the user's file. State: `file: File | null`, `uploadError: unknown`. Changing the file clears `uploadError`.

```ts
mutationFn: async (input: FiscalProfileInput): Promise<boolean> => {
  setUploadError(null)
  const saved = await putFiscalProfile(clientId, input)
  // Written, not refetched: if the upload fails for lack of network, a refetch
  // would fail too and replace the saved profile with an error.
  queryClient.setQueryData(['fiscal-profile', clientId], saved)
  void queryClient.invalidateQueries({ queryKey: ['obligations-preview', clientId] })
  if (file === null) return true
  try {
    await addActivityDocument(clientId, file, { kind: 'START' })
  } catch (error) {
    setUploadError(error)
    return false
  }
  void queryClient.invalidateQueries({ queryKey: activityDocumentsKey(clientId) })
  return true
},
onSuccess: async (complete) => {
  if (!complete) return
  await queryClient.invalidateQueries({ queryKey: ['fiscal-profile', clientId] })
  onSaved()
},
```

When `uploadError` is set, show a `Callout tone="danger" icon={CircleAlert} role="alert"` titled `profile.notSaved`. Its body is the reason (`translateErrorCode` with the `ApiError`'s code, else `common.unexpected`), then `profile.notSavedHint`. Do not nest `ErrorMessage`, which is an alert of its own. Disable the field while saving.

- [ ] **Step 4: Keep the form mounted in `FiscalProfileCard`**

Render `Dialog.Content` on `(editing || canEdit)`. `editing` only becomes true through a button that `canEdit` guards, so a profile that failed to load still offers no form. Comment the reason.

- [ ] **Step 5: Run the tests**

Run: `pnpm --filter @ledger-hq/web test && pnpm --filter @ledger-hq/web i18n:check && pnpm --filter @ledger-hq/web typecheck && pnpm --filter @ledger-hq/web lint`
Expected: PASS, including the older `shows the error and offers no form when the profile fails to load`.

- [ ] **Step 6: Commit**

```bash
git add apps/web/src
git commit -m "feat: attach the start declaration when creating a fiscal profile"
```

---

### Task 8: Keep downloads out of the browser cache, end to end

**Files:**
- Modify: `apps/web/vite.config.ts` (after the receipts rule, before the generic `NetworkFirst` one)
- Modify: `docs/security-model.md` (after the "Submission receipts stored on the server, in plaintext" bullet)
- Test: `apps/web/e2e/setup-and-clients.spec.ts`

- [ ] **Step 1: Write the end-to-end test**

`keeps a fiscal profile's activity documents, and keeps them out of the service-worker cache`. Follow the receipt test in `obligations.spec.ts`: the same sign-in, the same minimal PDF, the same `caches` inspection. Client: company `Padaria Central Declarações, Lda.`, NIF `507555589`, which no other spec uses.

1. Preencher; in the dialog, `getByLabel(/anexar declaração de início/i).setInputFiles(…)` named `Declaração de início.pdf`; Guardar; the dialog closes.
2. `page.reload()`. The card's current situation links `/transferir declaração de início\.pdf/i` and shows the `startServesAsCurrent` text.
3. Adicionar a change with the default date and `alteracao.pdf`. The current situation shows `Em falta`.
4. Attach `situacao.pdf` as the current situation; its link appears.
5. `page.request.get(href)` of that link gives 200, `application/pdf`, and a `content-disposition` with `filename*=UTF-8''situacao.pdf`.
6. Once the service worker controls the page, `fetch(href)` inside `page.evaluate` is ok, and no cached URL matches `/activity-documents\/[^/]+$/`.

- [ ] **Step 2: Run it and see the cache assertion fail**

Run: `pnpm build && pnpm --filter @ledger-hq/web test:e2e setup-and-clients`

Use the environment and migrated database the e2e step in `.github/workflows` uses (`DATABASE_URL`, `AUTH_SALT_SECRET`). The suite creates an account and clients, so point it at a disposable database.
Expected: FAIL only at step 6, with the document's URL in the cache.

- [ ] **Step 3: Add the rule**

```ts
{
  // Same reason and same ordering constraint as the receipts rule above.
  // The list route stays on NetworkFirst: names and dates are metadata of the kind already cached.
  urlPattern: ({ url, request }) =>
    /^\/api\/v1\/clients\/[^/]+\/fiscal-profile\/activity-documents\/[^/]+$/.test(url.pathname) &&
    request.method === 'GET',
  handler: 'NetworkOnly' as const,
},
```

Keep the expression inline: Workbox serialises these functions into the service worker, so a constant from outside would not exist there.

- [ ] **Step 4: Document the plaintext storage**

Add a bullet to `docs/security-model.md`. Activity documents are stored on the same volume, in plaintext like receipts, and are in the encrypted nightly backup. They may hold more personal data than a receipt (an address, an IBAN), and the production host has no disk encryption, so whoever takes the server can read them. A replaced or deleted document leaves the server at once but stays in earlier backups: 30 days locally, and offsite until removed by hand, because `docker/backup.sh` does not prune the remote.

- [ ] **Step 5: Run everything CI runs**

Run: `pnpm lint && pnpm typecheck && pnpm test && pnpm --filter @ledger-hq/web i18n:check && pnpm build && pnpm --filter @ledger-hq/api test:integration && pnpm --filter @ledger-hq/web test:e2e`
Expected: all PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/web docs/security-model.md
git commit -m "feat: never cache activity documents in the browser"
```
