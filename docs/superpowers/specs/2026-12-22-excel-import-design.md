# Excel import of clients and credentials: design

**Date:** 2026-12-22
**Status:** approved 2026-12-22

## 1. Intent

Creating clients one form at a time is slow for a practice with an existing
portfolio. The user wants to fill in an Excel file, in a format the app
defines, and create many clients with their fiscal profiles at once. A second,
separate import does the same for platform credentials.

The app defines the format and the user adapts their data to it. The app does
not try to understand arbitrary spreadsheets.

## 2. Scope

**In:**

- Import of clients, each with an optional fiscal profile, including the
  citizen card number and expiry date.
- Import of credentials for clients and platforms that already exist.
- For each import, an `.xlsx` template to download, with required fields
  clearly marked.
- A preview with errors by row and column before anything is saved, and a
  result by row afterwards.

**Out:**

- Editing existing clients, profiles or credentials.
- Mapping columns of other spreadsheets.
- Creating platforms from the file.
- Activity documents (the start declaration): files, still attached in the app.
- Importing while offline, `.xls`, `.csv`, and exporting data to Excel.

**Must not happen:**

- A plaintext password, or the credentials file, reaches the server, a log or
  browser storage.
- One bad row stops the others.
- A client is created without the profile its row described.
- An import changes a record that already exists.

## 3. Approaches

1. **Read the file in the browser, with a new API operation that creates a
   client and its profile together. Chosen by the user.** One reader serves
   both imports, and errors show before saving. Costs an Excel library in the
   frontend, loaded only by the import pages.
2. **Read the clients file on the server and the credentials file in the
   browser.** Two readers to maintain, because the vault is zero-knowledge and
   the credentials file may not reach the server.
3. **Browser only, with today's endpoints.** No API change, but a client and
   its profile are two requests. If the second fails, the client is left
   without a profile, and retrying the row fails because the NIF exists.

## 4. Clients file

Sheet **Clientes**, one client per row, headers in row 1.

| Column | Required | Accepted values |
|---|---|---|
| Tipo | yes | Empresa, Pessoa singular |
| Nome | yes | text |
| NIF | yes | 9 digits, valid check digit |
| Contabilidade | yes | Organizada, Não organizada |
| Forma jurídica | companies | the existing five forms; must be empty for individuals |
| NISS | no | individuals only |
| Data de nascimento | no | individuals only |
| Cartão de cidadão | no | individuals only; all 12 characters, spaces allowed |
| Validade do cartão | no | individuals only |
| Email, Telefone, Notas | no | |
| Atividade aberta | with profile | Sim, Não |
| Regime de IVA | with profile | the existing four regimes |
| Imposto sobre o rendimento | with profile | the existing three |
| Tem empregados | with profile | Sim, Não |
| Faz retenções na fonte | with profile | Sim, Não |
| IVA de caixa | with profile | Sim, Não |
| Início | with profile | date |
| Gerar obrigações desde | no | date |

**Fiscal profile.** If all eight profile columns are empty, only the client is
created. If any is filled in, the seven marked "with profile" are required. No
default is assumed.

Field and consistency rules are the ones the app already has:
`createClientSchema`, `fiscalProfileInputSchema` and
`checkFiscalProfileConsistency`. The import adds none of its own to them.

**Obligations for past periods.** Every night the app generates the whole current
year's obligations for each client with a profile, including periods already
over, from the later of "Início" and "Gerar obrigações desde". A row that starts
before today and leaves the second empty can therefore produce overdue
obligations. The header note and the instructions explain this, and the preview
shows a warning with the number of rows affected. It does not block the import.
(Confirmed by the user.)

**Existing NIF.** The row is an error, including when that client is archived.
When a NIF repeats within the file, the first valid row is imported and the
later ones are errors.

## 5. Credentials file

Sheet **Credenciais**, one credential per row, headers in row 1.

| Column | Required | Rule |
|---|---|---|
| NIF do cliente | yes | an existing client that is not archived |
| Plataforma | yes | the name of an existing platform, ignoring case and surrounding spaces |
| Senha | yes, on every platform | kept exactly as written, never trimmed |
| Etiqueta | no | empty means the platform's name |
| Utilizador | no | |
| Segredo TOTP | no | |

A credential with the same client, platform and label, already saved or earlier
in the file, makes the row an error.

A Senha, Utilizador or Segredo TOTP that Excel stored as anything but text may no
longer be what was typed; section 7 says which are errors.

## 6. Templates

Generated by the app at download time, so the platform list is current. Always
in Portuguese, whatever the interface language, and the reader expects
Portuguese headers and values. (Builder's call: one format to support.)

- Required headers end in `*` and have a strong fill. Conditional headers have
  a second colour. Optional ones are plain. Colour is never the only signal:
  each header has a note saying when it is required and what it accepts.
- Drop-down lists on columns with fixed values and on Plataforma. The lists
  live on a hidden sheet, because Excel limits inline lists to 255 characters.
- Identifiers, phone, user, password and TOTP columns are formatted as text, so
  Excel keeps leading zeros. Date columns are formatted `dd/mm/aaaa`.
- The data sheet has no example rows, so an example can never be imported by
  mistake. A second sheet, **Instruções**, has the colour legend, every column
  explained, and invented example rows: for clients, one company, one individual
  with a profile, and one individual without.
- With no platforms yet, the credentials page asks the user to create one and
  does not offer the template.

## 7. Reading a file

- `.xlsx` only, up to 5 MiB and 1000 filled rows. Beyond that, the whole file
  is refused with the reason.
- Columns are found by header, ignoring case, `*` and surrounding spaces. Order
  does not matter. A missing or repeated column refuses the file and names it.
  An unknown column is ignored, with a notice.
- Blank rows are skipped. Row numbers shown are Excel's own.
- Fixed values match ignoring case and surrounding spaces.
- Dates may be Excel dates or `dd/mm/aaaa` text. Neither may shift by a day
  because of the time zone. Impossible dates are errors.
- Formula cells use their stored result. Formatted text and links use their
  visible text. An Excel error value is an error on that cell.
- An identifier stored as a number is read as its digits.
- A password, username or TOTP secret stored as a boolean, or as a number that is
  not a whole number of 0 or more with at most 15 digits, is an error. Any other
  number is accepted with a warning, because Excel may have altered it, for
  example by dropping leading zeros. A date in those columns or in Etiqueta is an
  error.

## 8. Pages and flow

Routes `/clients/import` and `/vault/import`, reached from an "Importar" button
on the client list and on the vault page. Each page has the same steps:

1. Download the template, then choose the filled-in file.
2. Preview: how many rows are ready and how many have errors, then the rows,
   errors first, each error naming its column. Every error in a row is listed.
3. "Importar N clientes" (or credentials) sends only the valid rows. It is
   disabled when there are none.
4. Progress, then the result: created rows, and rows not created with the reason.
   To correct errors, the user fixes the file and chooses it again.

```
Importar clientes
[Descarregar modelo]  [Escolher ficheiro]

clientes.xlsx: 42 prontas, 3 com erros
  Linha 7   Padaria Exemplo   NIF: já existe um cliente com este NIF
  Linha 12  Ana Exemplo       Regime de IVA: obrigatório
  ...
                                        [Importar 42 clientes]
```

Rows are sent one at a time, in file order. A row refused by the server is
reported and the next one goes on. If the connection or session is lost, the
import stops: rows not sent are "not imported", and the row in flight is
"unconfirmed", since the server may have saved it. Choosing the file again is
safe, because rows already created are refused as existing.

Leaving the page during an import asks for confirmation.

**Credentials only.**

- The page sits behind the existing vault unlock gate.
- The preview never shows a password or TOTP secret, and no error message quotes
  one.
- Each item is validated with `credentialItemSchema` and encrypted in the
  browser, then sent to the existing `POST /credentials`.
- If the vault locks, before or during the import, no further row is encrypted
  and the parsed contents are dropped from memory. Rows already created stay and
  their results remain visible; the user unlocks and chooses the file again.
  Rows being sent count as activity, so an import does not lock itself.
- Parsed contents are also dropped when the import ends or the page is left.
- The final screen tells the user to delete the file and its copies, because it
  holds passwords in plain text.
- Afterwards the offline vault cache is refreshed with the existing sync.

## 9. API

```
POST /api/v1/clients/import    { client, fiscalProfile: {...} | null }    201: the client
```

- One row per request. (Builder's call: Express limits a JSON body to 100 kB by
  default, and one row with long notes can already use much of a batch's share.
  It also makes progress and partial failure simple.)
- Validates with the existing schemas and consistency rules, then creates the
  client, the profile and the profile's usual `fiscal_profile.created` audit
  event in one transaction. All of them exist, or none.
- An existing NIF returns `clients.tax_id_taken` (409), including when two
  requests race. Today only the check made before the write does that: the
  conflict helper in `clients.service.ts` relies on `error.meta.target`, which
  the database adapter in use does not fill in, so a race returns a 500. The
  helper is fixed as part of this work, with a test against a real database.
- Issue paths start with `client.` or `fiscalProfile.`, so the page can name the
  column.
- Creating and editing a client gain the same race fix. Otherwise `POST
  /clients`, `PATCH /clients/:id` and the fiscal profile routes do not change.
  Nothing changes in
  the database schema or in the credential routes.

The archived-client rule for credentials is checked in the browser; today's
credential API does not enforce it, and this work leaves that as it is.

## 10. Library

ExcelJS 4.4.0, pinned. (Builder's call.) One MIT library that reads, and also
writes styles, notes and drop-down lists. It has had no release since 2023,
which is acceptable for files the user makes for themselves. It must be loaded
only by the import pages and must work under the production policy in
`docker/app.caddy`, which forbids `unsafe-eval`. Check this first: if it fails,
choose another library and do not loosen the policy.

## 11. Testing

- Reader and row rules, as pure functions: every rule in sections 4, 5 and 7.
- Each generated template, filled in and read back, gives the same values.
- API integration: client with and without profile, invalid profile leaves no
  client, existing and archived NIF, two requests racing on one NIF, audit event recorded.
- Pages: mixed valid and invalid rows, connection lost midway, vault locking
  midway.
- A test that the requests made by a credentials import contain neither the
  password nor the TOTP secret.
- End to end: download, fill in, import and see the client, under the production
  content policy.

## 12. Delivery

Two parts, each usable alone: clients first, with the shared reader and page
steps, then credentials. `docs/security-model.md` gains a note on the credentials
file as part of the second.

**Left to the builder:** file layout, component structure, exact wording in both
interface languages, and colours, within the existing design guidelines.
