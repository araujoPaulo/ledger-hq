import ExcelJS from 'exceljs'
import type { ClientResponse } from '../clients/api'
import { overflowingNotes } from '../import/test-note-box'
import { FORMAL, templateText } from '../import/test-template-text'
import { readSheet, type Cell, type SheetRow } from '../import/sheet'
import type { CredentialResponse, PlatformResponse } from './api'
import { buildCredentialTemplate, credentialSheet, parseCredentialRows, type CredentialColumn } from './credentialImport'

type Values = Partial<Record<CredentialColumn, string | Cell>>

const text = (value: string): Cell => ({ kind: 'text', text: value })
const number = (value: number): Cell => ({ kind: 'number', value })
const DATE: Cell = { kind: 'date', iso: '2020-01-01' }

function sheetRow(values: Values, rowNumber = 2): SheetRow<CredentialColumn> {
  const cells: SheetRow<CredentialColumn>['cells'] = {}
  for (const [key, value] of Object.entries(values) as [CredentialColumn, string | Cell][]) {
    cells[key] = typeof value === 'string' ? text(value) : value
  }
  return { rowNumber, cells }
}

function client(id: string, taxId: string, archivedAt: string | null = null): ClientResponse {
  return {
    id,
    kind: 'COMPANY',
    name: 'Padaria Exemplo, Lda',
    taxId,
    accounting: 'ORGANIZED',
    email: null,
    phone: null,
    notes: null,
    legalForm: 'LDA',
    socialSecurityNo: null,
    dateOfBirth: null,
    citizenCardNo: null,
    citizenCardExpiresOn: null,
    citizenCardNotifiedOn: null,
    archivedAt,
  }
}

const platform = (id: string, name: string, authKind: PlatformResponse['authKind'] = 'PASSWORD') => ({
  id,
  name,
  url: null,
  authKind,
})

const CLIENTS = [client('c1', '509012345'), client('c2', '234567813', '2026-01-01T00:00:00.000Z')]
const PLATFORMS: PlatformResponse[] = [
  platform('p1', 'Portal das Finanças'),
  platform('p2', 'Segurança Social', 'PASSWORD_OTP'),
  platform('p3', 'Cartão Digital', 'CERTIFICATE'),
]
const saved = (label: string): CredentialResponse => ({
  id: 's1',
  clientId: 'c1',
  platformId: 'p1',
  label,
  updatedAt: '2026-01-01T00:00:00.000Z',
  ciphertext: '',
  iv: '',
})

const ROW: Values = { taxId: '509012345', platform: 'Portal das Finanças', password: 'inventada-1' }

function parseAll(rows: Values[], credentials: CredentialResponse[] = [], platforms = PLATFORMS) {
  return parseCredentialRows(
    rows.map((values, index) => sheetRow(values, index + 2)),
    { clients: CLIENTS, platforms, credentials },
  )
}
function parse(values: Values, credentials?: CredentialResponse[], platforms?: PlatformResponse[]) {
  const [row] = parseAll([values], credentials, platforms)
  if (!row) throw new Error('no row')
  return row
}
const issuesOf = (values: Values, credentials?: CredentialResponse[]) => parse(values, credentials).issues

describe('credentialSheet', () => {
  it('defines the six columns of the spec, with the platforms as options', () => {
    const sheet = credentialSheet(PLATFORMS)
    expect(sheet.sheetName).toBe('Credenciais')
    expect(sheet.columns.map((c) => [c.key, c.header, c.requirement, c.format, c.options])).toEqual([
      ['taxId', 'NIF do cliente', 'required', 'text', undefined],
      ['platform', 'Plataforma', 'required', 'text', PLATFORMS.map((p) => p.name)],
      ['password', 'Senha', 'required', 'text', undefined],
      ['label', 'Etiqueta', 'optional', 'text', undefined],
      ['username', 'Utilizador', 'optional', 'text', undefined],
      ['totpSecret', 'Segredo TOTP', 'optional', 'text', undefined],
    ])
  })

  it('says on each header when the column is required', () => {
    for (const column of credentialSheet(PLATFORMS).columns) {
      expect(column.note, column.key).toMatch(column.requirement === 'required' ? /^Obrigatório\./ : /^Opcional\./)
    }
  })
})

describe('parseCredentialRows', () => {
  it('turns a full row into an item, trimming all but the password', () => {
    const row = parse({
      taxId: '509 012 345',
      platform: 'Segurança Social',
      password: 'inventada-1',
      label: '  Conta principal ',
      username: ' ana ',
      totpSecret: ' JBSWY3DPEHPK3PXP ',
    })
    expect(row).toEqual({
      rowNumber: 2,
      title: '509012345 · Segurança Social · Conta principal',
      issues: [],
      warnings: [],
      input: {
        clientId: 'c1',
        platformId: 'p2',
        label: 'Conta principal',
        item: { password: 'inventada-1', username: 'ana', totpSecret: 'JBSWY3DPEHPK3PXP' },
      },
    })
  })

  it('leaves an empty username and TOTP secret out of the item', () => {
    expect(parse({ ...ROW, username: '  ', totpSecret: '' }).input?.item).toStrictEqual({ password: 'inventada-1' })
  })

  it('keeps the password exactly, spaces included', () => {
    for (const password of ['  a b ', '=1+1', '   ']) {
      expect(parse({ ...ROW, password }).input?.item.password).toBe(password)
    }
  })

  it('warns about a password, username or TOTP secret stored as a number, and keeps its digits', () => {
    const row = parse({ ...ROW, password: number(123400), username: number(509012345), totpSecret: number(234567) })
    expect(row.input?.item).toEqual({ password: '123400', username: '509012345', totpSecret: '234567' })
    expect(row.warnings).toEqual(
      ['Senha', 'Utilizador', 'Segredo TOTP'].map((header) => ({ header, code: 'value_was_number' })),
    )
    expect(row.issues).toEqual([])
  })

  it('takes a label stored as a number without a warning', () => {
    const row = parse({ ...ROW, label: number(12.5) })
    expect(row.input?.label).toBe('12.5')
    expect([row.issues, row.warnings]).toEqual([[], []])
  })

  it('accepts a number of up to 15 digits', () => {
    for (const value of [0, 999999999999999]) {
      expect(parse({ ...ROW, password: number(value) }).input?.item.password).toBe(String(value))
    }
  })

  it('refuses a number that has certainly lost what was typed', () => {
    for (const value of [1e21, 0.0000001, 12.5, -5, 1e15]) {
      const row = parse({ ...ROW, password: number(value), username: number(value), totpSecret: number(value) })
      expect(row.issues, String(value)).toEqual(
        ['Senha', 'Utilizador', 'Segredo TOTP'].map((header) => ({ header, code: 'invalid' })),
      )
      expect(row.warnings, String(value)).toEqual([])
      expect(row.input).toBeNull()
    }
  })

  it('refuses a password, username or TOTP secret stored as a boolean, which reads as text in Etiqueta', () => {
    const boolean: Cell = { kind: 'boolean', value: true }
    const refused = parse({ ...ROW, password: boolean, username: boolean, totpSecret: boolean })
    expect(refused.issues).toEqual(
      ['Senha', 'Utilizador', 'Segredo TOTP'].map((header) => ({ header, code: 'invalid' })),
    )
    expect(refused.input).toBeNull()
    expect(parse({ ...ROW, label: boolean }).input?.label).toBe('true')
  })

  it('refuses a password stored as a date', () => {
    const row = parse({ ...ROW, password: DATE })
    expect(row.issues).toEqual([{ header: 'Senha', code: 'invalid' }])
    expect(row.input).toBeNull()
  })

  it('refuses a date in Etiqueta, Utilizador or Segredo TOTP', () => {
    expect(issuesOf({ ...ROW, label: DATE, username: DATE, totpSecret: DATE })).toEqual(
      ['Etiqueta', 'Utilizador', 'Segredo TOTP'].map((header) => ({ header, code: 'invalid' })),
    )
  })

  it('reports an error cell on its column', () => {
    const error: Cell = { kind: 'error' }
    const all = { taxId: error, platform: error, password: error, label: error, username: error, totpSecret: error }
    expect(issuesOf(all)).toEqual(
      credentialSheet(PLATFORMS).columns.map(({ header }) => ({ header, code: 'cell_error' })),
    )
  })

  it('refuses an empty password on every kind of platform', () => {
    for (const { name } of PLATFORMS) {
      expect(issuesOf({ taxId: '509012345', platform: name }), name).toEqual([{ header: 'Senha', code: 'required' }])
    }
  })

  it('refuses an empty NIF and Plataforma', () => {
    expect(issuesOf({ password: 'inventada-1' })).toEqual([
      { header: 'NIF do cliente', code: 'required' },
      { header: 'Plataforma', code: 'required' },
    ])
  })

  it('refuses values that are too long, each on its column', () => {
    expect(
      issuesOf({
        ...ROW,
        password: 'x'.repeat(501),
        label: 'x'.repeat(201),
        username: 'x'.repeat(201),
        totpSecret: 'x'.repeat(201),
      }),
    ).toEqual(['Senha', 'Etiqueta', 'Utilizador', 'Segredo TOTP'].map((header) => ({ header, code: 'invalid' })))
    expect(issuesOf({ ...ROW, password: 'x'.repeat(500), label: 'x'.repeat(200) })).toEqual([])
  })

  it('uses the platform name when Etiqueta is empty', () => {
    const row = parse({ ...ROW, platform: 'portal das finanças', label: '  ' })
    expect(row.input?.label).toBe('Portal das Finanças')
    expect(row.title).toBe('509012345 · Portal das Finanças · Portal das Finanças')
  })

  it('finds the platform ignoring case and spaces', () => {
    expect(parse({ ...ROW, platform: '  SEGURANÇA social ' }).input?.platformId).toBe('p2')
  })

  it('prefers the exact name when two platforms differ only in case', () => {
    const twins = [platform('a', 'Banco'), platform('b', 'BANCO')]
    const idOf = (name: string) => parse({ ...ROW, platform: name }, [], twins).input?.platformId
    expect([idOf('BANCO'), idOf(' Banco '), idOf('banco')]).toEqual(['b', 'a', 'a'])
  })

  it('refuses an unknown client, an archived client and an unknown platform', () => {
    expect(issuesOf({ ...ROW, taxId: '245678123' })).toEqual([{ header: 'NIF do cliente', code: 'client_not_found' }])
    expect(issuesOf({ ...ROW, taxId: '234567813' })).toEqual([{ header: 'NIF do cliente', code: 'client_archived' }])
    const row = parse({ ...ROW, platform: 'Outra' })
    expect(row.issues).toEqual([{ header: 'Plataforma', code: 'platform_not_found' }])
    expect(row.title).toBe('509012345 · Outra')
  })

  it('refuses a client, platform and label already saved, or earlier in the file', () => {
    expect(issuesOf({ ...ROW, label: ' Conta ' }, [saved('Conta')])).toEqual([
      { header: 'Etiqueta', code: 'already_exists' },
    ])
    expect(issuesOf(ROW, [saved('Portal das Finanças')])).toEqual([{ header: 'Etiqueta', code: 'already_exists' }])
    // Labels are compared exactly, as the database does.
    expect(issuesOf({ ...ROW, label: 'conta' }, [saved('Conta')])).toEqual([])

    const rows = parseAll([
      { ...ROW, password: DATE },
      ROW,
      { ...ROW, label: 'Portal das Finanças' },
      { ...ROW, label: 'Outra' },
      { ...ROW, platform: 'Segurança Social' },
    ])
    expect(rows.map((row) => row.issues)).toEqual([
      [{ header: 'Senha', code: 'invalid' }],
      [],
      [{ header: 'Etiqueta', code: 'duplicate_in_file' }],
      [],
      [],
    ])
  })

  it('never puts the password or TOTP secret in the title, issues or warnings', () => {
    const password = 'segredo-inventado-senha'
    const totpSecret = 'SEGREDOINVENTADOTOTP'
    const secrets = { ...ROW, password, totpSecret }
    const rows = parseAll(
      [
        secrets,
        secrets,
        { ...secrets, taxId: '1', platform: 'Outra', label: DATE },
        { ...secrets, password: password.repeat(30), totpSecret: totpSecret.repeat(30) },
        { ...secrets, label: 'Nova', password: number(987654321) },
      ],
      [saved('Conta')],
    )
    const shown = JSON.stringify(rows.map(({ input: _, ...rest }) => rest))
    for (const secret of [password, totpSecret, '987654321']) expect(shown).not.toContain(secret)
  })
})

describe('buildCredentialTemplate', () => {
  async function load() {
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(await (await buildCredentialTemplate(PLATFORMS)).arrayBuffer())
    return workbook
  }

  async function readBack(workbook: ExcelJS.Workbook) {
    const read = await readSheet((await workbook.xlsx.writeBuffer()) as ArrayBuffer, credentialSheet(PLATFORMS))
    if (!read.ok) throw new Error(read.problem.code)
    return parseCredentialRows(read.rows, { clients: CLIENTS, platforms: PLATFORMS, credentials: [] })
  }

  it('keeps a password, spaces included, through a real workbook', async () => {
    const workbook = await load()
    const passwords = ['  a b ', '   ', '=1+1', '00123']
    passwords.forEach((password, index) => {
      const row = workbook.getWorksheet('Credenciais')?.getRow(index + 2)
      if (!row) throw new Error('missing sheet')
      row.values = ['509012345', 'Portal das Finanças', password, `Conta ${index}`]
    })
    const rows = await readBack(workbook)
    expect(rows.map((row) => row.input?.item.password)).toEqual(passwords)
  })

  it('refuses a password that Excel turned into a boolean', async () => {
    const workbook = await load()
    const row = workbook.getWorksheet('Credenciais')?.getRow(2)
    if (!row) throw new Error('missing sheet')
    row.values = ['509012345', 'Portal das Finanças', true]
    expect((await readBack(workbook))[0]?.issues).toEqual([{ header: 'Senha', code: 'invalid' }])
  })

  it('builds a template whose own examples parse with no issues', async () => {
    const workbook = await load()
    const instructions = workbook.getWorksheet('Instruções')
    const data = workbook.getWorksheet('Credenciais')
    if (!instructions || !data) throw new Error('missing sheet')

    let examplesFrom = 0
    instructions.eachRow((row, rowNumber) => {
      if (row.getCell(1).value === 'NIF do cliente *') examplesFrom = rowNumber + 1
    })
    expect(examplesFrom).toBeGreaterThan(0)
    for (let index = 0; index < 2; index++) {
      credentialSheet(PLATFORMS).columns.forEach((_, column) => {
        data.getCell(index + 2, column + 1).value = instructions.getCell(examplesFrom + index, column + 1).value
      })
    }

    const rows = await readBack(workbook)
    expect(rows.map((row) => row.issues)).toEqual([[], []])
    expect(rows.map((row) => row.input?.item.password)).toEqual(['a-tua-senha', 'a-tua-senha'])
  })

  it('tells the user to delete the file after importing', async () => {
    const lines: string[] = []
    ;(await load()).getWorksheet('Instruções')?.eachRow((row) => lines.push(String(row.getCell(1).value)))
    expect(lines.some((line) => /apaga este ficheiro e as cópias/i.test(line))).toBe(true)
  })

  it('keeps every note short enough for its box', async () => {
    expect(overflowingNotes((await load()).getWorksheet('Credenciais')!)).toEqual([])
  })

  it('addresses the user informally', async () => {
    const written = await templateText(await buildCredentialTemplate(PLATFORMS))
    expect(written).toContain('Preenche a folha «Credenciais»')
    expect(written).not.toMatch(FORMAL)
  })
})
