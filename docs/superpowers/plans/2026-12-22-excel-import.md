# Excel Import Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Create many clients (with fiscal profiles) and many credentials from Excel files in a format the app defines.

**Architecture:** The browser reads the file, checks every row with the existing domain schemas and shows a preview. Valid rows are sent one at a time: clients to a new `POST /clients/import`, which creates client, profile and audit event in one transaction; credentials, encrypted in the browser, to the existing `POST /credentials`. Tasks 1–6 deliver clients, 7–8 credentials.

**Tech Stack:** ExcelJS 4.4.0 (new, web only), React 19, TanStack Query and Router, Zod 4, NestJS 12, Prisma 7, Vitest, Playwright.

**Spec:** [docs/superpowers/specs/2026-12-22-excel-import-design.md](../specs/2026-12-22-excel-import-design.md)

## Global Constraints

- Work on branch `feat/excel-import`. Never commit on `master`.
- ExcelJS is pinned to exactly `4.4.0`, in `apps/web` only, and reached only through dynamic `import('exceljs')`. Type-only imports are fine.
- The content policy in `docker/app.caddy` is not loosened.
- `.xlsx` only, at most 5 MiB and 1000 filled rows.
- Template headers, values and instructions are always in Portuguese. Interface text exists in `pt` and `en`; `i18n:check` enforces it.
- No password, TOTP secret or parsed credential reaches a request, log, error message, query cache or browser storage in plain text.
- The import only creates. It never edits an existing record.
- No database migration.

## Review Focus

1. **Formatted but empty rows.** The template formats 1000 rows and users clear cells instead of deleting rows. Such rows are blank, not "required" errors. (Task 1)
2. **Spaces in pasted identifiers**, including non-breaking ones: `501 442 600` is a valid NIF. (Task 4)
3. **A password Excel turned into a date**, such as `12-05-2020`. The original text is gone, so the row is an error, not a wrong password saved. (Task 7)
4. **A double click on "Importar"** starts one import, not two. (Task 6)
5. **One row makes the server fail with a 500.** That row is reported and the rest continue. (Task 5)

## File Structure

| File | Responsibility |
|---|---|
| `packages/domain/src/schemas/client-import.ts` | body of `POST /clients/import` |
| `apps/api/src/client-import/` | module, controller, service of that route |
| `apps/web/src/import/sheet.ts` | column and cell types; reads a workbook into typed cells |
| `apps/web/src/import/template.ts` | writes a template from the same column definitions |
| `apps/web/src/import/rows.ts` | row and issue types; helpers that turn cells into values |
| `apps/web/src/import/runImport.ts` | sends rows in order and records each outcome |
| `apps/web/src/import/ImportPanel.tsx` | shared steps: download, choose, preview, progress, result |
| `apps/web/src/clients/clientImport.ts`, `ClientImportPage.tsx` | clients columns, row rules, page |
| `apps/web/src/vault/credentialImport.ts`, `CredentialImportPage.tsx` | credentials columns, row rules, page |

---

### Task 1: Read a workbook

**Files:**
- Modify: `apps/web/package.json`, `apps/web/vite.config.ts`
- Create: `apps/web/src/import/sheet.ts`
- Test: `apps/web/src/import/sheet.test.ts`

**Interfaces (produces):**

```ts
export type ColumnSpec<K extends string> = {
  key: K
  header: string                                   // without the `*`
  requirement: 'required' | 'conditional' | 'optional'
  format: 'text' | 'date'
  options?: readonly string[]                      // drop-down values
  note: string                                     // when it is required, what it accepts
}
export type SheetSpec<K extends string> = { sheetName: string; columns: readonly ColumnSpec<K>[] }

export type Cell =
  | { kind: 'text'; text: string }                 // untrimmed
  | { kind: 'number'; value: number }
  | { kind: 'date'; iso: string }                  // YYYY-MM-DD
  | { kind: 'error' }
export type SheetRow<K extends string> = { rowNumber: number; cells: Partial<Record<K, Cell>> }

export type FileProblem =
  | { code: 'not_xlsx' } | { code: 'sheet_missing'; sheet: string }
  | { code: 'column_missing' | 'column_repeated'; header: string }
  | { code: 'too_many_rows' } | { code: 'no_rows' }
export type ReadResult<K extends string> =
  | { ok: true; rows: SheetRow<K>[]; unknownHeaders: string[] }
  | { ok: false; problem: FileProblem }

export const MAX_IMPORT_BYTES = 5 * 1024 * 1024
export const MAX_IMPORT_ROWS = 1000
export function readSheet<K extends string>(data: ArrayBuffer, spec: SheetSpec<K>): Promise<ReadResult<K>>
```

- [ ] **Step 1: Serve the preview under the production policy**

Run `pnpm --filter @ledger-hq/web add --save-exact exceljs@4.4.0`. In `vite.config.ts`, read the `Content-Security-Policy` value out of `../../docker/app.caddy` (throw if it is not found) and set it in `preview.headers`. Every e2e test now runs under the real policy, with one source for it.

- [ ] **Step 2: Prove ExcelJS works under it, before anything else**

Temporarily add to `src/main.tsx`: `Object.assign(window, { loadExcel: () => import('exceljs') })`. Run `pnpm build`, then `pnpm --filter @ledger-hq/web preview --port 4173`. With a throwaway Playwright script in the scratchpad, call `loadExcel()` in the page, write a workbook with a cell note, a fill and a list validation, load it back and read a cell. Listen for `securitypolicyviolation` events and console errors.

Expected: the cell reads back and there are no violations. Remove the temporary line. **If it fails, stop and tell the user**: the library changes, not the policy.

- [ ] **Step 3: Run the existing e2e suite under the policy**

Run: `pnpm --filter @ledger-hq/web test:e2e` with the environment in `.github/workflows` and a **disposable** database.
Expected: PASS. A failure here is a real production problem; report it.

- [ ] **Step 4: Write the failing reader tests**

Build workbooks in the test with ExcelJS. Spec used: sheet `Dados`; columns `name` ("Nome", required, text), `taxId` ("NIF", required, text), `born` ("Data", optional, date).

```ts
it('finds columns by header whatever their order, case, asterisk and spaces')
// headers: ' data ', 'nif *', 'NOME' → cells keyed name, taxId, born
it('keeps Excel row numbers and skips blank rows')
// rows 2 and 5 filled → rowNumbers [2, 5]
it('treats formatted cells, empty strings and spaces only as blank')
// 1000 formatted rows, one filled; a row of '' and '  ' → 1 row
it('reads text untrimmed, numbers, and dates without shifting the day')
// ' a ' → {kind:'text',text:' a '}; 501442600 → number; Date.UTC(1980,0,1) → iso '1980-01-01'
it('reads the result of a formula, and the visible text of rich text and links')
it('reads an Excel error as an error cell')          // {error:'#N/A'} → {kind:'error'}
it('reports unknown headers and ignores their cells') // unknownHeaders: ['Extra']
it('refuses a missing sheet, a missing column and a repeated column, naming each')
it('refuses 1001 filled rows and accepts 1000')
it('refuses a file with no filled rows')             // no_rows
it('refuses bytes that are not a workbook')          // not_xlsx
```

Run the date test a second time with `process.env.TZ = 'America/New_York'`.

- [ ] **Step 5: Run and see them fail**

Run: `pnpm --filter @ledger-hq/web test sheet`
Expected: FAIL, `./sheet` not found.

- [ ] **Step 6: Implement `readSheet`**

Look the sheet up by name, never by position. Use UTC getters for dates. A boolean cell becomes text. A formula with no stored result is an error cell. An otherwise blank row holding only cells of unknown columns is blank.

- [ ] **Step 7: Run and see them pass, then commit**

Run: `pnpm --filter @ledger-hq/web test sheet && pnpm --filter @ledger-hq/web typecheck`

```bash
git add apps/web pnpm-lock.yaml
git commit -m "feat(web): read import workbooks, and preview under the production policy"
```

### Task 2: Write a template

**Files:**
- Create: `apps/web/src/import/template.ts`
- Test: `apps/web/src/import/template.test.ts`

**Interfaces:**
- Consumes: `SheetSpec`, `ColumnSpec`, `readSheet`, `MAX_IMPORT_ROWS` from Task 1.
- Produces:

```ts
export type TemplateExample<K extends string> = Partial<Record<K, string>>
export function buildTemplate<K extends string>(
  spec: SheetSpec<K>, examples: readonly TemplateExample<K>[], remarks: readonly string[],
): Promise<Blob>
export function downloadBlob(blob: Blob, filename: string): void
```

- [ ] **Step 1: Write the failing tests**

```ts
it('marks required headers with an asterisk and gives each requirement its own fill')
// required 'Nome *'; the three requirements have three different header fills
it('puts a note on every header')
it('formats text columns as text and date columns as dd/mm/yyyy, on rows 2 to 1001')  // '@'
it('takes drop-downs from a hidden sheet, on rows 2 to 1001')
// Listas.state === 'hidden'; an option list over 255 characters survives
it('leaves the data sheet empty: only the header row')
it('explains every column, the colours, the remarks and the examples in Instruções')
it('is read back by readSheet once filled in, with the same values')
```

- [ ] **Step 2: Run and see them fail**

Run: `pnpm --filter @ledger-hq/web test template`
Expected: FAIL, `./template` not found.

- [ ] **Step 3: Implement both functions**

Sheets in order: data, `Instruções`, `Listas` (hidden). Freeze the header row and set readable widths. A drop-down rejects other values. In `Instruções`, required, conditional and optional are written as words ("Obrigatório", "Condicional", "Opcional") as well as coloured. `downloadBlob` revokes its object URL.

- [ ] **Step 4: Run and see them pass, then commit**

Run: `pnpm --filter @ledger-hq/web test template`

```bash
git add apps/web/src/import && git commit -m "feat(web): generate import templates"
```

### Task 3: `POST /clients/import`

**Files:**
- Create: `packages/domain/src/schemas/client-import.ts`, `apps/api/src/client-import/client-import.{module,controller,service}.ts`
- Modify: `packages/domain/src/schemas/fiscal-profile.ts`, `packages/domain/src/index.ts`, `apps/api/src/app.module.ts`, `apps/api/src/clients/clients.service.ts`, `apps/api/src/fiscal-profiles/fiscal-profiles.{service,module}.ts`, `apps/api/src/audit/audit.service.ts`
- Test: `apps/api/test/client-import.integration.test.ts`, `apps/api/src/clients/clients.service.test.ts`

**Interfaces (produces):**

```ts
// domain
export const importClientSchema  // strict { client: createClientSchema, fiscalProfile: fiscalProfileInputSchema.nullable() }
export type ImportClientInput = z.infer<typeof importClientSchema>
export const FISCAL_PROFILE_FIELD_FOR_CODE: Record<string, keyof FiscalProfileInput>  // moved from the API service

// api: each gains an optional last parameter, defaulting to the service's own prisma
type Db = Prisma.TransactionClient
ClientsService.create(input, db?: Db); ClientsService.findOne(id, db?: Db)
FiscalProfilesService.upsert(clientId, input, db?: Db); AuditService.record(input, db?: Db)
ClientImportService.import(input: ImportClientInput): Promise<Client>
```

- [ ] **Step 1: Write the failing integration tests**

Follow `fiscal-profiles.integration.test.ts`. NIFs: `509012345`, `234567813`.

```ts
it('creates a client with its profile and records fiscal_profile.created')      // 201, ClientResponse body
it('creates only the client when fiscalProfile is null')
it('creates nothing when the profile is inconsistent')
// COMPANY with PIT_CATEGORY_B → 422, issues [{path:'fiscalProfile.incomeTax',
//   code:'fiscal_profile.income_tax_incompatible_with_kind'}]; no client, no audit event
it('names invalid fields with their prefix')            // bad NIF → path 'client.taxId'
it('creates nothing when writing the audit event fails') // AuditService.record spied to reject → 500, no client, no profile
it('refuses an existing NIF, active or archived')       // 409 clients.tax_id_taken
it('answers 201 and 409 to two simultaneous requests with one NIF')
it('requires a session')                                // 401
```

For the race, `Promise.all` alone may miss it. Spy on `ClientsService.prototype['assertTaxIdFree']` to resolve, so both requests reach the write. Repeat that test for `POST /clients`.

- [ ] **Step 2: Run and see them fail**

Run: `pnpm --filter @ledger-hq/api test:integration client-import`
Expected: FAIL with 404s, and the `POST /clients` race with a 500 instead of 409.

- [ ] **Step 3: Fix the conflict helper**

`toTaxIdConflictOr` treats every `P2002` as the NIF: `error.meta.target` is empty under this adapter, and `id` is a uuidv7. Delete `targetsTaxId`. In the unit test, drop `meta.target` from the fake error and delete `rethrows a P2002 on a different column unchanged`. Copy the reasoning from the comment in `platforms.service.ts`.

- [ ] **Step 4: Implement the schema, the `db` parameters and the module**

The service checks consistency first, with paths prefixed `fiscalProfile.`, then opens one `$transaction` and passes it to `create` and `upsert`; `upsert` passes it on to `findOne` and `record`. `FiscalProfilesModule` exports its service. Existing callers do not change.

- [ ] **Step 5: Run everything in the API and domain, then commit**

Run: `pnpm --filter @ledger-hq/domain build; pnpm --filter @ledger-hq/domain test && pnpm --filter @ledger-hq/api test && pnpm --filter @ledger-hq/api test:integration`
Expected: PASS (skip the build if the domain package has no such script).

```bash
git add packages/domain apps/api
git commit -m "feat(api): create a client and its fiscal profile in one request"
```

### Task 4: Client columns and row rules

**Files:**
- Create: `apps/web/src/import/rows.ts`, `apps/web/src/clients/clientImport.ts`
- Test: `apps/web/src/clients/clientImport.test.ts`

**Interfaces:**
- Consumes: Task 1 types, `buildTemplate`, `ImportClientInput`, `FISCAL_PROFILE_FIELD_FOR_CODE`.
- Produces:

```ts
// rows.ts
export type IssueCode =
  | 'required' | 'invalid' | 'invalid_date' | 'not_in_list' | 'not_allowed' | 'cell_error'
  | 'duplicate_in_file' | 'already_exists' | 'client_not_found' | 'client_archived' | 'platform_not_found'
  | 'past_obligations' | 'password_was_number' | ErrorCode
export type RowIssue = { header: string; code: IssueCode }
export type ImportRow<T> = {
  rowNumber: number
  title: string            // what the user recognises the row by; never a secret
  input: T | null          // null when there are issues
  issues: RowIssue[]
  warnings: RowIssue[]
}
export function identifierText(cell: Cell | undefined): string   // all whitespace removed, numbers as digits
export function plainText(cell: Cell | undefined): string        // trimmed
export function dateValue(cell: Cell | undefined): string | null | 'invalid'  // ISO; dd/mm/aaaa text accepted
export function optionValue<V extends string>(cell: Cell | undefined, labels: Record<V, string>): V | null | 'invalid'

// clientImport.ts
export type ClientColumn =         // the field names of the two schemas, in the spec's column order
  | 'kind' | 'name' | 'taxId' | 'accounting' | 'legalForm' | 'socialSecurityNo' | 'dateOfBirth'
  | 'citizenCardNo' | 'citizenCardExpiresOn' | 'email' | 'phone' | 'notes'
  | keyof FiscalProfileInput
export const CLIENT_SHEET: SheetSpec<ClientColumn>
export function buildClientTemplate(): Promise<Blob>
export function parseClientRows(
  rows: SheetRow<ClientColumn>[], existing: ReadonlySet<string>, today: string,
): ImportRow<ImportClientInput>[]
```

- [ ] **Step 1: Write the failing tests**

```ts
it('defines the 20 columns of the spec, in order, with their requirement')
it('takes its option labels from the Portuguese domain translations')
it('accepts a company, an individual with a profile and an individual without')
it('accepts a NIF as a number and with normal or non-breaking spaces')   // '501 442 600'
it('accepts a citizen card with spaces and refuses a wrong check digit') // '00000000 0 ZZ4'
it('matches Sim, Não and list values ignoring case and spaces')
it('reads dd/mm/aaaa text and refuses 31/02/2020')
it('lists every issue of a row, each with its header')
// empty Nome and bad NIF → [{Nome, required}, {NIF, invalid}]
it('requires Forma jurídica for a company and refuses it for an individual')   // required / not_allowed
it('refuses NISS, birth date and citizen card for a company')                  // not_allowed
it('creates no profile when its eight columns are empty')                      // fiscalProfile: null
it('requires the seven mandatory profile columns once any profile column is filled in')
// only 'Gerar obrigações desde' → seven 'required'
it('reports each consistency rule on its own column')
it('refuses an existing NIF')                                                  // already_exists
it('lets the first valid row of a repeated NIF in and refuses the later ones')
// invalid row, valid row, valid row → refused, accepted, duplicate_in_file
it('warns when Início is before today and Gerar obrigações desde is empty, without refusing')
it('builds a template whose own examples parse with no issues')
```

- [ ] **Step 2: Run and see them fail**

Run: `pnpm --filter @ledger-hq/web test clientImport`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement**

Headers and requirements are the table in section 4 of the spec, without the `*`; `Forma jurídica` and the seven profile columns are `conditional`. Labels come from `i18n/locales/pt/domain.json`. Check presence, list values and kind restrictions first, then run `createClientSchema`, `fiscalProfileInputSchema` and `checkFiscalProfileConsistency`, mapping each issue to a header by the last part of its path. One issue per column. `title` is the name, or the NIF when the name is empty.

Remarks for `Instruções`: the profile is all or nothing; an existing NIF is refused; and "Se o início for anterior a hoje e 'Gerar obrigações desde' ficar vazio, a app gera também as obrigações deste ano já passadas." The same sentence is the note on both date columns.

Examples: company `509012345`, individual with profile `234567813` and card `00000000 0 ZZ4`, individual without profile `245678123`; all with invented names.

- [ ] **Step 4: Run and see them pass, then commit**

Run: `pnpm --filter @ledger-hq/web test clientImport`

```bash
git add apps/web/src && git commit -m "feat(web): check client import rows"
```

### Task 5: Send rows in order

**Files:**
- Create: `apps/web/src/import/runImport.ts`
- Test: `apps/web/src/import/runImport.test.ts`

**Interfaces:**
- Consumes: `ImportRow` from Task 4; `ApiError`.
- Produces:

```ts
export type RowOutcome = {
  rowNumber: number; title: string
  status: 'created' | 'refused' | 'unconfirmed' | 'not_imported'
  error?: ApiError
}
export function runImport<T>(
  rows: readonly ImportRow<T>[],
  send: (input: T) => Promise<unknown>,
  options: { onOutcome: (outcome: RowOutcome) => void; shouldStop?: () => boolean },
): Promise<void>
```

- [ ] **Step 1: Write the failing tests**

```ts
it('sends only rows without issues, one at a time, in file order')
it('reports a refused row and goes on')                    // 409, 422
it('reports a 500 common.internal_error row and goes on')  // rolled back, so 'refused'
it('stops when the connection drops: in flight unconfirmed, the rest not imported')
// common.offline on row 2 of 3 → created, unconfirmed, not_imported
it('treats an answer the API did not write as unconfirmed, and stops')  // common.unexpected
it('stops on a lost session, with that row not imported')  // 401 → the server did nothing
it('checks shouldStop before each row and marks the rest not imported')
```

- [ ] **Step 2: Run and see them fail**

Run: `pnpm --filter @ledger-hq/web test runImport`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `runImport`, run and see it pass, then commit**

An error that is not an `ApiError` (a failure in the browser, before sending) is `refused`, with no error attached.

```bash
git add apps/web/src/import && git commit -m "feat(web): run an import row by row"
```

### Task 6: Clients import page

**Files:**
- Create: `apps/web/src/import/ImportPanel.tsx`, `apps/web/src/clients/ClientImportPage.tsx`, `apps/web/src/i18n/locales/{pt,en}/imports.json`
- Modify: `apps/web/src/i18n/locales/{pt,en}/index.ts`, `apps/web/src/i18n/index.ts` if it lists namespaces, `apps/web/src/router.tsx`, `apps/web/src/clients/{api.ts,ClientListPage.tsx}`
- Test: `apps/web/src/clients/ClientImportPage.test.tsx`, `apps/web/src/clients/ClientListPage.test.tsx`, `apps/web/e2e/import.spec.ts`

**Interfaces:**
- Consumes: everything above.
- Produces:

```ts
// clients/api.ts
export const importClient: (input: ImportClientInput) => Promise<ClientResponse>
// ImportPanel.tsx
export type ImportPanelProps<K extends string, T> = {
  spec: SheetSpec<K>
  templateFilename: string
  buildTemplate: () => Promise<Blob>
  parse: (rows: SheetRow<K>[]) => Promise<ImportRow<T>[]>   // fetches what it needs, fresh
  send: (input: T) => Promise<unknown>
  shouldStop?: () => boolean
  itemLabel: 'clients' | 'credentials'                      // picks the counted texts
  onFinished: (outcomes: RowOutcome[]) => void
}
```

- [ ] **Step 1: Write the failing page tests**

Mock `./api`; build files with ExcelJS from `buildClientTemplate()`.

```ts
it('previews counts, and rows with errors first, naming row, column and reason')
it('shows how many rows will produce past obligations, and still allows the import')
it('sends only the valid rows and shows the created and refused ones')
it('disables the import when no row is valid')
it('starts one import on a double click')
it('names the problem of a refused file, and accepts another file after it')
it('shows ignored columns as a notice')
it('shows unconfirmed and not imported rows when the connection drops')
it('asks for confirmation before leaving during an import, and not after it')
it('disables downloading, choosing and importing while offline')
```

In `ClientListPage.test.tsx`: `links to the import page`.

- [ ] **Step 2: Run and see them fail**

Run: `pnpm --filter @ledger-hq/web test ClientImportPage ClientListPage`

- [ ] **Step 3: Implement**

- Route `/clients/import`; "Importar" is a secondary link beside "Criar" on the list. Filename `modelo-clientes.xlsx`.
- `parse` calls `listClients({ includeArchived: true })` directly, not through a cached query.
- Use `FilePicker` with `.xlsx` and `MAX_IMPORT_BYTES`, `useOnlineStatus`, `Callout`, `Card`, and TanStack Router's `useBlocker` with `enableBeforeUnload`. Guard the double click with a ref, not only state.
- Announce progress and the final count in a `role="status"` region. Do not rely on colour alone.
- After the import, invalidate `['clients']` and drop the parsed rows. The result replaces the preview.
- A `common.validation_failed` outcome shows its issues' columns; other codes go through `translateErrorCode`.
- Follow `docs/design/guidelines.md`, on phone width too.

- [ ] **Step 4: Run and see them pass**

Run: `pnpm --filter @ledger-hq/web test && pnpm --filter @ledger-hq/web i18n:check && pnpm lint && pnpm typecheck`

- [ ] **Step 5: Write and run the end-to-end test**

`imports clients from the downloaded template`, with the sign-in from `setup-and-clients.spec.ts`:

1. From the list, open Importar and download the template.
2. With ExcelJS in Node, open the download and add: company `Importada Um, Lda.` `510123457` with a profile; individual `Importada Dois` `256781230`, no profile; and a row with NIF `123456780` (bad check digit).
3. Choose the file: 2 ready, 1 with errors naming `NIF`. Import: 2 created.
4. Both are on the client list, and the company page shows its fiscal profile.
5. Choose the same file again: 0 ready, 3 with errors.
6. No `securitypolicyviolation` was raised.

Run: `pnpm build && pnpm --filter @ledger-hq/web test:e2e import` against a disposable database.
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/web && git commit -m "feat(web): import clients from Excel"
```

Clients import is usable from here.

### Task 7: Credential columns and row rules

**Files:**
- Create: `apps/web/src/vault/credentialImport.ts`
- Test: `apps/web/src/vault/credentialImport.test.ts`

**Interfaces:**
- Consumes: Tasks 1, 2 and 4.
- Produces:

```ts
export type CredentialColumn = 'taxId' | 'platform' | 'password' | 'label' | 'username' | 'totpSecret'
export type CredentialImport = { clientId: string; platformId: string; label: string; item: CredentialItem }
export function credentialSheet(platforms: readonly PlatformResponse[]): SheetSpec<CredentialColumn>
export function buildCredentialTemplate(platforms: readonly PlatformResponse[]): Promise<Blob>
export function parseCredentialRows(
  rows: SheetRow<CredentialColumn>[],
  known: { clients: ClientResponse[]; platforms: PlatformResponse[]; credentials: CredentialResponse[] },
): ImportRow<CredentialImport>[]
```

- [ ] **Step 1: Write the failing tests**

```ts
it('defines the six columns of the spec, with the platforms as options')
it('keeps the password exactly, spaces included')          // '  a b ' and '=1+1' typed as text
it('warns about a password stored as a number, and keeps its digits')   // password_was_number
it('refuses a password stored as a date')                  // {Senha, invalid}
it('refuses an empty password on every kind of platform')
it('uses the platform name when Etiqueta is empty')
it('finds the platform ignoring case and spaces')
it('refuses an unknown client, an archived client and an unknown platform')
it('refuses a client, platform and label already saved, or earlier in the file')
it('never puts the password or TOTP secret in the title, issues or warnings')
// JSON.stringify of every row without `input` contains neither
```

- [ ] **Step 2: Run and see them fail**

Run: `pnpm --filter @ledger-hq/web test credentialImport`

- [ ] **Step 3: Implement**

Headers are the table in section 5 of the spec. A password cell of only spaces is a password; Task 1 treats a cell of only spaces as blank for the *row* check alone, so confirm the cell itself is still returned. Labels are compared exactly after trimming, as the database does. `title` is `NIF · Plataforma · Etiqueta`. Validate `item` with `credentialItemSchema`. The template's example password is the literal `a-tua-senha`.

- [ ] **Step 4: Run and see them pass, then commit**

```bash
git add apps/web/src/vault && git commit -m "feat(web): check credential import rows"
```

### Task 8: Credentials import page

**Files:**
- Create: `apps/web/src/vault/CredentialImportPage.tsx`
- Modify: `apps/web/src/router.tsx`, `apps/web/src/vault/PlatformsPage.tsx`, `apps/web/src/i18n/locales/{pt,en}/imports.json`, `docs/security-model.md`, `README.md`
- Test: `apps/web/src/vault/CredentialImportPage.test.tsx`, `apps/web/src/vault/PlatformsPage.test.tsx`, `apps/web/e2e/import.spec.ts`

**Interfaces:**
- Consumes: `ImportPanel`, Task 7, `VaultUnlockGate`, `getVaultState`, `noteActivity`, `encryptCredentialItem`, `createCredential`, `syncCredentials`, `syncVault`.

- [ ] **Step 1: Write the failing tests**

Use a real vault key and `unlockVault`, as in `CredentialsSection.test.tsx`; stub `fetch` for the request test.

```ts
it('asks to unlock the vault first')
it('asks to create a platform, and offers no template, when there are none')
it('never shows a password or TOTP secret in the preview or the result')
it('sends neither in any request, and each ciphertext decrypts to its item')
// search every fetch URL and body for both strings
it('stops when the vault locks midway: earlier rows created, the rest not imported, results still visible')
it('drops the preview when the vault locks before the import')
// after unlocking again, no preview: the file must be chosen again
it('does not lock itself during an import longer than INACTIVITY_LOCK_MS')   // fake timers
it('tells the user to delete the file afterwards, and refreshes the offline vault')
```

In `PlatformsPage.test.tsx`: `links to the import page`.

- [ ] **Step 2: Run and see them fail**

Run: `pnpm --filter @ledger-hq/web test CredentialImportPage PlatformsPage`

- [ ] **Step 3: Implement**

- Route `/vault/import`; "Importar" is a secondary button on the vault page. Filename `modelo-credenciais.xlsx`.
- `VaultUnlockGate` unmounts its children on lock, so the page keeps the outcomes itself, above the gate, and shows them whatever the lock state. The parsed rows live inside the gate and go with it.
- Unmounting does not stop a running loop: `shouldStop` is `getVaultState().status !== 'unlocked'`. `send` reads the key from `getVaultState()` for each row, calls `noteActivity()`, encrypts, then posts.
- `parse` fetches clients (archived included), `listPlatforms()` and `syncCredentials(null)` fresh, and keeps none of them in the query cache.
- Do not use `useMutation` for rows: its cache would hold the plaintext variables.
- After the import, run `syncVault()` and invalidate the credential queries. A failed sync does not change the result.

- [ ] **Step 4: Run and see them pass**

Run: `pnpm --filter @ledger-hq/web test && pnpm --filter @ledger-hq/web i18n:check`

- [ ] **Step 5: Add the end-to-end test**

`imports credentials without sending them in plain text`: unlock (or set up) the vault as `vault-offline.spec.ts` does, create client `267812345` and platform `Plataforma Importada`, download the template, add one row with password `senha-e2e-única` and import it. No request body seen by `page.on('request')` contains the password. Reveal the credential on the client's page: the password matches.

- [ ] **Step 6: Document**

In `docs/security-model.md`: the credentials file holds passwords in plain text on the user's device; the app reads it only in the browser, sends only ciphertext and tells the user to delete it, but cannot delete it or its copies. In `README.md`, add the import to the feature list.

- [ ] **Step 7: Run everything CI runs, then commit**

Run: `pnpm lint && pnpm typecheck && pnpm test && pnpm --filter @ledger-hq/web i18n:check && pnpm build && pnpm --filter @ledger-hq/api test:integration && pnpm --filter @ledger-hq/web test:e2e`
Expected: all PASS. In the build output ExcelJS is its own chunk, not part of the main one.

```bash
git add apps/web docs README.md && git commit -m "feat(web): import credentials from Excel"
```
