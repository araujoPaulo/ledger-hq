import ExcelJS from 'exceljs'
import { MAX_IMPORT_ROWS, readSheet, type SheetSpec } from './sheet'

const spec: SheetSpec<'name' | 'taxId' | 'born'> = {
  sheetName: 'Dados',
  columns: [
    { key: 'name', header: 'Nome', requirement: 'required', format: 'text', note: '' },
    { key: 'taxId', header: 'NIF', requirement: 'required', format: 'text', note: '' },
    { key: 'born', header: 'Data', requirement: 'optional', format: 'date', note: '' },
  ],
}
const HEADERS = ['Nome *', 'NIF *', 'Data']

async function toBytes(workbook: ExcelJS.Workbook): Promise<ArrayBuffer> {
  return (await workbook.xlsx.writeBuffer()) as ArrayBuffer
}

/** A workbook with one sheet, `rows[0]` being Excel row 1. */
function workbookOf(rows: ExcelJS.CellValue[][], sheetName = 'Dados') {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet(sheetName)
  rows.forEach((row, r) => row.forEach((value, c) => (sheet.getCell(r + 1, c + 1).value = value)))
  return { workbook, sheet }
}

const read = async (rows: ExcelJS.CellValue[][]) => readSheet(await toBytes(workbookOf(rows).workbook), spec)

async function readRows(rows: ExcelJS.CellValue[][]) {
  const result = await read(rows)
  if (!result.ok) throw new Error(`refused: ${result.problem.code}`)
  return result.rows
}

const text = (value: string) => ({ kind: 'text', text: value })
const number = (value: number) => ({ kind: 'number', value })
const boolean = (value: boolean) => ({ kind: 'boolean', value })

describe('readSheet', () => {
  it('finds columns by header whatever their order, case, asterisk and spaces', async () => {
    const rows = await readRows([[' data ', 'nif *', 'NOME'], ['d', 't', 'n']])
    expect(rows).toEqual([{ rowNumber: 2, cells: { born: text('d'), taxId: text('t'), name: text('n') } }])
  })

  it('looks the sheet up by name, not by position', async () => {
    const { workbook } = workbookOf([['other']], 'Instruções')
    const sheet = workbook.addWorksheet('Dados')
    sheet.addRow(HEADERS)
    sheet.addRow(['Ana'])
    expect(await readSheet(await toBytes(workbook), spec)).toMatchObject({ ok: true, rows: [{ rowNumber: 2 }] })
  })

  it('keeps Excel row numbers and skips blank rows', async () => {
    const rows = await readRows([HEADERS, ['a'], [], [], ['b']])
    expect(rows.map((row) => row.rowNumber)).toEqual([2, 5])
  })

  it('treats formatted cells, empty strings and spaces only as blank', async () => {
    const { workbook, sheet } = workbookOf([HEADERS, ['Ana'], ['', '  ']])
    for (let row = 3; row <= 1002; row++) sheet.getCell(row, 2).numFmt = '@'
    const result = await readSheet(await toBytes(workbook), spec)
    expect(result).toMatchObject({ ok: true, rows: [{ rowNumber: 2, cells: { name: text('Ana') } }] })
    expect(result.ok && result.rows).toHaveLength(1)
  })

  it('reads text untrimmed, numbers, booleans, and dates without shifting the day', async () => {
    const rows = await readRows([
      HEADERS,
      [' a ', 501442600, new Date(Date.UTC(1980, 0, 1))],
      [true, '   '],
    ])
    expect(rows[0]?.cells).toEqual({ name: text(' a '), taxId: number(501442600), born: { kind: 'date', iso: '1980-01-01' } })
    expect(rows[1]?.cells).toEqual({ name: boolean(true), taxId: text('   ') })
  })

  it('keeps a boolean apart from typed text, in rows, formulas and headers', async () => {
    const result = await read([[...HEADERS, true], [false], [{ formula: '1=1', result: true }]])
    expect(result).toEqual({
      ok: true,
      unknownHeaders: ['true'],
      rows: [
        { rowNumber: 2, cells: { name: boolean(false) } },
        { rowNumber: 3, cells: { name: boolean(true) } },
      ],
    })
  })

  it('reads the same day west of UTC', async () => {
    vi.stubEnv('TZ', 'America/New_York')
    try {
      expect(new Date(Date.UTC(1980, 0, 1)).getDate()).toBe(31) // the zone did change
      const rows = await readRows([HEADERS, ['a', 'b', new Date(Date.UTC(1980, 0, 1))]])
      expect(rows[0]?.cells.born).toEqual({ kind: 'date', iso: '1980-01-01' })
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('reads the result of a formula, and the visible text of rich text and links', async () => {
    const rows = await readRows([
      HEADERS,
      [
        { formula: 'A9', result: 'from formula' },
        { formula: '1-1', result: 0 },
      ],
      [
        { richText: [{ text: 'Ri', font: { bold: true } }, { text: 'ch' }] },
        { text: 'link text', hyperlink: 'https://example.org' },
      ],
    ])
    expect(rows[0]?.cells).toEqual({ name: text('from formula'), taxId: number(0) })
    expect(rows[1]?.cells).toEqual({ name: text('Rich'), taxId: text('link text') })
  })

  it('reads a date formula in a date-formatted cell as a date', async () => {
    const { workbook, sheet } = workbookOf([HEADERS])
    sheet.getCell('C2').value = { formula: 'DATE(1980,1,1)', result: new Date(Date.UTC(1980, 0, 1)) }
    sheet.getCell('C2').numFmt = 'dd/mm/yyyy'
    const result = await readSheet(await toBytes(workbook), spec)
    expect(result.ok && result.rows[0]?.cells.born).toEqual({ kind: 'date', iso: '1980-01-01' })
  })

  it('reads an Excel error, or a formula with no stored result, as an error cell', async () => {
    const rows = await readRows([
      HEADERS,
      [{ error: '#N/A' }, { formula: '1/0', result: { error: '#DIV/0!' } }, { formula: 'A9' }],
    ])
    expect(rows[0]?.cells).toEqual({ name: { kind: 'error' }, taxId: { kind: 'error' }, born: { kind: 'error' } })
  })

  it('gives a merged range its value in the top-left cell only', async () => {
    const { workbook, sheet } = workbookOf([HEADERS, ['Ana'], [], ['Rui']])
    sheet.mergeCells('A2:B3')
    sheet.mergeCells('A4:C4')
    const result = await readSheet(await toBytes(workbook), spec)
    expect(result.ok && result.rows).toEqual([
      { rowNumber: 2, cells: { name: text('Ana') } },
      { rowNumber: 4, cells: { name: text('Rui') } },
    ])
  })

  it('reports unknown headers and ignores their cells', async () => {
    const result = await read([[...HEADERS, 'Extra'], ['a', 'b', '', 'x'], ['', '', '', 'only unknown']])
    expect(result).toEqual({
      ok: true,
      unknownHeaders: ['Extra'],
      rows: [{ rowNumber: 2, cells: { name: text('a'), taxId: text('b') } }],
    })
  })

  it('refuses a missing sheet, a missing column and a repeated column, naming each', async () => {
    const other = workbookOf([HEADERS, ['a']], 'Outra').workbook
    expect(await readSheet(await toBytes(other), spec)).toEqual({
      ok: false,
      problem: { code: 'sheet_missing', sheet: 'Dados' },
    })
    expect(await read([['Nome', 'NIF'], ['a']])).toEqual({
      ok: false,
      problem: { code: 'column_missing', header: 'Data' },
    })
    expect(await read([[...HEADERS, 'nif'], ['a']])).toEqual({
      ok: false,
      problem: { code: 'column_repeated', header: 'NIF' },
    })
  })

  it('refuses 1001 filled rows and accepts 1000', async () => {
    const filled = (count: number) => [HEADERS, ...Array.from({ length: count }, () => ['a'])]
    expect(MAX_IMPORT_ROWS).toBe(1000)
    expect(await readRows(filled(1000))).toHaveLength(1000)
    expect(await read(filled(1001))).toEqual({ ok: false, problem: { code: 'too_many_rows' } })
  })

  it('refuses a file with no filled rows', async () => {
    expect(await read([HEADERS, ['  ']])).toEqual({ ok: false, problem: { code: 'no_rows' } })
  })

  it('refuses bytes that are not a workbook', async () => {
    const bytes = new TextEncoder().encode('Nome;NIF\na;b\n').buffer as ArrayBuffer
    expect(await readSheet(bytes, spec)).toEqual({ ok: false, problem: { code: 'not_xlsx' } })
  })
})
