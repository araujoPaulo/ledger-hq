// The clients spreadsheet of an import: its columns, its template, and the checks on each row.
import {
  checkFiscalProfileConsistency,
  createClientSchema,
  FISCAL_PROFILE_FIELD_FOR_CODE,
  fiscalProfileInputSchema,
  type ErrorCode,
  type FiscalProfileInput,
  type ImportClientInput,
} from '@ledger-hq/domain'
import domain from '../i18n/locales/pt/domain.json'
import { dateValue, identifierText, optionValue, plainText, type ImportRow, type IssueCode } from '../import/rows'
import type { ColumnSpec, SheetRow, SheetSpec } from '../import/sheet'
import { buildTemplate, type TemplateExample } from '../import/template'

/** The field names of the two schemas, in the spec's column order. */
export type ClientColumn =
  | 'kind'
  | 'name'
  | 'taxId'
  | 'accounting'
  | 'legalForm'
  | 'socialSecurityNo'
  | 'dateOfBirth'
  | 'citizenCardNo'
  | 'citizenCardExpiresOn'
  | 'email'
  | 'phone'
  | 'notes'
  | keyof FiscalProfileInput

const YES_NO = { true: 'Sim', false: 'Não' }

/** Only in Instruções: a header's note box is too small for it. */
const PAST_OBLIGATIONS =
  "Se o início for anterior a hoje e 'Gerar obrigações desde' ficar vazio, a app gera também as obrigações deste ano já passadas."

function column(
  key: ClientColumn,
  header: string,
  requirement: ColumnSpec<ClientColumn>['requirement'],
  note: string,
  labels?: Record<string, string>,
): ColumnSpec<ClientColumn> {
  return { key, header, requirement, format: 'text', note, ...(labels && { options: Object.values(labels) }) }
}

function dateColumn(
  key: ClientColumn,
  header: string,
  requirement: ColumnSpec<ClientColumn>['requirement'],
  note: string,
): ColumnSpec<ClientColumn> {
  return { key, header, requirement, format: 'date', note }
}

const WITH_PROFILE = 'Obrigatório com perfil fiscal.'

export const CLIENT_SHEET: SheetSpec<ClientColumn> = {
  sheetName: 'Clientes',
  columns: [
    column('kind', 'Tipo', 'required', 'Obrigatório. Escolhe da lista.', domain.clientKind),
    column('name', 'Nome', 'required', 'Obrigatório. Até 200 caracteres.'),
    column('taxId', 'NIF', 'required', 'Obrigatório. 9 dígitos válidos, de um cliente que ainda não exista.'),
    column('accounting', 'Contabilidade', 'required', 'Obrigatório. Escolhe da lista.', domain.accounting),
    column(
      'legalForm',
      'Forma jurídica',
      'conditional',
      'Obrigatório para empresas; vazio para pessoas singulares. Escolhe da lista.',
      domain.legalForm,
    ),
    column('socialSecurityNo', 'NISS', 'optional', 'Opcional, só pessoas singulares. 11 dígitos, começa por 1 ou 2.'),
    dateColumn('dateOfBirth', 'Data de nascimento', 'optional', 'Opcional, só pessoas singulares. dd/mm/aaaa.'),
    column(
      'citizenCardNo',
      'Cartão de cidadão',
      'optional',
      'Opcional, só pessoas singulares. Os 12 caracteres, com ou sem espaços.',
    ),
    dateColumn('citizenCardExpiresOn', 'Validade do cartão', 'optional', 'Opcional, só pessoas singulares. dd/mm/aaaa.'),
    column('email', 'Email', 'optional', 'Opcional. Um endereço de email.'),
    column('phone', 'Telefone', 'optional', 'Opcional. Até 40 caracteres.'),
    column('notes', 'Notas', 'optional', 'Opcional. Até 5000 caracteres.'),
    column('hasOpenActivity', 'Atividade aberta', 'conditional', `${WITH_PROFILE} Sim ou Não.`, YES_NO),
    column('vatRegime', 'Regime de IVA', 'conditional', `${WITH_PROFILE} Escolhe da lista.`, domain.vatRegime),
    column(
      'incomeTax',
      'Imposto sobre o rendimento',
      'conditional',
      `${WITH_PROFILE} Escolhe da lista.`,
      domain.incomeTax,
    ),
    column('hasEmployees', 'Tem empregados', 'conditional', `${WITH_PROFILE} Sim ou Não.`, YES_NO),
    column('hasWithholding', 'Faz retenções na fonte', 'conditional', `${WITH_PROFILE} Sim ou Não.`, YES_NO),
    column('isVatCashBasis', 'IVA de caixa', 'conditional', `${WITH_PROFILE} Sim ou Não.`, YES_NO),
    dateColumn('startedAt', 'Início', 'conditional', `${WITH_PROFILE} Antes de hoje, pode gerar obrigações já passadas. dd/mm/aaaa.`),
    dateColumn('obligationsFrom', 'Gerar obrigações desde', 'optional', 'Opcional. Vazio gera obrigações já passadas. dd/mm/aaaa.'),
  ],
}

const REMARKS = [
  'O perfil fiscal é tudo ou nada: com as 8 colunas do perfil vazias, cria-se só o cliente; com alguma preenchida, as 7 condicionais do perfil são obrigatórias.',
  'Um NIF que já exista é recusado, mesmo que o cliente esteja arquivado.',
  PAST_OBLIGATIONS,
]

const EXAMPLES: TemplateExample<ClientColumn>[] = [
  {
    kind: 'Empresa',
    name: 'Padaria Exemplo, Lda',
    taxId: '509012345',
    accounting: 'Organizada',
    legalForm: 'Sociedade por quotas',
    email: 'geral@padaria.example',
    phone: '210 000 000',
    hasOpenActivity: 'Sim',
    vatRegime: 'Trimestral',
    incomeTax: 'IRC',
    hasEmployees: 'Sim',
    hasWithholding: 'Sim',
    isVatCashBasis: 'Não',
    startedAt: '01/03/2020',
  },
  {
    kind: 'Pessoa singular',
    name: 'Ana Exemplo',
    taxId: '234567813',
    accounting: 'Não organizada',
    socialSecurityNo: '12345678901',
    dateOfBirth: '15/06/1985',
    citizenCardNo: '00000000 0 ZZ4',
    citizenCardExpiresOn: '15/06/2031',
    hasOpenActivity: 'Sim',
    vatRegime: 'Isento',
    incomeTax: 'IRS categoria B',
    hasEmployees: 'Não',
    hasWithholding: 'Não',
    isVatCashBasis: 'Não',
    startedAt: '01/01/2024',
    obligationsFrom: '01/01/2025',
  },
  { kind: 'Pessoa singular', name: 'Rui Exemplo', taxId: '245678123', accounting: 'Não organizada' },
]

export function buildClientTemplate(): Promise<Blob> {
  return buildTemplate(CLIENT_SHEET, EXAMPLES, REMARKS)
}

const INDIVIDUAL_ONLY = ['socialSecurityNo', 'dateOfBirth', 'citizenCardNo', 'citizenCardExpiresOn'] as const
/** The columns of the fiscal profile; all but `obligationsFrom` are required once any of them is filled in. */
const PROFILE_COLUMNS = [
  'hasOpenActivity',
  'vatRegime',
  'incomeTax',
  'hasEmployees',
  'hasWithholding',
  'isVatCashBasis',
  'startedAt',
  'obligationsFrom',
] as const

/**
 * The values each consistency rule reads, by its code. A row with a bad cell still gets the errors of the rules
 * that do not read it.
 */
const RULE_INPUTS: Partial<Record<ErrorCode, readonly (keyof FiscalProfileInput | 'kind')[]>> = {
  'fiscal_profile.open_activity_required_for_company': ['kind', 'hasOpenActivity'],
  'fiscal_profile.vat_regime_requires_open_activity': ['hasOpenActivity', 'vatRegime'],
  'fiscal_profile.income_tax_incompatible_with_kind': ['kind', 'incomeTax'],
  'fiscal_profile.employees_flag_not_allowed_for_individual': ['kind', 'hasEmployees'],
  'fiscal_profile.obligations_from_before_start': ['startedAt', 'obligationsFrom'],
  'fiscal_profile.obligations_from_in_future': ['obligationsFrom'],
}

/** `existing` holds the NIF of every client already saved, archived ones included; `today` is an ISO date. */
export function parseClientRows(
  rows: SheetRow<ClientColumn>[],
  existing: ReadonlySet<string>,
  today: string,
): ImportRow<ImportClientInput>[] {
  /** NIFs of the rows accepted so far. */
  const accepted = new Set<string>()
  return rows.map((row) => {
    const result = parseRow(row, existing, accepted, today)
    if (result.input) accepted.add(result.input.client.taxId)
    return result
  })
}

function parseRow(
  { rowNumber, cells }: SheetRow<ClientColumn>,
  existing: ReadonlySet<string>,
  accepted: ReadonlySet<string>,
  today: string,
): ImportRow<ImportClientInput> {
  const found = new Map<ClientColumn, IssueCode>()
  /** One issue per column: the first one found stands. */
  const report = (key: ClientColumn, code: IssueCode) => {
    if (!found.has(key)) found.set(key, code)
  }
  /** An error cell is not blank. */
  const filled = (key: ClientColumn) => cells[key]?.kind === 'error' || plainText(cells[key]) !== ''
  const mustHave = (key: ClientColumn) => {
    if (!filled(key)) report(key, 'required')
  }
  const option = <V extends string>(key: ClientColumn, labels: Record<V, string>): V | undefined => {
    const value = optionValue(cells[key], labels)
    if (value === 'invalid') report(key, 'not_in_list')
    return value === 'invalid' || value === null ? undefined : value
  }
  const yesNo = (key: ClientColumn) => {
    const value = option(key, YES_NO)
    return value === undefined ? undefined : value === 'true'
  }
  const date = (key: ClientColumn) => {
    const value = dateValue(cells[key])
    if (value === 'invalid') report(key, 'invalid_date')
    return value === 'invalid' || value === null ? undefined : value
  }
  const identifier = (key: ClientColumn) => identifierText(cells[key]) || undefined
  const freeText = (key: ClientColumn) => plainText(cells[key]) || undefined

  for (const { key } of CLIENT_SHEET.columns) if (cells[key]?.kind === 'error') report(key, 'cell_error')

  for (const key of ['kind', 'name', 'taxId', 'accounting'] as const) mustHave(key)
  const kind = option('kind', domain.clientKind)
  if (kind === 'COMPANY') {
    mustHave('legalForm')
    for (const key of INDIVIDUAL_ONLY) if (filled(key)) report(key, 'not_allowed')
  }
  if (kind === 'INDIVIDUAL' && filled('legalForm')) report('legalForm', 'not_allowed')
  const legalForm = option('legalForm', domain.legalForm)

  const taxId = identifier('taxId')
  const shared = {
    name: freeText('name'),
    taxId,
    accounting: option('accounting', domain.accounting),
    email: freeText('email'),
    phone: freeText('phone'),
    notes: freeText('notes'),
  }
  // With no usable Tipo the row is refused anyway; checking it as an individual still reports its other fields.
  const client = createClientSchema.safeParse(
    kind === 'COMPANY'
      ? { kind, legalForm, ...shared }
      : {
          kind: 'INDIVIDUAL',
          socialSecurityNo: identifier('socialSecurityNo'),
          dateOfBirth: date('dateOfBirth'),
          citizenCardNo: identifier('citizenCardNo'),
          citizenCardExpiresOn: date('citizenCardExpiresOn'),
          ...shared,
        },
  )
  for (const issue of client.error?.issues ?? []) report(issue.path.at(-1) as ClientColumn, 'invalid')

  let fiscalProfile: FiscalProfileInput | null = null
  if (PROFILE_COLUMNS.some(filled)) {
    for (const key of PROFILE_COLUMNS) if (key !== 'obligationsFrom') mustHave(key)
    const from = date('obligationsFrom')
    const values = {
      hasOpenActivity: yesNo('hasOpenActivity'),
      vatRegime: option('vatRegime', domain.vatRegime),
      incomeTax: option('incomeTax', domain.incomeTax),
      hasEmployees: yesNo('hasEmployees'),
      hasWithholding: yesNo('hasWithholding'),
      isVatCashBasis: yesNo('isVatCashBasis'),
      startedAt: date('startedAt'),
      // Blank means "from the start"; a bad cell is left unparsed, like any other.
      obligationsFrom: found.has('obligationsFrom') ? undefined : (from ?? null),
    }
    const profile = fiscalProfileInputSchema.safeParse(values)
    for (const issue of profile.error?.issues ?? []) report(issue.path.at(-1) as ClientColumn, 'invalid')
    fiscalProfile = profile.data ?? null

    // The stand-ins only complete the object: RULE_INPUTS drops every rule that read one. The empty start date
    // sorts before any other, so it does not hide an "obligations from" in the future.
    const candidate: FiscalProfileInput = {
      hasOpenActivity: values.hasOpenActivity ?? false,
      vatRegime: values.vatRegime ?? 'NOT_APPLICABLE',
      incomeTax: values.incomeTax ?? 'CIT',
      hasEmployees: values.hasEmployees ?? false,
      hasWithholding: values.hasWithholding ?? false,
      isVatCashBasis: values.isVatCashBasis ?? false,
      startedAt: values.startedAt ?? '',
      obligationsFrom: values.obligationsFrom ?? null,
    }
    const parsed = (key: keyof FiscalProfileInput | 'kind') =>
      key === 'kind' ? kind !== undefined : values[key] !== undefined
    for (const code of checkFiscalProfileConsistency(kind ?? 'COMPANY', candidate, today)) {
      const field = FISCAL_PROFILE_FIELD_FOR_CODE[code]
      // A rule missing from RULE_INPUTS is reported only when the whole profile parsed.
      if (field && (RULE_INPUTS[code]?.every(parsed) ?? (profile.success && parsed('kind')))) report(field, code)
    }
  }

  if (taxId && existing.has(taxId)) report('taxId', 'already_exists')
  if (taxId && accepted.has(taxId)) report('taxId', 'duplicate_in_file')

  const issues = CLIENT_SHEET.columns.flatMap(({ key, header }) => {
    const code = found.get(key)
    return code ? [{ header, code }] : []
  })
  const input = issues.length === 0 && client.success ? { client: client.data, fiscalProfile } : null
  const past = input?.fiscalProfile?.obligationsFrom === null && input.fiscalProfile.startedAt < today

  return {
    rowNumber,
    title: plainText(cells.name) || (taxId ?? ''),
    input,
    issues,
    warnings: past ? [{ header: 'Início', code: 'past_obligations' }] : [],
  }
}
