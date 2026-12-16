# Citizen Card Data and Home Alerts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Individual clients carry a citizen card number and expiry date, and the home page alerts the owner to cards that are expiring or expired until the client has been notified.

**Architecture:** Three nullable columns on `Client`. Alert state is never stored: pure functions in `packages/domain` compute it from the expiry and notified dates. `GET /alerts` lives in the API's `reporting` module (the cross-module read layer); the notify action lives in `clients`. The web gets a new `alerts` folder for the home section.

**Tech Stack:** zod (packages/domain), NestJS + Prisma + PostgreSQL (apps/api), React + TanStack Query/Router + i18next (apps/web), Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-16-citizen-card-alerts-design.md`

## Global Constraints

- Work on branch `feat/citizen-card`, never `master`. Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- The card number is stored as 12 characters, upper case, no spaces.
- Expiring: `today <= expiresOn <= today + 14 days`. Expired: `expiresOn < today`.
- "Today" is `new Date().toISOString().slice(0, 10)` (existing convention).
- Companies never have card data: enforced by the schema and by the `client_kind_fields` CHECK.
- `citizenCardNotifiedOn` is never accepted by create or update.
- `GET /alerts` never returns the card number. The number is not added to the search index.
- Every text exists in both `pt` and `en`; `pnpm --filter @ledger-hq/web i18n:check` passes.
- API and web read `packages/domain` from `dist`: run `pnpm --filter @ledger-hq/domain build` after changing it.
- Valid sample numbers: `000000000ZZ4`, and `000000000ZY6` as its renewal. `000000000ZZ5` has a wrong check digit.

## Review Focus

1. Renewal saves a new number and a new expiry date together: both are stored and the notified mark is cleared. Test: Task 2, `clears the notified date when the expiry date changes`.
2. Editing something else (phone, or the number alone) after notifying: the alert must not come back. Test: Task 2, `keeps the notified date when the expiry date does not change`.
3. Number typed in lower case or with spaces, as printed on the card: accepted. Tests: Task 1 `normalises spaces and case`, Task 4 `joins the two fields into one normalised number`.
4. "Avisado" clicked while offline, or after the card was renewed in another tab: the row stays and the error is shown. Test: Task 5, `keeps the alert and shows the error when notifying fails`.
5. Client with no phone and no email: the alert still shows, without empty links. Test: Task 5, `shows an alert for a client with no contacts`.

---

### Task 1: Card rules in the domain package

**Files:**
- Create: `packages/domain/src/identifiers/citizen-card.ts`, `packages/domain/src/alerts/citizen-card-alert.ts`
- Modify: `packages/domain/src/schemas/client.ts` (`individualSchema`), `packages/domain/src/index.ts` (two exports)
- Test: `citizen-card.test.ts` and `citizen-card-alert.test.ts` beside each file, `packages/domain/src/schemas/client.test.ts`

**Interfaces:**
- Produces, in `citizen-card.ts`:
  - `normaliseCitizenCardNo(value: string): string` (removes all whitespace, upper-cases)
  - `isValidCitizenCardNo(value: string): boolean` (expects a normalised value)
  - `splitCitizenCardNo(value: string): { number: string; control: string }` (first 8, last 4)
  - `formatCitizenCardNo(value: string): string` (`000000000ZZ4` to `00000000 0 ZZ4`)
- Produces, in `citizen-card-alert.ts`:
  - `CITIZEN_CARD_WARNING_DAYS = 14`
  - `type CitizenCardStatus = 'VALID' | 'EXPIRING' | 'EXPIRED'`
  - `citizenCardStatus(expiresOn: string, today: string): CitizenCardStatus`
  - `isCitizenCardAlertVisible(card: { expiresOn: string; notifiedOn: string | null }, today: string): boolean`
- Produces: `citizenCardNo?: string` and `citizenCardExpiresOn?: string` on the individual variants of `CreateClientInput` and `UpdateClientInput`.

- [ ] **Step 1: Write the failing tests**

`citizen-card.test.ts`:

```ts
it('normalises spaces and case', () => {
  expect(normaliseCitizenCardNo(' 00000000 0 zz4 ')).toBe('000000000ZZ4')
})
it.each(['000000000ZZ4', '000000000ZY6', '000000000A18'])('accepts %s', (value) => {
  expect(isValidCitizenCardNo(value)).toBe(true)
})
it.each([
  ['wrong check digit', '000000000ZZ5'],
  ['mistyped digit', '000000010ZZ4'],
  ['too short', '00000000ZZ4'],
  ['too long', '0000000000ZZ4'],
  ['letter among the digits', '0000A0000ZZ4'],
  ['letter as last character', '000000000ZZZ'],
  ['empty', ''],
])('rejects a number with %s', (_reason, value) => {
  expect(isValidCitizenCardNo(value)).toBe(false)
})
it('splits and formats a number', () => {
  expect(splitCitizenCardNo('000000000ZZ4')).toEqual({ number: '00000000', control: '0ZZ4' })
  expect(formatCitizenCardNo('000000000ZZ4')).toBe('00000000 0 ZZ4')
})
```

`citizen-card-alert.test.ts`, with `const today = '2026-12-16'`:

```ts
it.each([
  ['2026-12-15', 'EXPIRED'],
  ['2026-12-16', 'EXPIRING'],
  ['2026-12-30', 'EXPIRING'],
  ['2026-12-31', 'VALID'],
] as const)('a card expiring on %s is %s', (expiresOn, status) => {
  expect(citizenCardStatus(expiresOn, today)).toBe(status)
})
it.each([
  ['valid card', '2026-12-31', null, false],
  ['expiring, not notified', '2026-12-20', null, true],
  ['expiring, notified', '2026-12-20', '2026-12-10', false],
  ['expired, not notified', '2026-12-15', null, true],
  ['expired, notified before expiry', '2026-12-15', '2026-12-10', true],
  ['expired, notified on the expiry day', '2026-12-15', '2026-12-15', true],
  ['expired, notified after expiry', '2026-12-15', '2026-12-16', false],
] as const)('%s', (_case, expiresOn, notifiedOn, visible) => {
  expect(isCitizenCardAlertVisible({ expiresOn, notifiedOn }, today)).toBe(visible)
})
```

`client.test.ts`: an individual with `citizenCardNo: '00000000 0 zz4'` and `citizenCardExpiresOn: '2031-05-20'` parses to `'000000000ZZ4'` and the same date; each field parses alone; `'000000000ZZ5'` fails; a company with either field fails; `citizenCardNotifiedOn` fails on both `createClientSchema` and `updateClientSchema`.

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @ledger-hq/domain test`
Expected: FAIL, modules not found.

- [ ] **Step 3: Implement**

Shape: `/^\d{9}[A-Z0-9]{2}\d$/`. Check digit, over all 12 characters:

```ts
// Digits count as themselves, letters as A=10 … Z=35. From the right, every
// second value is doubled, less 9 when the result exceeds 9. Valid when the
// sum is a multiple of 10.
const sum = [...value].reverse().reduce((total, character, index) => {
  const digit = Number.parseInt(character, 36)
  if (index % 2 === 0) return total + digit
  const doubled = digit * 2
  return total + (doubled > 9 ? doubled - 9 : doubled)
}, 0)
```

In the schema: `citizenCardNo: z.string().transform(normaliseCitizenCardNo).refine(isValidCitizenCardNo).optional()` with no `message` (see the comment on `taxId`), and `citizenCardExpiresOn: isoDateSchema.optional()`.

- [ ] **Step 4: Run tests, typecheck and build**

Run: `pnpm --filter @ledger-hq/domain test && pnpm --filter @ledger-hq/domain typecheck && pnpm --filter @ledger-hq/domain build`
Expected: PASS.

- [ ] **Step 5: Commit** as `feat(domain): add citizen card number and alert rules`

---

### Task 2: Store the card and mark a client as notified

**Files:**
- Create: `apps/api/prisma/migrations/20261216120000_citizen_card/migration.sql`
- Modify: `apps/api/prisma/schema.prisma` (`Client`, under "INDIVIDUAL only"), `apps/api/src/clients/{client.mapper,clients.service,clients.controller}.ts`, `packages/domain/src/errors.ts`, `apps/web/src/i18n/locales/{pt,en}/errors.json`
- Modify: `docs/architecture.md:179` and `docs/security-model.md` (the list of plaintext client data)
- Test: `apps/api/test/clients.integration.test.ts`, `apps/api/test/schema-constraints.integration.test.ts`

**Interfaces:**
- Consumes: Task 1's schema fields and `citizenCardStatus`.
- Produces:
  - Prisma fields `citizenCardNo String?`, `citizenCardExpiresOn DateTime? @db.Date`, `citizenCardNotifiedOn DateTime? @db.Date`
  - `ClientResponse` gains the same three names, each `string | null`, dates as `YYYY-MM-DD`
  - `ClientsService.markCitizenCardNotified(id: string): Promise<Client>`
  - `POST /api/v1/clients/:id/citizen-card/notified`, 200, returns `ClientResponse`
  - Error code `clients.citizen_card_not_due` (409)

- [ ] **Step 1: Write the failing tests**

In `schema-constraints.integration.test.ts`, three tests in the pattern of `rejects a date of birth on a company`, one per new column, each `rejects.toThrow(/client_kind_fields/)`.

In `clients.integration.test.ts`, add `daysFromToday(days: number): string` (UTC, ISO date) and these tests:

- `stores the citizen card of an individual`: POST with `citizenCardNo: '00000000 0 zz4'` and an expiry date returns `'000000000ZZ4'`, the same date, and `citizenCardNotifiedOn: null`.
- `rejects card data on a company`: 422.
- `marks an expiring card as notified`: expiry `daysFromToday(7)`; POST notified returns 200 and `citizenCardNotifiedOn` equal to `daysFromToday(0)`.
- `clears the notified date when the expiry date changes`: after notifying, PATCH `{ kind, citizenCardNo: '000000000ZY6', citizenCardExpiresOn: '2036-12-01' }` returns both new values and `citizenCardNotifiedOn: null`.
- `keeps the notified date when the expiry date does not change`: after notifying, PATCH the phone, then `citizenCardNo: '000000000ZY6'`, then the same `citizenCardExpiresOn`; after each, the notified date is still today.
- `refuses to notify when the card is not due`: 409 `clients.citizen_card_not_due` for an expiry of `daysFromToday(15)`, for an individual with no expiry date, and for a company.
- `refuses to notify an archived client`: 409 `clients.archived`.

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @ledger-hq/api test:integration` (starts its own PostgreSQL container; Docker must be running)
Expected: the new tests FAIL.

- [ ] **Step 3: Write the migration by hand**

`prisma migrate dev` would also try to alter the generated `searchVector` column. Add the three columns, then `DROP CONSTRAINT "client_kind_fields"` and add it again with its current body (see `20260908141839_init/migration.sql:149`) plus `AND "citizenCardNo" IS NULL AND "citizenCardExpiresOn" IS NULL AND "citizenCardNotifiedOn" IS NULL` in the COMPANY branch. Update `schema.prisma`, then run `pnpm --filter @ledger-hq/api generate`.

- [ ] **Step 4: Implement the service, route and error code**

- `toPersistedFields` converts `citizenCardExpiresOn` the way it converts `dateOfBirth`.
- `update` also writes `citizenCardNotifiedOn: null` when the input carries an expiry date different from the stored one.
- `markCitizenCardNotified` checks archived first, then that the status is `EXPIRING` or `EXPIRED`. Calling it again is allowed and sets today again.
- `citizen_card_not_due` text, pt: `O cartão de cidadão deste cliente não está a expirar nem expirado.` en: `This client's citizen card is neither expiring nor expired.`

- [ ] **Step 5: Update the two documents**

`architecture.md`: the CHECK also keeps the citizen card fields to individuals. `security-model.md`: add citizen card numbers and expiry dates to the plaintext cached client data.

- [ ] **Step 6: Run everything for this task**

Run: `pnpm --filter @ledger-hq/domain build && pnpm --filter @ledger-hq/api test:integration && pnpm --filter @ledger-hq/api test && pnpm --filter @ledger-hq/api typecheck && pnpm --filter @ledger-hq/web i18n:check`
Expected: PASS.

- [ ] **Step 7: Commit** as `feat(api): store citizen card data and the notified date`

---

### Task 3: `GET /alerts`

**Files:**
- Create: `apps/api/src/reporting/alerts.service.ts`, `apps/api/test/alerts.integration.test.ts`
- Modify: `apps/api/src/reporting/reporting.controller.ts`, `apps/api/src/reporting/reporting.module.ts`

**Interfaces:**
- Consumes: `CITIZEN_CARD_WARNING_DAYS`, `citizenCardStatus`, `isCitizenCardAlertVisible`; Task 2's columns.
- Produces: `AlertsService.list(today: string): Promise<Alert[]>`, and `GET /api/v1/alerts` returning it, with

```ts
export type CitizenCardAlert = {
  type: 'CITIZEN_CARD'
  clientId: string
  clientName: string
  email: string | null
  phone: string | null
  expiresOn: string
  status: 'EXPIRING' | 'EXPIRED'
}
export type Alert = CitizenCardAlert
```

- [ ] **Step 1: Write the failing tests** (create clients through Prisma, as `reporting.integration.test.ts` does)

- `lists expired and expiring cards, earliest expiry first`: expiries at -1, +14 and +15 days give two items, `EXPIRED` then `EXPIRING`. Compare the first with `toEqual` on the full object, which also proves the card number is absent.
- `leaves out clients already notified`: expiry +7 with notified date today gives `[]`.
- `brings a client back once the card expires`: expiry -1 with notified date -5 gives one `EXPIRED` item.
- `leaves out archived clients`: gives `[]`.
- `requires a session`: 401.

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @ledger-hq/api test:integration alerts`
Expected: FAIL with 404.

- [ ] **Step 3: Implement**

One `prisma.client.findMany` for non-archived clients with `citizenCardExpiresOn` at or before today + 14 days, ordered by expiry then name, filtered by `isCitizenCardAlertVisible`. The module's comment says it reads through `$queryRaw`; amend it, since a single-table read needs no raw SQL.

- [ ] **Step 4: Run tests and typecheck**

Run: `pnpm --filter @ledger-hq/api test:integration && pnpm --filter @ledger-hq/api typecheck && pnpm --filter @ledger-hq/api lint`
Expected: PASS.

- [ ] **Step 5: Commit** as `feat(api): list citizen card alerts`

---

### Task 4: Card in the client form and details

**Files:**
- Create: `apps/web/src/clients/citizenCardTone.ts`
- Modify: `apps/web/src/clients/{api.ts,ClientForm.tsx,ClientOverviewTab.tsx}`, `apps/web/src/i18n/locales/{pt,en}/clients.json`
- Test: `ClientFormPage.test.tsx`, `ClientEditPage.test.tsx`, `ClientOverviewTab.test.tsx`; add the three fields as `null` to the client fixtures there and in `ClientDetailPage.test.tsx` and `ClientListPage.test.tsx`

**Interfaces:**
- Consumes: Task 1's functions; Task 2's `ClientResponse` fields (mirror them in `clients/api.ts`).
- Produces: `CITIZEN_CARD_TONE: Record<'EXPIRING' | 'EXPIRED', BadgeTone>` = `{ EXPIRING: 'warning', EXPIRED: 'danger' }`, and the key `clients:citizenCard.status.{EXPIRING,EXPIRED}`.

Texts in `clients.json`:

| Key | pt | en |
|---|---|---|
| `form.citizenCardNumber.label` | N.º do cartão de cidadão | Citizen card number |
| `form.citizenCardNumber.hint` | Os 8 primeiros dígitos. | The first 8 digits. |
| `form.citizenCardNumber.invalid` | Indica os 8 dígitos do cartão. | Enter the card's 8 digits. |
| `form.citizenCardControl.label` | Dígitos de controlo | Check digits |
| `form.citizenCardControl.hint` | Os 4 caracteres seguintes, por exemplo 0 ZZ4. | The next 4 characters, for example 0 ZZ4. |
| `form.citizenCardControl.invalid` | Indica 1 dígito, 2 letras ou números e 1 dígito. | Enter 1 digit, 2 letters or digits, and 1 digit. |
| `form.citizenCardControl.mismatch` | O número e os dígitos de controlo não correspondem. | The number and the check digits do not match. |
| `form.citizenCardExpiresOn.label` | Validade do cartão | Card expiry date |
| `form.citizenCardExpiresOn.invalid` | Indica uma data de validade válida. | Enter a valid expiry date. |
| `citizenCard.label` | Cartão de cidadão | Citizen card |
| `citizenCard.status.EXPIRING` | A expirar | Expiring |
| `citizenCard.status.EXPIRED` | Expirado | Expired |
| `citizenCard.notifiedOn` | Avisado a {{date}} | Notified on {{date}} |

- [ ] **Step 1: Write the failing tests**

`ClientFormPage.test.tsx` (kind set to `INDIVIDUAL`, valid name and NIF filled):

- `joins the two fields into one normalised number`: typing `00000000`, `0 zz4` and `2031-05-20` calls `createClient` with `citizenCardNo: '000000000ZZ4'` and `citizenCardExpiresOn: '2031-05-20'`.
- `hides the card fields for a company`.
- `asks for the missing half of the number`: with only the first field filled, the second is `aria-invalid` with the `invalid` text; with only the second filled, the first is. `createClient` is not called.
- `says when the check digits do not match`: `00000000` with `0ZZ5` puts the `mismatch` text on the second field.

`ClientEditPage.test.tsx`, with an individual whose card is `000000000ZZ4`, expiring `2026-12-20`:

- `loads the card split across its fields`: values `00000000`, `0ZZ4`, `2026-12-20`.
- `sends the renewed card`: changing the second field to `0ZY6` and the date to `2036-12-01` sends exactly `{ kind: 'INDIVIDUAL', citizenCardNo: '000000000ZY6', citizenCardExpiresOn: '2036-12-01' }`.
- `does not send an unchanged card`: changing only the phone sends `{ kind, phone }`.
- `refuses to empty a saved card`: emptying both number fields puts the `cannotClear` text on the first; emptying the date puts it on the date.

`ClientOverviewTab.test.tsx` (make `renderTab` accept a client):

- `shows the card with its state`: `00000000 0 ZZ4`; `Expirado` for yesterday; `A expirar` for +7 days; no badge for +15 days.
- `shows when the client was notified`: an expiring card with a notified date shows both the badge and `Avisado a dd/mm/yyyy`.

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @ledger-hq/web test src/clients`
Expected: the new tests FAIL.

- [ ] **Step 3: Implement the form**

`FormState` gains `citizenCardNumber`, `citizenCardControl`, `citizenCardExpiresOn`; `handleKindChange` clears them. `toCandidate` sends the joined, normalised number, or `undefined` when both fields are blank. Add a helper beside `clearedFields` that returns which of the two fields is wrong and why. Its result is added to `messages` even when the schema passes, because two malformed halves can join into a valid number. The expiry date joins `CLEARABLE_FIELDS`; the number pair needs its own check there, since its form fields do not share the response's name. Place the three fields after the date of birth.

- [ ] **Step 4: Implement the details rows**

Two rows after the date of birth, each shown only when its value exists: the number under `citizenCard.label`, and the date under `form.citizenCardExpiresOn.label` with the badge and notified text. The notified text shows only while the card is expiring or expired.

- [ ] **Step 5: Run tests, typecheck and locale check**

Run: `pnpm --filter @ledger-hq/web test && pnpm --filter @ledger-hq/web typecheck && pnpm --filter @ledger-hq/web i18n:check`
Expected: PASS.

- [ ] **Step 6: Commit** as `feat(web): edit and show the citizen card of an individual`

---

### Task 5: Alerts on the home page

**Files:**
- Create: `apps/web/src/alerts/{api.ts,AlertsSection.tsx,AlertsSection.test.tsx}`, `apps/web/src/i18n/locales/{pt,en}/alerts.json`
- Modify: `apps/web/src/HomePage.tsx`, `apps/web/src/clients/{ClientFormPage,ClientEditPage,ClientHeader}.tsx`, `apps/web/src/i18n/locales/{pt,en}/index.ts`
- Test: `apps/web/src/HomePage.test.tsx`, `ClientEditPage.test.tsx`, `apps/web/e2e/setup-and-clients.spec.ts`

**Interfaces:**
- Consumes: `GET /alerts`, the notify route, `CITIZEN_CARD_TONE`, `clients:citizenCard.status.*`.
- Produces: `listAlerts(): Promise<Alert[]>`, `markCitizenCardNotified(clientId: string): Promise<ClientResponse>`, `AlertsSection()`, query key `['alerts']`.

Texts in `alerts.json`:

| Key | pt | en |
|---|---|---|
| `title` | Alertas | Alerts |
| `citizenCard.EXPIRING` | Cartão de cidadão expira a {{date}} | Citizen card expires on {{date}} |
| `citizenCard.EXPIRED` | Cartão de cidadão expirou a {{date}} | Citizen card expired on {{date}} |
| `notified` | Avisado | Notified |
| `notifiedFor` | Avisado: {{name}} | Notified: {{name}} |

- [ ] **Step 1: Write the failing tests**

`AlertsSection.test.tsx`, mocking `./api` and rendering under a router with the `/clients/$clientId` route:

- `renders nothing when there are no alerts`, and `renders nothing while loading`: no `Alertas` heading.
- `lists each alert with its client, date and contacts`: name links to `/clients/c1`, text `Cartão de cidadão expirou a 02/12/2026`, badge `Expirado`, `tel:` and `mailto:` links.
- `shows an alert for a client with no contacts`: the row has exactly one link, the name.
- `removes the alert once the client is notified`: clicking the button named `Avisado: Maria Silva` calls `markCitizenCardNotified('c1')`, and when the refetch returns `[]` the section disappears.
- `keeps the alert and shows the error when notifying fails`: rejecting with `new ApiError('clients.citizen_card_not_due', {}, 409)` shows that error's text and the row stays.
- `shows the heading and the error when loading fails`.

`HomePage.test.tsx`: mock `./alerts/api` with `listAlerts` resolving `[]` by default, so existing tests keep their counts. Add `places alerts before the obligations`: with one alert, the `Alertas` heading precedes the `Prazos` heading in the document.

`ClientEditPage.test.tsx`: `refreshes the alerts after saving`: seed `['alerts']` with `setQueryData`; after saving, `getQueryState(['alerts'])?.isInvalidated` is `true`.

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @ledger-hq/web test src/alerts src/HomePage.test.tsx src/clients`
Expected: the new tests FAIL.

- [ ] **Step 3: Implement the section**

Same structure as `ReceivablesSection` (heading, `Card`, `DataList`), with `DataList.Row wrap`. The button shows `notified` and uses `notifiedFor` as its `aria-label`. Only the clicked row's button shows as loading. On success invalidate `['alerts']` and `['client', clientId]`. Place it in `HomePage` between `SummaryRow` and `ObligationsDashboard`.

- [ ] **Step 4: Refresh alerts when clients change**

Invalidate `['alerts']` in the success handlers of create, edit, archive and restore.

- [ ] **Step 5: Extend the e2e flow**

In the first test of `setup-and-clients.spec.ts`, before the viewport changes: edit Maria Santos, fill `00000000`, `0ZZ4` and an expiry date 7 days ahead, and save. The home page then shows the `Alertas` heading and her name. Click `Avisado: Maria Santos` and expect the heading to be gone.

- [ ] **Step 6: Run the full verification**

Run: `pnpm lint && pnpm typecheck && pnpm test && pnpm --filter @ledger-hq/web i18n:check && pnpm build`
Then: `pnpm --filter @ledger-hq/api test:integration && pnpm --filter @ledger-hq/web test:e2e`
Expected: PASS. The e2e run needs a migrated, empty database in `DATABASE_URL`, as in `.github/workflows/ci.yml`. Use a separate database, not the development one. Containers from other projects may hold port 5432; leave them running and set `POSTGRES_PORT` instead.

- [ ] **Step 7: Commit** as `feat(web): show citizen card alerts on the home page`
