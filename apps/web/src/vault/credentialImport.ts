// The credentials spreadsheet of an import: its columns, its template, and the checks on each row.
// Rows hold plaintext passwords: nothing but `input` may carry a password or TOTP secret.
import { createCredentialSchema, credentialItemSchema, type CredentialItem } from '@ledger-hq/domain'
import type { ClientResponse } from '../clients/api'
import { identifierText, plainText, type ImportRow, type IssueCode } from '../import/rows'
import type { ColumnSpec, SheetRow, SheetSpec } from '../import/sheet'
import { buildTemplate, type TemplateExample } from '../import/template'
import type { CredentialResponse, PlatformResponse } from './api'

export type CredentialColumn = 'taxId' | 'platform' | 'password' | 'label' | 'username' | 'totpSecret'
export type CredentialImport = { clientId: string; platformId: string; label: string; item: CredentialItem }

function column(
  key: CredentialColumn,
  header: string,
  requirement: ColumnSpec<CredentialColumn>['requirement'],
  note: string,
): ColumnSpec<CredentialColumn> {
  return { key, header, requirement, format: 'text', note }
}

export function credentialSheet(platforms: readonly PlatformResponse[]): SheetSpec<CredentialColumn> {
  return {
    sheetName: 'Credenciais',
    columns: [
      column('taxId', 'NIF do cliente', 'required', 'Obrigatório. NIF de um cliente existente e não arquivado.'),
      {
        ...column('platform', 'Plataforma', 'required', 'Obrigatório. Escolhe da lista.'),
        options: platforms.map((platform) => platform.name),
      },
      column('password', 'Senha', 'required', 'Obrigatório. Até 500 caracteres, guardada tal como for escrita.'),
      column('label', 'Etiqueta', 'optional', 'Opcional. Até 200 caracteres; vazia usa o nome da plataforma.'),
      column('username', 'Utilizador', 'optional', 'Opcional. Até 200 caracteres.'),
      column('totpSecret', 'Segredo TOTP', 'optional', 'Opcional. Chave do autenticador, até 200 caracteres.'),
    ],
  }
}

const REMARKS = [
  'Este ficheiro guarda senhas em texto simples: depois de importar, apaga este ficheiro e as cópias.',
  'Cada cliente só pode ter uma credencial por plataforma e etiqueta; uma linha repetida é recusada.',
]

export function buildCredentialTemplate(platforms: readonly PlatformResponse[]): Promise<Blob> {
  const platform = platforms[0]?.name ?? ''
  const examples: TemplateExample<CredentialColumn>[] = [
    { taxId: '509012345', platform, password: 'a-tua-senha' },
    {
      taxId: '509012345',
      platform,
      password: 'a-tua-senha',
      label: 'Gerência',
      username: 'geral@padaria.example',
      totpSecret: 'JBSWY3DPEHPK3PXP',
    },
  ]
  return buildTemplate(credentialSheet(platforms), examples, REMARKS)
}

type Known = { clients: ClientResponse[]; platforms: PlatformResponse[]; credentials: CredentialResponse[] }

/** What makes a credential unique. */
const identity = ({ clientId, platformId, label }: { clientId: string; platformId: string; label: string }) =>
  JSON.stringify([clientId, platformId, label])

export function parseCredentialRows(
  rows: SheetRow<CredentialColumn>[],
  known: Known,
): ImportRow<CredentialImport>[] {
  const { columns } = credentialSheet(known.platforms)
  const saved = new Set(known.credentials.map(identity))
  /** The identities of the rows accepted so far. */
  const accepted = new Set<string>()
  return rows.map((row) => {
    const result = parseRow(row, columns, known, saved, accepted)
    if (result.input) accepted.add(identity(result.input))
    return result
  })
}

/** What the user needs back exactly as typed. Etiqueta is only a name, so a number or boolean there is read as text. */
const EXACT_COLUMNS = ['password', 'username', 'totpSecret'] as const

/** Excel holds 15 digits: only a whole number within them can still be the digits that were typed. */
const keepsDigits = (value: number) => Number.isInteger(value) && value >= 0 && value < 1e15

/** Ignores case and surrounding spaces; of two platforms that match that way, the exact name wins. */
function findPlatform(platforms: readonly PlatformResponse[], typed: string): PlatformResponse | undefined {
  const comparable = (name: string) => name.trim().toLowerCase()
  const matches = platforms.filter((platform) => comparable(platform.name) === comparable(typed))
  return matches.find((platform) => platform.name === typed) ?? matches[0]
}

function parseRow(
  { rowNumber, cells }: SheetRow<CredentialColumn>,
  columns: readonly ColumnSpec<CredentialColumn>[],
  known: Known,
  saved: ReadonlySet<string>,
  accepted: ReadonlySet<string>,
): ImportRow<CredentialImport> {
  const found = new Map<CredentialColumn, IssueCode>()
  /** One issue per column: the first one found stands. */
  const report = (key: CredentialColumn, code: IssueCode) => {
    if (!found.has(key)) found.set(key, code)
  }
  for (const { key } of columns) if (cells[key]?.kind === 'error') report(key, 'cell_error')

  // Excel turns some typed text into a date, a boolean or a number, and what was typed cannot be recovered from it.
  for (const key of ['password', 'label', 'username', 'totpSecret'] as const) {
    if (cells[key]?.kind === 'date') report(key, 'invalid')
  }
  /** Accepted, with a warning: leading zeros, for one, may be gone. */
  const numbers = new Set<CredentialColumn>()
  for (const key of EXACT_COLUMNS) {
    const cell = cells[key]
    if (cell?.kind === 'number' && keepsDigits(cell.value)) numbers.add(key)
    else if (cell?.kind === 'number' || cell?.kind === 'boolean') report(key, 'invalid')
  }

  const taxId = identifierText(cells.taxId)
  const client = known.clients.find((candidate) => candidate.taxId === taxId)
  if (taxId === '') report('taxId', 'required')
  else if (!client) report('taxId', 'client_not_found')
  else if (client.archivedAt !== null) report('taxId', 'client_archived')

  const typedPlatform = plainText(cells.platform)
  const platform = findPlatform(known.platforms, typedPlatform)
  if (typedPlatform === '') report('platform', 'required')
  else if (!platform) report('platform', 'platform_not_found')

  // Never trimmed: spaces, even nothing but spaces, are part of a password.
  const cell = cells.password
  const digits = cell?.kind === 'number' && numbers.has('password') ? String(cell.value) : undefined
  const password = cell?.kind === 'text' ? cell.text : digits
  // A cell refused above already has its issue, which stands.
  if (password === undefined) report('password', 'required')

  const username = plainText(cells.username)
  const totpSecret = plainText(cells.totpSecret)
  const item = credentialItemSchema.safeParse({
    ...(password === undefined ? {} : { password }),
    ...(username === '' ? {} : { username }),
    ...(totpSecret === '' ? {} : { totpSecret }),
  })
  for (const issue of item.error?.issues ?? []) report(issue.path[0] as CredentialColumn, 'invalid')

  const typedLabel = plainText(cells.label) || (platform?.name ?? '')
  const label = createCredentialSchema.shape.label.safeParse(typedLabel)
  // With no platform an empty Etiqueta has no default, and the error belongs to Plataforma alone.
  if (!label.success && typedLabel !== '') report('label', 'invalid')

  if (client && platform && label.success && !found.has('label')) {
    const key = identity({ clientId: client.id, platformId: platform.id, label: label.data })
    // On Etiqueta, since changing it is how the user fixes it.
    if (saved.has(key)) report('label', 'already_exists')
    else if (accepted.has(key)) report('label', 'duplicate_in_file')
  }

  const issues = columns.flatMap(({ key, header }) => {
    const code = found.get(key)
    return code ? [{ header, code }] : []
  })

  return {
    rowNumber,
    title: [taxId, platform?.name ?? typedPlatform, typedLabel].filter(Boolean).join(' · '),
    input:
      issues.length === 0 && client && platform && label.success && item.success
        ? { clientId: client.id, platformId: platform.id, label: label.data, item: item.data }
        : null,
    issues,
    warnings: columns
      .filter(({ key }) => numbers.has(key))
      .map(({ header }) => ({ header, code: 'value_was_number' })),
  }
}
