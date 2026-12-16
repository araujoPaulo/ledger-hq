# Activity Declaration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Attach, replace and download one activity declaration document per client fiscal profile.

**Architecture:** A dedicated `ActivityDeclaration` table holds the metadata and the existing on-disk `FileStorageService` holds the bytes. The upload and download helpers the receipts already use move to a shared `files` module. The web dialog saves the profile first and uploads the document second, so a failed upload never loses the profile.

**Tech Stack:** NestJS + Prisma + Postgres (apps/api), zod (packages/domain), React 19 + TanStack Query v5 + Vitest/Testing Library (apps/web), Workbox, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-16-activity-declaration-design.md`

## Global Constraints

- Work on branch `feat/activity-declaration`, never `master`. Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Accepted files: `ACCEPTED_ATTACHMENT_TYPES` (PDF, PNG, JPEG, checked against leading bytes) and `MAX_ATTACHMENT_BYTES` (10 MiB). Reuse the `attachments.*` error codes; add no new ones.
- Receipts keep their behaviour, responses and paths on disk (`<ATTACHMENTS_DIR>/<ownerId>/<id>`).
- The API answers with error codes, never prose (ADR 0004).
- A failed upload never loses the profile; a failed replacement never loses the previous document.
- All interface text in both `pt` and `en`.
- `sha256` and the document's `id` never appear in a response.
- After changing `packages/domain`, run `pnpm --filter @ledger-hq/domain build`: the apps consume its `dist`. Integration tests need Docker running.

## Review Focus

1. The profile query refetches while the dialog is open on a client with no profile (on a phone, returning from the file picker triggers it). The query goes back to `pending`, which today unmounts the form. Typed values and the chosen file must survive. Test: Task 6, `keeps the chosen file when the profile refetches behind the dialog`.
2. The upload fails while *creating* a profile. The dialog must stay open with the file still selected, and the card behind must already show the saved profile. Test: Task 6, `keeps the dialog and the file when the upload fails, and retries`.
3. Download straight after a replacement. The URL is the same for both documents, so an HTTP cache could serve the old one. Test: Task 2, `replaces the document, removing the old file` (asserts `Cache-Control: no-store`).
4. A fiscal profile cached by the service worker before this release has no `activityDeclaration` field. The card must render without crashing. Test: Task 5, `shows no row when a cached profile predates the field`.
5. Editing only the profile after attaching a document must not put the document into the profile's audit diff. Test: Task 3, `keeps the document out of the profile's audit diff`.

---

### Task 1: Shared `files` module

A refactor with no behaviour change: the existing tests are the safety net.

**Files:**
- Move (`git mv`, with their tests) from `apps/api/src/attachments/` to `apps/api/src/files/`: `file-storage.service.ts`, `content-disposition.ts`, `multer-error.filter.ts`
- Create: `apps/api/src/files/accepted-file.ts`, `accepted-file.test.ts`, `single-file-upload.ts`, `send-download.ts`, `files.module.ts`
- Modify: `apps/api/src/attachments/attachments.{controller,service,module}.ts`, `attachments.service.test.ts`

**Interfaces:**
- Produces, all under `apps/api/src/files/`:
  - `FilesModule`: provides and exports `FileStorageService`
  - `FileStorageService`: same methods, first parameter renamed `obligationId` to `ownerId`
  - `sniffContentType(bytes: Buffer): AcceptedAttachmentType | null` and `assertAcceptable(declaredType: string, bytes: Buffer): AcceptedAttachmentType`, in `accepted-file.ts`, moved unchanged
  - `SINGLE_FILE_UPLOAD: NonNullable<Parameters<typeof FileInterceptor>[1]>`, in `single-file-upload.ts`: the options object now inline in `AttachmentsController.upload`, with its comments
  - `sendDownload(response: Response, file: { bytes: Buffer; filename: string; contentType: string }): void`, in `send-download.ts`: the status, header and `end` chain now in `AttachmentsController.download`
  - `MulterErrorFilter`, `contentDisposition`: unchanged

- [ ] **Step 1: Run the baseline**

Run: `pnpm --filter @ledger-hq/domain build && pnpm --filter @ledger-hq/api test`
Expected: PASS. Note the test count.

- [ ] **Step 2: Change the test that pins the new name, and see it fail**

In `file-storage.service.test.ts`, the traversal test expects the owner's error:

```ts
expect(() => storage.pathFor(bad, ATTACHMENT)).toThrow(/owner id/i)
```

Run: `pnpm --filter @ledger-hq/api test file-storage`
Expected: FAIL, message still says "obligation id is not a uuid".

- [ ] **Step 3: Move and extract**

Make the moves and extractions listed above. `pathFor` throws `owner id is not a uuid: …`. Move the `sniffContentType` and `assertAcceptable` describes from `attachments.service.test.ts` to `accepted-file.test.ts`. `AttachmentsModule` imports `FilesModule` and stops providing `FileStorageService`. Reword comments in the moved files that speak only of obligations or receipts.

- [ ] **Step 4: Verify nothing changed for receipts**

Run: `pnpm --filter @ledger-hq/api test && pnpm --filter @ledger-hq/api typecheck && pnpm --filter @ledger-hq/api lint && pnpm --filter @ledger-hq/api test:integration attachments`
Expected: all PASS, same unit test count as Step 1.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src
git commit -m "refactor: share file storage and upload helpers in a files module"
```

---

### Task 2: Store, replace and download the document

**Files:**
- Modify: `apps/api/prisma/schema.prisma` (new model; `activityDeclaration ActivityDeclaration?` on `FiscalProfile`)
- Create: `apps/api/prisma/migrations/20261216120000_activity_declaration/migration.sql`
- Modify: `packages/domain/src/schemas/attachments.ts`, `attachments.test.ts`
- Create: `apps/api/src/fiscal-profiles/activity-declaration.{service,controller}.ts`, `activity-declaration.service.test.ts`
- Modify: `apps/api/src/fiscal-profiles/fiscal-profiles.module.ts` (import `FilesModule`; register both)
- Modify: `docs/operations.md` (reconciliation, about lines 261-289; storage table, line 334)
- Test: `apps/api/test/activity-declaration.integration.test.ts`

**Interfaces:**
- Consumes: everything Task 1 produces; `AuditService.record`.
- Produces:
  - `clientParamsSchema = z.object({ clientId: uuidSchema }).strict()` and `type ClientParams`, from `@ledger-hq/domain`
  - in `activity-declaration.service.ts`: `type ActivityDeclarationResponse = { filename: string; contentType: string; sizeBytes: number; uploadedAt: string }`; `toActivityDeclarationResponse(row: ActivityDeclaration): ActivityDeclarationResponse`; class `ActivityDeclarationService(prisma, storage, audit)` with `put(clientId: string, file: { originalname: string; mimetype: string; buffer: Buffer }): Promise<ActivityDeclarationResponse>` and `download(clientId: string): Promise<{ bytes: Buffer; filename: string; contentType: string }>`
  - `PUT` and `GET /api/v1/clients/:clientId/fiscal-profile/activity-declaration`

- [ ] **Step 1: Add the model, the migration and the params schema**

Model exactly as in the spec, section 4. Migration:

```sql
-- CreateTable
CREATE TABLE "ActivityDeclaration" (
    "id" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "filename" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "uploadedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ActivityDeclaration_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ActivityDeclaration_clientId_key" ON "ActivityDeclaration"("clientId");

-- AddForeignKey
ALTER TABLE "ActivityDeclaration" ADD CONSTRAINT "ActivityDeclaration_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "FiscalProfile"("clientId") ON DELETE CASCADE ON UPDATE CASCADE;
```

Add to `attachments.test.ts` in the domain package: `clientParamsSchema` accepts a uuid, and rejects `'..'` and an extra key.

Run: `pnpm --filter @ledger-hq/domain test && pnpm --filter @ledger-hq/domain build && pnpm --filter @ledger-hq/api generate`
Expected: PASS, and the Prisma client is generated.

- [ ] **Step 2: Write the failing unit tests**

`activity-declaration.service.test.ts`, with in-memory fakes in the style of `attachments.service.test.ts`. `OLD` is the existing row's id.

```ts
it('keeps the previous file when pointing the row at the new one fails', async () => {
  const { service, storage } = fakes({ existing: OLD, upsertFails: true })
  await expect(service.put(CLIENT, pdf)).rejects.toThrow()
  expect(storage.remove).not.toHaveBeenCalled()
})

it('never touches the row when writing the file fails', async () => {
  const { service, prisma, storage } = fakes({ existing: OLD, writeFails: true })
  await expect(service.put(CLIENT, pdf)).rejects.toThrow()
  expect(prisma.activityDeclaration.upsert).not.toHaveBeenCalled()
  expect(storage.remove).not.toHaveBeenCalled()
})

it('reports success and logs when only the old file cannot be removed', async () => {
  const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
  const { service, storage, audit } = fakes({ existing: OLD, removeFails: true })
  await expect(service.put(CLIENT, pdf)).resolves.toMatchObject({ filename: 'declaracao.pdf' })
  expect(storage.remove).toHaveBeenCalledWith(CLIENT, OLD)
  expect(error).toHaveBeenCalledOnce()
  expect(audit.record).toHaveBeenCalledOnce()
})
```

- [ ] **Step 3: Write the failing integration tests**

`activity-declaration.integration.test.ts`, using the setup of `attachments.integration.test.ts`. Helpers: `aProfile()` creates a client and its fiscal profile through Prisma and returns `clientId`; `put(clientId, bytes, filename, contentType)`; `get(clientId)` with the same buffering parser. `PDF` and `PDF_2` are different bytes that both start with `%PDF-`.

| Test name | Assertions |
|---|---|
| `attaches and round-trips the exact bytes` | PUT 200; body equals exactly `{ filename, contentType, sizeBytes, uploadedAt: expect.any(String) }`; GET 200 and body equals `PDF` |
| `keeps an accented filename` | upload `Declaração de início.pdf`; `content-disposition` starts with `attachment;` and contains `filename*=UTF-8''Declara%C3%A7%C3%A3o%20de%20in%C3%ADcio.pdf` |
| `replaces the document, removing the old file` | PUT `PDF`, then PUT `PDF_2`; `activityDeclaration.count()` is 1; `readdir(join(ATTACHMENTS_DIR, clientId))` equals `[row.id]`; GET returns `PDF_2` and the new filename, with header `cache-control: no-store`; `uploadedAt` is not earlier than the first |
| `keeps the previous document when the replacement is refused` | PUT `PDF`, then PUT PNG bytes declared as PDF gives 415 `attachments.type_not_allowed`; GET still returns `PDF` |
| `refuses a document for a client with no fiscal profile` | client only; PUT 404 `common.not_found`; no row; no directory for that client |
| `answers 404 when there is no document` | GET 404 `common.not_found` |
| `answers 410 when the file is missing` | delete the file from disk; GET 410 `attachments.file_missing` |
| `refuses a file over the limit` | 413 `attachments.too_large`; no row |
| `refuses a body with no file` | `.field('notAFile', 'x')`; 422 `common.validation_failed` |
| `refuses both routes without a session` | PUT (with the CSRF header) and GET give 401 `auth.session_expired` |
| `audits attaching and replacing` | two events for `entityType: 'FiscalProfile'`, `entityId: clientId`, in order: `fiscal_profile.activity_declaration_attached` with metadata `{ filename: 'a.pdf' }`, and `fiscal_profile.activity_declaration_replaced` with `{ filename: 'b.pdf', previousFilename: 'a.pdf' }` |

Run: `pnpm --filter @ledger-hq/api test activity-declaration; pnpm --filter @ledger-hq/api test:integration activity-declaration`
Expected: both FAIL, module and routes do not exist.

- [ ] **Step 4: Implement the service**

`put`, in this order:
1. `fiscalProfile.findUnique({ where: { clientId }, include: { activityDeclaration: true } })`; none gives `AppError('common.not_found', {}, 404)`.
2. `assertAcceptable`.
3. `storage.write(profile.clientId, id, buffer)` with a fresh `uuidv7()`. Use `profile.clientId` from the row, not the URL's: zod accepts an uppercase uuid and `pathFor` does not.
4. `activityDeclaration.upsert` on `clientId`. `update` sets every field, including `id` and `uploadedAt: new Date()`: the column default only applies on insert.
5. If there was a previous row, `storage.remove` its file inside `try`/`catch`, logging with `Logger.error` and continuing.
6. `audit.record` with the actions and metadata in the table above.

`download`: no row gives 404 `common.not_found`; a row without its file gives `AppError('attachments.file_missing', { attachmentId: row.id }, 410)`.

- [ ] **Step 5: Implement the controller**

`@Controller('clients/:clientId/fiscal-profile/activity-declaration')` with `SessionGuard`, `MulterErrorFilter`, and `ZodValidationPipe(clientParamsSchema)` on `@Param()`. `PUT` uses `FileInterceptor('file', SINGLE_FILE_UPLOAD)` and throws `AppError('common.validation_failed', {}, 422)` when `file` is undefined. `GET` sets `Cache-Control: no-store`, then calls `sendDownload`. Comment why: unlike a receipt's, this URL stays the same when the document changes.

- [ ] **Step 6: Run the tests**

Run: `pnpm --filter @ledger-hq/api test && pnpm --filter @ledger-hq/api test:integration && pnpm --filter @ledger-hq/api typecheck && pnpm --filter @ledger-hq/api lint`
Expected: all PASS.

- [ ] **Step 7: Fix the restore runbook**

In `docs/operations.md`, replace the reconciliation query:

```bash
docker compose exec -T postgres psql -U "${POSTGRES_USER}" -d restore_drill -At \
  -c 'SELECT "obligationId" || $$/$$ || id FROM "ObligationAttachment"
      UNION ALL
      SELECT "clientId" || $$/$$ || id FROM "ActivityDeclaration"' | sort > /tmp/rows.txt
```

Add "or a replaced declaration whose old file could not be removed" to the "On disk, not in the database" causes, say "document" where the note on missing files says "receipt", and rename the storage table's row to "Obligation attachments and activity declarations".

Check the query against a real database. Attach nothing; it only has to parse and run:

Run: `docker compose up -d --wait postgres && pnpm --filter @ledger-hq/api exec prisma migrate deploy`, then the query above with `-d "${POSTGRES_DB}"`.
Expected: exits 0. If `prisma migrate deploy` would touch a database holding data you did not create, stop and ask first.

- [ ] **Step 8: Commit**

```bash
git add packages/domain/src apps/api docs/operations.md
git commit -m "feat: store one activity declaration per fiscal profile"
```

---

### Task 3: Fiscal profile responses carry the document's metadata

**Files:**
- Modify: `apps/api/src/fiscal-profiles/fiscal-profiles.{service,controller}.ts`
- Test: `apps/api/test/fiscal-profiles.integration.test.ts`

**Interfaces:**
- Consumes: `ActivityDeclarationResponse`, `toActivityDeclarationResponse` (Task 2).
- Produces: `GET` and `PUT …/fiscal-profile` responses gain `activityDeclaration: ActivityDeclarationResponse | null`. Service methods `get` and `upsert` return `FiscalProfile & { activityDeclaration: ActivityDeclaration | null }`.

- [ ] **Step 1: Write the failing tests**

```ts
it('answers activityDeclaration null when there is no document', …)
// PUT and GET bodies both have activityDeclaration === null

it('answers the document metadata, and nothing internal', …)
// after attaching 'declaracao.pdf': GET, and a second profile PUT, both have
// activityDeclaration toEqual { filename: 'declaracao.pdf', contentType: 'application/pdf',
//   sizeBytes: PDF.length, uploadedAt: expect.any(String) }

it("keeps the document out of the profile's audit diff", …)
// create the profile, attach, then PUT with vatRegime MONTHLY. The last event is
// 'fiscal_profile.changed' with metadata toEqual
// { changed: { vatRegime: { from: 'QUARTERLY', to: 'MONTHLY' } } }
```

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @ledger-hq/api test:integration fiscal-profiles`
Expected: the first two FAIL, `activityDeclaration` is undefined. The third passes already; it guards Step 3.

- [ ] **Step 3: Implement**

`include: { activityDeclaration: true }` on the `get` query and on the `upsert`. Both `diff()` and `toResponse` walk every key they are given, so separate the relation from the profile before calling `diff`, and map it explicitly in `toResponse`.

- [ ] **Step 4: Run the tests**

Run: `pnpm --filter @ledger-hq/api test:integration && pnpm --filter @ledger-hq/api typecheck && pnpm --filter @ledger-hq/api lint`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api
git commit -m "feat: include the activity declaration in fiscal profile responses"
```

---

### Task 4: Web upload building blocks

**Files:**
- Modify: `apps/web/src/api/upload.ts`, `upload.test.ts`
- Create: `apps/web/src/ui/FilePicker.tsx`, `FilePicker.test.tsx`; export from `ui/index.ts`
- Modify: `apps/web/src/obligations/ObligationAttachments.tsx` (use `FilePicker`)

**Interfaces:**
- Produces:
  - `apiUpload<T>(path: string, file: File, method: 'POST' | 'PUT' = 'POST'): Promise<T>`. Replaces the third parameter `field`, which no caller passes; the field name stays `file`.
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

```ts
// upload.test.ts
it('sends a PUT when asked to', async () => {
  const fetchMock = stubFetch({ ok: true, status: 200, json: async () => ({}) })
  await apiUpload('/clients/c1/fiscal-profile/activity-declaration', file, 'PUT')
  expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('PUT')
})
```

`FilePicker.test.tsx`:
- `hands over the chosen file`: `onPick` called with the file.
- `hands over the same file when it is chosen twice`: upload the same file twice; `onPick` called twice, and the input's `value` is `''` after each.
- `refuses a file over the limit`: `maxBytes={3}`, 4-byte file; `onTooLarge` called once, `onPick` never.
- `uses inputLabel as the accessible name`: `getByLabelText('Anexar declaração')` finds the input while the visible text is `Anexar`.
- `disables the input while loading`: `isLoading` makes the input disabled.

Run: `pnpm --filter @ledger-hq/web test upload FilePicker`
Expected: FAIL.

- [ ] **Step 2: Implement**

`FilePicker` is the label-dressed-as-button block at the end of `ObligationAttachments.tsx`, moved with its classes, icons and comments. It clears the input's value after every change, so choosing the same file again always fires. `ObligationAttachments` passes `accept={ACCEPTED_ATTACHMENT_TYPES.join(',')}`, `maxBytes={MAX_ATTACHMENT_BYTES}`, and its existing `inputRef`, and drops the clearing from `upload.onSuccess`.

- [ ] **Step 3: Run the tests**

Run: `pnpm --filter @ledger-hq/web test && pnpm --filter @ledger-hq/web typecheck && pnpm --filter @ledger-hq/web lint`
Expected: PASS, with `ObligationAttachments.test.tsx` unmodified.

- [ ] **Step 4: Commit**

```bash
git add apps/web/src
git commit -m "refactor: extract the file picker and let uploads use PUT"
```

---

### Task 5: Download from the fiscal profile card

**Files:**
- Modify: `apps/web/src/clients/api.ts`, `FiscalProfileCard.tsx`
- Modify: `apps/web/src/i18n/locales/{pt,en}/clients.json`
- Test: `apps/web/src/clients/FiscalProfileForm.test.tsx` (it holds the card's tests too)

**Interfaces:**
- Consumes: `apiUpload` with `'PUT'` (Task 4); the response shape (Task 3).
- Produces, in `clients/api.ts`:
  - `type ActivityDeclaration = { filename: string; contentType: string; sizeBytes: number; uploadedAt: string }`
  - `FiscalProfileResponse` gains `activityDeclaration: ActivityDeclaration | null`
  - `uploadActivityDeclaration(clientId: string, file: File): Promise<ActivityDeclaration>`
  - `activityDeclarationUrl(clientId: string): string`, returning `/api/v1/clients/${clientId}/fiscal-profile/activity-declaration`
- Produces these keys under `profile.declaration` in `clients.json`, some used only by Task 6:

| Key | pt | en |
|---|---|---|
| `label` | Declaração de início de atividade | Declaration of start of activity |
| `download` | Transferir {{filename}} | Download {{filename}} |
| `attach` | Anexar | Attach |
| `attachNamed` | Anexar declaração de início de atividade | Attach declaration of start of activity |
| `replace` | Substituir | Replace |
| `replaceNamed` | Substituir declaração de início de atividade | Replace declaration of start of activity |
| `pending` | Por guardar | Not saved yet |
| `clear` | Retirar | Remove |
| `clearNamed` | Retirar {{filename}} da seleção | Remove {{filename}} from the selection |
| `hint` | Opcional. PDF, PNG ou JPEG, até 10 MiB. | Optional. PDF, PNG or JPEG, up to 10 MiB. |
| `notSaved` | O perfil foi guardado, mas o documento não. | The profile was saved, but the document was not. |
| `notSavedHint` | Guarda outra vez para repetir o envio, ou retira o ficheiro. | Save again to retry the upload, or remove the file. |

- [ ] **Step 1: Write the failing tests**

Add `uploadActivityDeclaration` and `activityDeclarationUrl: (id: string) => `/api/v1/clients/${id}/fiscal-profile/activity-declaration`` to the file's `vi.mock('./api')`, and `activityDeclaration: null` to its `profile` fixture. In `describe('FiscalProfileCard')`:

```ts
const declaration = { filename: 'Declaração de início.pdf', contentType: 'application/pdf', sizeBytes: 34567, uploadedAt: '2026-12-16T10:00:00.000Z' }

it('links to the document when there is one', async () => {
  getFiscalProfile.mockResolvedValue({ ...profile, activityDeclaration: declaration })
  renderCard()
  const link = await screen.findByRole('link', { name: 'Transferir Declaração de início.pdf' })
  expect(link).toHaveAttribute('href', '/api/v1/clients/1/fiscal-profile/activity-declaration')
  expect(link).toHaveAttribute('download', 'Declaração de início.pdf')
})

it('shows no row for the document when there is none', async () => {
  getFiscalProfile.mockResolvedValue(profile)
  renderCard()
  await screen.findByText('Mensal')
  expect(screen.queryByText('Declaração de início de atividade')).not.toBeInTheDocument()
})

it('shows no row when a cached profile predates the field', async () => {
  const { activityDeclaration: _, ...older } = profile
  getFiscalProfile.mockResolvedValue(older)
  renderCard()
  expect(await screen.findByText('Mensal')).toBeInTheDocument()
  expect(screen.queryByText('Declaração de início de atividade')).not.toBeInTheDocument()
})
```

Run: `pnpm --filter @ledger-hq/web test FiscalProfileForm`
Expected: the first FAILS, no such link.

- [ ] **Step 2: Implement**

A `DataList.Row wrap` after the dates, holding an `<a href download>` styled like the link in `ObligationAttachments` (`break-words`, full name visible). Render it on truthiness, not `!== null`, and comment why: the service worker can serve a profile cached before the field existed.

- [ ] **Step 3: Run the tests**

Run: `pnpm --filter @ledger-hq/web test && pnpm --filter @ledger-hq/web i18n:check && pnpm --filter @ledger-hq/web typecheck && pnpm --filter @ledger-hq/web lint`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add apps/web/src
git commit -m "feat: download the activity declaration from the client page"
```

---

### Task 6: Attach and replace in the dialog

**Files:**
- Create: `apps/web/src/clients/ActivityDeclarationField.tsx`
- Modify: `apps/web/src/clients/FiscalProfileForm.tsx`, `FiscalProfileCard.tsx`
- Test: `apps/web/src/clients/FiscalProfileForm.test.tsx`

**Interfaces:**
- Consumes: `FilePicker` (Task 4); `uploadActivityDeclaration`, `ActivityDeclaration` and the locale keys (Task 5).
- Produces: `ActivityDeclarationField({ current, file, disabled, onChange }: { current: ActivityDeclaration | null; file: File | null; disabled: boolean; onChange: (file: File | null) => void })`

- [ ] **Step 1: Write the failing tests**

`pdf` is a small `File` named `declaracao.pdf`. Give `renderForm` an optional `initial`.

| Test name | Assertions |
|---|---|
| `saves without uploading when no file was chosen` | Guardar; `putFiscalProfile` called, `uploadActivityDeclaration` not, `onSaved` called |
| `saves the profile first, then uploads the chosen file` | pick, then nothing sent yet; Guardar; upload called with `('1', pdf)`; `putFiscalProfile.mock.invocationCallOrder[0]` is less than the upload's; `onSaved` called once |
| `offers Replace when there is a document` | `initial` with a declaration: its filename is shown, `getByLabelText(/substituir declaração/i)` exists, `queryByLabelText(/anexar declaração/i)` does not |
| `clears the selection` | pick, click `Retirar declaracao.pdf da seleção`; filename gone, focus on the file input; Guardar does not upload |
| `refuses an oversized file on selection` | `MAX_ATTACHMENT_BYTES + 1` bytes: text `/excede o limite/i`; Guardar does not upload |
| `does not upload when the profile itself fails to save` | `putFiscalProfile` rejects; upload not called; filename still shown; `notSaved` text absent |

In `describe('FiscalProfileCard')`:

```ts
it('keeps the dialog and the file when the upload fails, and retries', async () => {
  getFiscalProfile.mockRejectedValue(new ApiError('common.not_found', {}, 404))
  putFiscalProfile.mockResolvedValue(profile)
  uploadActivityDeclaration
    .mockRejectedValueOnce(new ApiError('common.offline', {}, 0))
    .mockResolvedValueOnce(declaration)
  renderCard()
  await userEvent.click(await screen.findByRole('button', { name: /^preencher$/i }))
  await userEvent.upload(screen.getByLabelText(/anexar declaração/i), pdf)
  await userEvent.click(screen.getByRole('button', { name: /^guardar$/i }))

  expect(await screen.findByText('O perfil foi guardado, mas o documento não.')).toBeInTheDocument()
  expect(screen.getByText('declaracao.pdf')).toBeInTheDocument()
  // The card behind the dialog already shows the saved profile.
  expect(screen.queryByText(/ainda não há perfil fiscal/i)).not.toBeInTheDocument()

  await userEvent.click(screen.getByRole('button', { name: /^guardar$/i }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(uploadActivityDeclaration).toHaveBeenCalledTimes(2)
})

it('keeps the chosen file when the profile refetches behind the dialog', async () => {
  getFiscalProfile.mockRejectedValueOnce(new ApiError('common.not_found', {}, 404))
  getFiscalProfile.mockReturnValue(new Promise(() => undefined))
  renderCard()
  await userEvent.click(await screen.findByRole('button', { name: /^preencher$/i }))
  await userEvent.upload(screen.getByLabelText(/anexar declaração/i), pdf)

  act(() => {
    focusManager.setFocused(false)
    focusManager.setFocused(true)
  })
  await waitFor(() => expect(getFiscalProfile).toHaveBeenCalledTimes(2))
  expect(screen.getByText('declaracao.pdf')).toBeInTheDocument()
})
```

Reset `focusManager.setFocused(undefined)` in `afterEach`.

Run: `pnpm --filter @ledger-hq/web test FiscalProfileForm`
Expected: the new tests FAIL.

- [ ] **Step 2: Implement `ActivityDeclarationField`**

A `role="group"` labelled by `declaration.label`. It shows the chosen file's name with `declaration.pending` and the clear button, or else the current document's name. Below it are the `FilePicker` (attach or replace, by whether `current` exists) and the hint. The oversized state is local, shown with `errors:attachments.too_large` and `role="alert"`, and leaves any earlier selection alone. Clearing moves focus to the file input, because the clear button unmounts.

- [ ] **Step 3: Implement the save in `FiscalProfileForm`**

State: `file: File | null`, `uploadError: unknown` (null when none). Changing the file clears `uploadError`. Read the current document as `initial?.activityDeclaration ?? null`. The mutation resolves to whether everything was saved:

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
    await uploadActivityDeclaration(clientId, file)
    return true
  } catch (error) {
    setUploadError(error)
    return false
  }
},
onSuccess: async (complete) => {
  if (!complete) return
  await queryClient.invalidateQueries({ queryKey: ['fiscal-profile', clientId] })
  onSaved()
},
```

When `uploadError` is set, show a `Callout tone="danger" icon={CircleAlert} role="alert"` titled `declaration.notSaved`, whose body is the reason (`translateErrorCode` with the `ApiError`'s code, else `common.unexpected`) followed by `declaration.notSavedHint`. Do not nest `ErrorMessage`: it is an alert of its own. Disable the field while the mutation is pending.

- [ ] **Step 4: Keep the form mounted in `FiscalProfileCard`**

Render `Dialog.Content` on `(editing || canEdit)`. `editing` only becomes true through a button that `canEdit` guards, so a profile that failed to load still offers no form. Comment the reason: an error-state query with no data goes back to `pending` on refetch.

- [ ] **Step 5: Run the tests**

Run: `pnpm --filter @ledger-hq/web test && pnpm --filter @ledger-hq/web i18n:check && pnpm --filter @ledger-hq/web typecheck && pnpm --filter @ledger-hq/web lint`
Expected: PASS, including the older `shows the error and offers no form when the profile fails to load`.

- [ ] **Step 6: Commit**

```bash
git add apps/web/src
git commit -m "feat: attach or replace the activity declaration in the fiscal profile dialog"
```

---

### Task 7: Keep it out of the browser cache, end to end

**Files:**
- Modify: `apps/web/vite.config.ts` (after the obligation attachments rule, before the generic `NetworkFirst` one)
- Modify: `docs/security-model.md` (after the "Submission receipts stored on the server, in plaintext" bullet)
- Test: `apps/web/e2e/setup-and-clients.spec.ts`

**Interfaces:**
- Consumes: the whole feature.

- [ ] **Step 1: Write the end-to-end test**

`attaches an activity declaration to a new fiscal profile, downloads it, and keeps it out of the service-worker cache`. Follow the receipt test in `obligations.spec.ts`: same sign-in, same minimal PDF, same `caches` inspection. Client: company `Padaria Central Declaração, Lda.`, NIF `507555589`, which no other spec uses.

1. Preencher; in the dialog, `getByLabel(/anexar declaração/i).setInputFiles(…)` with name `Declaração de início.pdf`; Guardar; the dialog closes.
2. `page.reload()`; the link `/transferir declaração de início\.pdf/i` is visible.
3. `page.request.get(href)` gives 200, `application/pdf`, and `filename*=UTF-8''Declara%C3%A7%C3%A3o%20de%20in%C3%ADcio.pdf`.
4. Once the service worker controls the page, `fetch(href)` inside `page.evaluate` is ok; then no cached URL ends in `/activity-declaration`.

- [ ] **Step 2: Run it and see the cache assertion fail**

Run: `pnpm build && pnpm --filter @ledger-hq/web test:e2e setup-and-clients`

The API needs the environment and migrated database that `.github/workflows` sets up for its e2e step; use the same values. The suite creates an account and clients, so point it at a disposable database, not one with real data.
Expected: FAIL only at step 4 of the test, with the document's URL in the cache.

- [ ] **Step 3: Add the rule**

```ts
{
  // Same reason and same ordering constraint as the receipts rule above.
  urlPattern: ({ url, request }) =>
    /^\/api\/v1\/clients\/[^/]+\/fiscal-profile\/activity-declaration$/.test(url.pathname) && request.method === 'GET',
  handler: 'NetworkOnly' as const,
},
```

Keep the expression inline: Workbox serialises these functions into the service worker, so a constant from outside would not exist there.

- [ ] **Step 4: Document the plaintext storage**

Add a bullet to `docs/security-model.md`: activity declarations are stored on the same volume, in plaintext like receipts, and are in the encrypted nightly backup. They may hold more personal data than a receipt (an address, an IBAN), and the production host has no disk encryption, so theft of the server exposes them. A replaced document leaves the server at once but stays in earlier backups: 30 days locally, and offsite until removed by hand, because `docker/backup.sh` does not prune the remote.

- [ ] **Step 5: Run everything CI runs**

Run: `pnpm lint && pnpm typecheck && pnpm test && pnpm --filter @ledger-hq/web i18n:check && pnpm build && pnpm --filter @ledger-hq/api test:integration && pnpm --filter @ledger-hq/web test:e2e`
Expected: all PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/web docs/security-model.md
git commit -m "feat: never cache the activity declaration in the browser"
```
