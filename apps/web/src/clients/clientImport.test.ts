import ExcelJS from 'exceljs'
import domain from '../i18n/locales/pt/domain.json'
import { dateValue, identifierText, optionValue, plainText } from '../import/rows'
import { overflowingNotes } from '../import/test-note-box'
import { FORMAL, templateText } from '../import/test-template-text'
import { readSheet, type Cell, type SheetRow } from '../import/sheet'
import { buildClientTemplate, CLIENT_SHEET, parseClientRows, type ClientColumn } from './clientImport'

const TODAY = '2026-12-22'
type Values = Partial<Record<ClientColumn, string | Cell>>

const text = (value: string): Cell => ({ kind: 'text', text: value })

function sheetRow(values: Values, rowNumber = 2): SheetRow<ClientColumn> {
  const cells: SheetRow<ClientColumn>['cells'] = {}
  for (const [key, value] of Object.entries(values) as [ClientColumn, string | Cell][]) {
    cells[key] = typeof value === 'string' ? text(value) : value
  }
  return { rowNumber, cells }
}

const COMPANY: Values = {
  kind: 'Empresa',
  name: 'Padaria Exemplo, Lda',
  taxId: '509012345',
  accounting: 'Organizada',
  legalForm: 'Sociedade por quotas',
}
const INDIVIDUAL: Values = {
  kind: 'Pessoa singular',
  name: 'Ana Exemplo',
  taxId: '234567813',
  accounting: 'Não organizada',
}
const PROFILE: Values = {
  hasOpenActivity: 'Sim',
  vatRegime: 'Trimestral',
  incomeTax: 'IRS categoria B',
  hasEmployees: 'Não',
  hasWithholding: 'Sim',
  isVatCashBasis: 'Não',
  startedAt: '22/12/2026',
}
const COMPANY_PROFILE: Values = { ...PROFILE, incomeTax: 'IRC', hasEmployees: 'Sim' }

function parse(values: Values, existing: string[] = []) {
  const [row] = parseClientRows([sheetRow(values)], new Set(existing), TODAY)
  if (!row) throw new Error('no row')
  return row
}
const issuesOf = (values: Values, existing?: string[]) => parse(values, existing).issues

describe('cell values', () => {
  it('reads identifiers without any whitespace, and numbers as digits', () => {
    expect(identifierText(text(' 501 442\u00a0600 '))).toBe('501442600')
    expect(identifierText({ kind: 'number', value: 12345678901 })).toBe('12345678901')
    expect(identifierText(undefined)).toBe('')
  })

  it('trims plain text', () => {
    expect(plainText(text('  Ana Exemplo '))).toBe('Ana Exemplo')
    expect(plainText({ kind: 'number', value: 912345678 })).toBe('912345678')
    expect(plainText(undefined)).toBe('')
  })

  it('reads a date cell or dd/mm/aaaa text, and nothing else', () => {
    expect(dateValue({ kind: 'date', iso: '2020-02-29' })).toBe('2020-02-29')
    expect(dateValue(text(' 29/02/2020 '))).toBe('2020-02-29')
    expect(dateValue(undefined)).toBeNull()
    expect(dateValue(text('  '))).toBeNull()
    for (const wrong of ['31/02/2020', '29/02/2021', '00/01/2020', '01/13/2020', '2020-01-01', '1/2/20']) {
      expect(dateValue(text(wrong)), wrong).toBe('invalid')
    }
    expect(dateValue({ kind: 'number', value: 43831 })).toBe('invalid')
    expect(dateValue({ kind: 'error' })).toBe('invalid')
  })

  it('maps a label to its value', () => {
    const labels = { A: 'Não organizada', B: 'Outra' }
    expect(optionValue(text('  NÃO  ORGANIZADA '), labels)).toBe('A')
    expect(optionValue(undefined, labels)).toBeNull()
    expect(optionValue(text('A'), labels)).toBe('invalid')
    expect(optionValue({ kind: 'number', value: 1 }, labels)).toBe('invalid')
    expect(optionValue({ kind: 'date', iso: '2020-01-01' }, labels)).toBe('invalid')
  })
})

describe('CLIENT_SHEET', () => {
  it('defines the 20 columns of the spec, in order, with their requirement', () => {
    expect(CLIENT_SHEET.sheetName).toBe('Clientes')
    expect(CLIENT_SHEET.columns.map((c) => [c.key, c.header, c.requirement, c.format])).toEqual([
      ['kind', 'Tipo', 'required', 'text'],
      ['name', 'Nome', 'required', 'text'],
      ['taxId', 'NIF', 'required', 'text'],
      ['accounting', 'Contabilidade', 'required', 'text'],
      ['legalForm', 'Forma jurídica', 'conditional', 'text'],
      ['socialSecurityNo', 'NISS', 'optional', 'text'],
      ['dateOfBirth', 'Data de nascimento', 'optional', 'date'],
      ['citizenCardNo', 'Cartão de cidadão', 'optional', 'text'],
      ['citizenCardExpiresOn', 'Validade do cartão', 'optional', 'date'],
      ['email', 'Email', 'optional', 'text'],
      ['phone', 'Telefone', 'optional', 'text'],
      ['notes', 'Notas', 'optional', 'text'],
      ['hasOpenActivity', 'Atividade aberta', 'conditional', 'text'],
      ['vatRegime', 'Regime de IVA', 'conditional', 'text'],
      ['incomeTax', 'Imposto sobre o rendimento', 'conditional', 'text'],
      ['hasEmployees', 'Tem empregados', 'conditional', 'text'],
      ['hasWithholding', 'Faz retenções na fonte', 'conditional', 'text'],
      ['isVatCashBasis', 'IVA de caixa', 'conditional', 'text'],
      ['startedAt', 'Início', 'conditional', 'date'],
      ['obligationsFrom', 'Gerar obrigações desde', 'optional', 'date'],
    ])
  })

  it('takes its option labels from the Portuguese domain translations', () => {
    const options = Object.fromEntries(CLIENT_SHEET.columns.flatMap((c) => (c.options ? [[c.key, c.options]] : [])))
    const yesNo = ['Sim', 'Não']
    expect(options).toEqual({
      kind: Object.values(domain.clientKind),
      accounting: Object.values(domain.accounting),
      legalForm: Object.values(domain.legalForm),
      hasOpenActivity: yesNo,
      vatRegime: Object.values(domain.vatRegime),
      incomeTax: Object.values(domain.incomeTax),
      hasEmployees: yesNo,
      hasWithholding: yesNo,
      isVatCashBasis: yesNo,
    })
  })

  it('says on each header when the column is required', () => {
    const opening = { required: /^Obrigatório\./, conditional: /^Obrigatório (para|com)/, optional: /^Opcional/ }
    for (const column of CLIENT_SHEET.columns) expect(column.note, column.key).toMatch(opening[column.requirement])
  })
})

describe('parseClientRows', () => {
  it('accepts a company, an individual with a profile and an individual without', () => {
    const rows = parseClientRows(
      [
        sheetRow(COMPANY, 2),
        sheetRow(
          {
            ...INDIVIDUAL,
            ...PROFILE,
            socialSecurityNo: '12345678901',
            dateOfBirth: { kind: 'date', iso: '1980-02-01' },
            citizenCardNo: '00000000 0 ZZ4',
            citizenCardExpiresOn: '01/02/2030',
            email: 'ana@exemplo.pt',
            phone: '912 345 678',
            notes: 'Nota',
          },
          3,
        ),
        sheetRow({ ...INDIVIDUAL, name: 'Rui Exemplo', taxId: '245678123' }, 5),
      ],
      new Set(),
      TODAY,
    )
    expect(rows).toEqual([
      {
        rowNumber: 2,
        title: 'Padaria Exemplo, Lda',
        issues: [],
        warnings: [],
        input: {
          client: {
            kind: 'COMPANY',
            name: 'Padaria Exemplo, Lda',
            taxId: '509012345',
            accounting: 'ORGANIZED',
            legalForm: 'LDA',
          },
          fiscalProfile: null,
        },
      },
      {
        rowNumber: 3,
        title: 'Ana Exemplo',
        issues: [],
        warnings: [],
        input: {
          client: {
            kind: 'INDIVIDUAL',
            name: 'Ana Exemplo',
            taxId: '234567813',
            accounting: 'SIMPLIFIED',
            socialSecurityNo: '12345678901',
            dateOfBirth: '1980-02-01',
            citizenCardNo: '000000000ZZ4',
            citizenCardExpiresOn: '2030-02-01',
            email: 'ana@exemplo.pt',
            phone: '912 345 678',
            notes: 'Nota',
          },
          fiscalProfile: {
            hasOpenActivity: true,
            vatRegime: 'QUARTERLY',
            incomeTax: 'PIT_CATEGORY_B',
            hasEmployees: false,
            hasWithholding: true,
            isVatCashBasis: false,
            startedAt: '2026-12-22',
            obligationsFrom: null,
          },
        },
      },
      expect.objectContaining({ rowNumber: 5, issues: [] }),
    ])
  })

  it('accepts a NIF as a number and with normal or non-breaking spaces', () => {
    for (const taxId of [{ kind: 'number', value: 501442600 } as const, '501 442 600', '501\u00a0442\u00a0600']) {
      expect(parse({ ...COMPANY, taxId }).input?.client.taxId).toBe('501442600')
    }
  })

  it('accepts a citizen card with spaces and refuses a wrong check digit', () => {
    const card = (citizenCardNo: string) => parse({ ...INDIVIDUAL, citizenCardNo })
    expect(card('00000000 0 zz4').input?.client).toMatchObject({ citizenCardNo: '000000000ZZ4' })
    expect(card('00000000 0 ZZ5').issues).toEqual([{ header: 'Cartão de cidadão', code: 'invalid' }])
    expect(card('00000000 0 ZZ5').input).toBeNull()
  })

  it('matches Sim, Não and list values ignoring case and spaces', () => {
    const row = parse({
      ...INDIVIDUAL,
      ...PROFILE,
      kind: ' pessoa SINGULAR ',
      hasOpenActivity: 'SIM',
      hasEmployees: ' não ',
      vatRegime: 'trimestral',
    })
    expect(row.issues).toEqual([])
    expect(row.input?.fiscalProfile).toMatchObject({ hasOpenActivity: true, hasEmployees: false })
  })

  it('refuses a value that is not in the list, whatever the cell type', () => {
    expect(
      issuesOf({
        ...INDIVIDUAL,
        ...PROFILE,
        accounting: 'Simplificada',
        hasEmployees: { kind: 'number', value: 0 },
        vatRegime: { kind: 'date', iso: '2020-01-01' },
      }),
    ).toEqual([
      { header: 'Contabilidade', code: 'not_in_list' },
      { header: 'Regime de IVA', code: 'not_in_list' },
      { header: 'Tem empregados', code: 'not_in_list' },
    ])
  })

  it('reads dd/mm/aaaa text and refuses 31/02/2020', () => {
    expect(parse({ ...INDIVIDUAL, dateOfBirth: '29/02/2020' }).input?.client).toMatchObject({
      dateOfBirth: '2020-02-29',
    })
    expect(
      issuesOf({ ...INDIVIDUAL, ...PROFILE, dateOfBirth: '31/02/2020', startedAt: { kind: 'number', value: 43831 } }),
    ).toEqual([
      { header: 'Data de nascimento', code: 'invalid_date' },
      { header: 'Início', code: 'invalid_date' },
    ])
  })

  it('lists every issue of a row, each with its header', () => {
    const row = parse({ ...COMPANY, name: '  ', taxId: '509012346' })
    expect(row.issues).toEqual([
      { header: 'Nome', code: 'required' },
      { header: 'NIF', code: 'invalid' },
    ])
    expect(row.input).toBeNull()
    expect(row.title).toBe('509012346')
  })

  it('still checks the other fields when Tipo is missing or unknown', () => {
    expect(issuesOf({ ...COMPANY, kind: '', taxId: '1', email: 'x' })).toEqual([
      { header: 'Tipo', code: 'required' },
      { header: 'NIF', code: 'invalid' },
      { header: 'Email', code: 'invalid' },
    ])
    expect(issuesOf({ ...INDIVIDUAL, kind: 'Sociedade' })).toEqual([{ header: 'Tipo', code: 'not_in_list' }])
    expect(issuesOf({ ...INDIVIDUAL, kind: '', legalForm: 'Cooperativa' })).toEqual([
      { header: 'Tipo', code: 'required' },
      { header: 'Forma jurídica', code: 'not_in_list' },
    ])
  })

  it('reports an error cell once, on its column', () => {
    const error: Cell = { kind: 'error' }
    expect(issuesOf({ ...COMPANY, name: error, legalForm: error })).toEqual([
      { header: 'Nome', code: 'cell_error' },
      { header: 'Forma jurídica', code: 'cell_error' },
    ])
    expect(issuesOf({ ...COMPANY, dateOfBirth: error })).toEqual([{ header: 'Data de nascimento', code: 'cell_error' }])
    // An error cell is not blank, so it makes a profile row.
    expect(issuesOf({ ...INDIVIDUAL, obligationsFrom: error }).map((i) => i.code)).toEqual([
      ...Array<string>(7).fill('required'),
      'cell_error',
    ])
  })

  it('requires Forma jurídica for a company and refuses it for an individual', () => {
    expect(issuesOf({ ...COMPANY, legalForm: '' })).toEqual([{ header: 'Forma jurídica', code: 'required' }])
    expect(issuesOf({ ...INDIVIDUAL, legalForm: 'Outra' })).toEqual([{ header: 'Forma jurídica', code: 'not_allowed' }])
  })

  it('refuses NISS, birth date and citizen card for a company', () => {
    expect(
      issuesOf({
        ...COMPANY,
        socialSecurityNo: '12345678901',
        dateOfBirth: '01/02/1980',
        citizenCardNo: '00000000 0 ZZ4',
        citizenCardExpiresOn: '31/02/2030',
      }),
    ).toEqual(
      ['NISS', 'Data de nascimento', 'Cartão de cidadão', 'Validade do cartão'].map((header) => ({
        header,
        code: 'not_allowed',
      })),
    )
  })

  it('creates no profile when its eight columns are empty', () => {
    const row = parse({ ...INDIVIDUAL, hasOpenActivity: ' ', startedAt: '' })
    expect(row.issues).toEqual([])
    expect(row.input?.fiscalProfile).toBeNull()
  })

  it('requires the seven mandatory profile columns once any profile column is filled in', () => {
    expect(issuesOf({ ...INDIVIDUAL, obligationsFrom: '01/01/2026' })).toEqual(
      [
        'Atividade aberta',
        'Regime de IVA',
        'Imposto sobre o rendimento',
        'Tem empregados',
        'Faz retenções na fonte',
        'IVA de caixa',
        'Início',
      ].map((header) => ({ header, code: 'required' })),
    )
  })

  it('reports each consistency rule on its own column', () => {
    expect(
      issuesOf({ ...COMPANY, ...COMPANY_PROFILE, hasOpenActivity: 'Não', incomeTax: 'IRS categoria B' }),
    ).toEqual([
      { header: 'Atividade aberta', code: 'fiscal_profile.open_activity_required_for_company' },
      { header: 'Regime de IVA', code: 'fiscal_profile.vat_regime_requires_open_activity' },
      { header: 'Imposto sobre o rendimento', code: 'fiscal_profile.income_tax_incompatible_with_kind' },
    ])
    expect(issuesOf({ ...INDIVIDUAL, ...PROFILE, hasEmployees: 'Sim', obligationsFrom: '21/12/2026' })).toEqual([
      { header: 'Tem empregados', code: 'fiscal_profile.employees_flag_not_allowed_for_individual' },
      { header: 'Gerar obrigações desde', code: 'fiscal_profile.obligations_from_before_start' },
    ])
    expect(issuesOf({ ...INDIVIDUAL, ...PROFILE, obligationsFrom: '23/12/2026' })).toEqual([
      { header: 'Gerar obrigações desde', code: 'fiscal_profile.obligations_from_in_future' },
    ])
  })

  it('reports the consistency rules that a bad profile cell does not affect', () => {
    for (const [startedAt, code] of [
      ['', 'required'],
      ['1/2/2020', 'invalid_date'],
    ] as const) {
      expect(issuesOf({ ...INDIVIDUAL, ...PROFILE, incomeTax: 'IRC', hasEmployees: 'Sim', startedAt })).toEqual([
        { header: 'Imposto sobre o rendimento', code: 'fiscal_profile.income_tax_incompatible_with_kind' },
        { header: 'Tem empregados', code: 'fiscal_profile.employees_flag_not_allowed_for_individual' },
        { header: 'Início', code },
      ])
    }
    expect(issuesOf({ ...INDIVIDUAL, ...PROFILE, startedAt: '', obligationsFrom: '23/12/2026' })).toEqual([
      { header: 'Início', code: 'required' },
      { header: 'Gerar obrigações desde', code: 'fiscal_profile.obligations_from_in_future' },
    ])
  })

  it('reports the rules that do not depend on Tipo when it is unknown', () => {
    expect(
      issuesOf({
        ...INDIVIDUAL,
        ...PROFILE,
        kind: 'Sociedade',
        hasOpenActivity: 'Não',
        incomeTax: 'IRC',
        hasEmployees: 'Sim',
      }),
    ).toEqual([
      { header: 'Tipo', code: 'not_in_list' },
      { header: 'Regime de IVA', code: 'fiscal_profile.vat_regime_requires_open_activity' },
    ])
  })

  it.each<[string, Values, string, string]>([
    ['open activity', { ...COMPANY, ...COMPANY_PROFILE, hasOpenActivity: '' }, 'Atividade aberta', 'required'],
    ['VAT regime', { ...INDIVIDUAL, ...PROFILE, hasOpenActivity: 'Não', vatRegime: 'x' }, 'Regime de IVA', 'not_in_list'],
    ['income tax', { ...COMPANY, ...COMPANY_PROFILE, incomeTax: '' }, 'Imposto sobre o rendimento', 'required'],
    ['employees', { ...INDIVIDUAL, ...PROFILE, hasEmployees: 'x' }, 'Tem empregados', 'not_in_list'],
    ['start', { ...INDIVIDUAL, ...PROFILE, startedAt: 'x', obligationsFrom: '01/01/2020' }, 'Início', 'invalid_date'],
    ['obligations from', { ...INDIVIDUAL, ...PROFILE, obligationsFrom: 'x' }, 'Gerar obrigações desde', 'invalid_date'],
  ])('gives one issue, and no consistency error, for a bad %s cell', (_, values, header, code) => {
    expect(issuesOf(values)).toEqual([{ header, code }])
  })

  it('refuses an existing NIF', () => {
    const row = parse({ ...COMPANY, taxId: '509 012 345' }, ['509012345'])
    expect(row.issues).toEqual([{ header: 'NIF', code: 'already_exists' }])
    expect(row.input).toBeNull()
  })

  it('lets the first valid row of a repeated NIF in and refuses the later ones', () => {
    const rows = parseClientRows(
      [sheetRow({ ...COMPANY, name: '' }, 2), sheetRow(COMPANY, 3), sheetRow(COMPANY, 4)],
      new Set(),
      TODAY,
    )
    expect(rows.map((row) => row.issues)).toEqual([
      [{ header: 'Nome', code: 'required' }],
      [],
      [{ header: 'NIF', code: 'duplicate_in_file' }],
    ])
    expect(rows.map((row) => row.input !== null)).toEqual([false, true, false])
  })

  it('warns when Início is before today and Gerar obrigações desde is empty, without refusing', () => {
    const profile = (values: Values) => parse({ ...INDIVIDUAL, ...PROFILE, ...values })
    const past = profile({ startedAt: '21/12/2026' })
    expect(past.warnings).toEqual([{ header: 'Início', code: 'past_obligations' }])
    expect(past.issues).toEqual([])
    expect(past.input).not.toBeNull()
    expect(profile({ startedAt: '22/12/2026' }).warnings).toEqual([])
    expect(profile({ startedAt: '21/12/2026', obligationsFrom: '22/12/2026' }).warnings).toEqual([])
  })
})

describe('buildClientTemplate', () => {
  async function load() {
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(await (await buildClientTemplate()).arrayBuffer())
    return workbook
  }

  it('builds a template whose own examples parse with no issues', async () => {
    const workbook = await load()
    const instructions = workbook.getWorksheet('Instruções')
    const data = workbook.getWorksheet('Clientes')
    if (!instructions || !data) throw new Error('missing sheet')

    // The examples are the rows below the second occurrence of the headers, typed into the data sheet as they are.
    let examplesFrom = 0
    instructions.eachRow((row, rowNumber) => {
      if (row.getCell(1).value === 'Tipo *') examplesFrom = rowNumber + 1
    })
    expect(examplesFrom).toBeGreaterThan(0)
    for (let index = 0; index < 3; index++) {
      CLIENT_SHEET.columns.forEach((_, column) => {
        data.getCell(index + 2, column + 1).value = instructions.getCell(examplesFrom + index, column + 1).value
      })
    }

    const read = await readSheet((await workbook.xlsx.writeBuffer()) as ArrayBuffer, CLIENT_SHEET)
    if (!read.ok) throw new Error(read.problem.code)
    const rows = parseClientRows(read.rows, new Set(), TODAY)
    expect(rows.map((row) => row.issues)).toEqual([[], [], []])
    expect(rows.map((row) => [row.input?.client.kind, row.input?.client.taxId, row.input?.fiscalProfile !== null]))
      .toEqual([
        ['COMPANY', '509012345', true],
        ['INDIVIDUAL', '234567813', true],
        ['INDIVIDUAL', '245678123', false],
      ])
    expect(rows[1]?.input?.client).toMatchObject({ citizenCardNo: '000000000ZZ4' })
  })

  it('explains the profile, the existing NIF and past obligations', async () => {
    const workbook = await load()
    const lines: string[] = []
    workbook.getWorksheet('Instruções')?.eachRow((row) => lines.push(String(row.getCell(1).value)))
    const past =
      "Se o início for anterior a hoje e 'Gerar obrigações desde' ficar vazio, a app gera também as obrigações deste ano já passadas."
    expect(lines).toContain(past)
    expect(lines.some((line) => line.includes('perfil fiscal'))).toBe(true)
    expect(lines.some((line) => line.includes('NIF que já exista'))).toBe(true)
  })

  it('warns about past obligations on both date headers, before the date format', () => {
    for (const key of ['startedAt', 'obligationsFrom']) {
      const note = CLIENT_SHEET.columns.find((c) => c.key === key)?.note
      expect(note, key).toMatch(/^(Obrigatório com perfil fiscal|Opcional)\. .*obrigações já passadas\. dd\/mm\/aaaa\.$/)
    }
  })

  it('keeps every note short enough for its box', async () => {
    expect(overflowingNotes((await load()).getWorksheet('Clientes')!)).toEqual([])
  })

  it('addresses the user informally', async () => {
    const written = await templateText(await buildClientTemplate())
    expect(written).toContain('Preenche a folha «Clientes»')
    expect(written).not.toMatch(FORMAL)
  })
})
