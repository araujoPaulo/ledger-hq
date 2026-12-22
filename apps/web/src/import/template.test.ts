import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { MAX_IMPORT_ROWS, readSheet, type SheetSpec } from './sheet'
import { buildTemplate, downloadBlob } from './template'

/** Commas, quotes, a leading "=" and more than the 255 characters an inline list can hold. */
const PLATFORMS = [
  '=HYPERLINK("x")',
  'Portal, das "Finanças"',
  ...Array.from({ length: 20 }, (_, i) => `Plataforma número ${i + 1}`),
]
const spec: SheetSpec<'name' | 'taxId' | 'born' | 'platform'> = {
  sheetName: 'Dados',
  columns: [
    { key: 'name', header: 'Nome', requirement: 'required', format: 'text', note: 'Obrigatório. Nome completo.' },
    { key: 'taxId', header: 'NIF', requirement: 'conditional', format: 'text', note: 'Obrigatório para empresas.' },
    { key: 'born', header: 'Data de nascimento', requirement: 'optional', format: 'date', note: 'dd/mm/aaaa.' },
    {
      key: 'platform',
      header: 'Plataforma',
      requirement: 'optional',
      format: 'text',
      options: PLATFORMS,
      note: 'Escolha da lista.',
    },
  ],
}
const EXAMPLES = [
  { name: 'Ana Exemplo', taxId: '012345678', born: '01/02/1980', platform: '=HYPERLINK("x")' },
  { name: '=1+1' },
]
const REMARKS = ['Uma empresa não tem data de nascimento.', 'O NIF não pode existir já.']

async function load(data: ArrayBuffer) {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(data)
  return workbook
}
const build = async () => load(await (await buildTemplate(spec, EXAMPLES, REMARKS)).arrayBuffer())

function sheetOf(workbook: ExcelJS.Workbook, name: string) {
  const sheet = workbook.getWorksheet(name)
  if (!sheet) throw new Error(`no sheet ${name}`)
  return sheet
}

/** The filled cells of a sheet, row by row. */
function contents(sheet: ExcelJS.Worksheet) {
  const rows: ExcelJS.Cell[][] = []
  sheet.eachRow((row) => {
    const cells: ExcelJS.Cell[] = []
    row.eachCell((cell) => {
      if (cell.master === cell && cell.value !== null) cells.push(cell)
    })
    rows.push(cells)
  })
  return rows
}

const fillOf = (cell: ExcelJS.Cell) => JSON.stringify(cell.fill ?? null)
const columns = ['A', 'B', 'C', 'D']

describe('buildTemplate', () => {
  let workbook: ExcelJS.Workbook
  beforeAll(async () => {
    workbook = await build()
  })

  it('marks required headers with an asterisk and gives each requirement its own fill', () => {
    const data = sheetOf(workbook, 'Dados')
    expect(columns.map((c) => data.getCell(`${c}1`).value)).toEqual([
      'Nome *',
      'NIF',
      'Data de nascimento',
      'Plataforma',
    ])
    const [required, conditional, optional, alsoOptional] = columns.map((c) => fillOf(data.getCell(`${c}1`)))
    expect(new Set([required, conditional, optional]).size).toBe(3)
    expect(alsoOptional).toBe(optional)
  })

  it('puts a note on every header, freezes the header row and widens the columns', () => {
    const data = sheetOf(workbook, 'Dados')
    const noteOf = (cell: ExcelJS.Cell) =>
      typeof cell.note === 'string' ? cell.note : cell.note?.texts?.map((part) => part.text).join('')
    expect(columns.map((c) => noteOf(data.getCell(`${c}1`)))).toEqual(spec.columns.map((c) => c.note))
    expect(data.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 })
    for (const c of columns) expect(data.getColumn(c).width).toBeGreaterThanOrEqual(18)
  })

  it('formats text columns as text and date columns as dd/mm/yyyy, on rows 2 to 1001', () => {
    const data = sheetOf(workbook, 'Dados')
    for (const row of [2, MAX_IMPORT_ROWS + 1]) {
      expect(columns.map((c) => data.getCell(`${c}${row}`).numFmt)).toEqual(['@', '@', 'dd/mm/yyyy', '@'])
    }
    expect(data.getCell(`A${MAX_IMPORT_ROWS + 2}`).numFmt).toBeUndefined()
  })

  it('takes drop-downs from a hidden sheet, on rows 2 to 1001', () => {
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['Dados', 'Instruções', 'Listas'])
    const lists = sheetOf(workbook, 'Listas')
    expect(lists.state).toBe('hidden')
    expect(PLATFORMS.join(',').length).toBeGreaterThan(255)
    // Text, so a name starting with "=" is never a formula.
    expect(PLATFORMS.map((_, i) => lists.getCell(i + 1, 1).value)).toEqual(PLATFORMS)

    const data = sheetOf(workbook, 'Dados')
    for (const row of [2, MAX_IMPORT_ROWS + 1]) {
      expect(data.getCell(`D${row}`).dataValidation).toMatchObject({
        type: 'list',
        formulae: [`Listas!$A$1:$A$${PLATFORMS.length}`],
        allowBlank: true,
        showErrorMessage: true,
        errorStyle: 'stop',
      })
    }
    expect(data.getCell('D1').dataValidation).toBeUndefined()
    expect(data.getCell(`D${MAX_IMPORT_ROWS + 2}`).dataValidation).toBeUndefined()
    expect(data.getCell('A2').dataValidation).toBeUndefined()
  })

  // Read from the file itself: loading it with ExcelJS splits ranges into cells, which hides overlaps.
  it('writes one validation per drop-down column, so that no two ranges overlap', async () => {
    const column = (key: 'a' | 'b' | 'c', options: string[]) =>
      ({ key, header: key, requirement: 'optional', format: 'text', options, note: 'x' }) as const
    const three = { sheetName: 'Dados', columns: [column('a', ['1']), column('b', []), column('c', ['1'])] }
    const zip = await JSZip.loadAsync(await (await buildTemplate(three, [], [])).arrayBuffer())
    const xml = await zip.file('xl/worksheets/sheet1.xml')?.async('string')
    const ranges = [...(xml ?? '').matchAll(/<dataValidation [^>]*sqref="([^"]*)"/g)].map((match) => match[1])
    expect(ranges).toEqual(['A2:A1001', 'C2:C1001'])
  })

  it('gives each drop-down column its own list', async () => {
    const column = (key: 'a' | 'b', options: string[]) =>
      ({ key, header: key, requirement: 'optional', format: 'text', options, note: 'x' }) as const
    const two = { sheetName: 'Dados', columns: [column('a', ['1', '2', '3']), column('b', ['Sim'])] }
    const built = await load(await (await buildTemplate(two, [], [])).arrayBuffer())
    const data = sheetOf(built, 'Dados')
    expect(data.getCell('A2').dataValidation.formulae).toEqual(['Listas!$A$1:$A$3'])
    expect(data.getCell('B2').dataValidation.formulae).toEqual(['Listas!$B$1:$B$1'])
    expect(sheetOf(built, 'Listas').getCell('B1').value).toBe('Sim')
  })

  it('leaves the data sheet empty: only the header row', () => {
    const filled = contents(sheetOf(workbook, 'Dados')).flat()
    expect(filled.map((cell) => cell.address)).toEqual(['A1', 'B1', 'C1', 'D1'])
  })

  it('explains every column, the colours, the remarks and the examples in Instruções', () => {
    const rows = contents(sheetOf(workbook, 'Instruções'))
    const values = rows.map((row) => row.map((cell) => cell.value))
    const data = sheetOf(workbook, 'Dados')

    for (const [index, word] of ['Obrigatório', 'Condicional', 'Opcional'].entries()) {
      const legend = rows.find((row) => row[0]?.value === word)?.[0]
      expect(legend && fillOf(legend)).toBe(fillOf(data.getCell(1, index + 1)))
    }
    const words = ['Obrigatório', 'Condicional', 'Opcional', 'Opcional']
    for (const [index, column] of spec.columns.entries()) {
      const header = data.getCell(1, index + 1)
      const explained = rows.find((row) => row[0]?.value === header.value && row[1]?.value === words[index])
      expect(explained?.[2]?.value).toBe(column.note)
      expect(explained?.[0] && fillOf(explained[0])).toBe(fillOf(header))
    }
    for (const remark of REMARKS) expect(values).toContainEqual([remark])
    expect(values).toContainEqual(['Nome *', 'NIF', 'Data de nascimento', 'Plataforma'])
    // As typed: text, never a number, a date or a formula.
    expect(values).toContainEqual(['Ana Exemplo', '012345678', '01/02/1980', '=HYPERLINK("x")'])
    expect(values).toContainEqual(['=1+1'])
  })

  it('is read back by readSheet once filled in, with the same values', async () => {
    const filled = await build()
    const data = sheetOf(filled, 'Dados')
    data.getCell('A2').value = 'Ana'
    data.getCell('B2').value = '012345678'
    data.getCell('C2').value = new Date(Date.UTC(1980, 1, 1))
    data.getCell('D2').value = '=HYPERLINK("x")'
    data.getCell(`A${MAX_IMPORT_ROWS + 1}`).value = 'Rui'
    const result = await readSheet((await filled.xlsx.writeBuffer()) as ArrayBuffer, spec)
    expect(result).toEqual({
      ok: true,
      unknownHeaders: [],
      rows: [
        {
          rowNumber: 2,
          cells: {
            name: { kind: 'text', text: 'Ana' },
            taxId: { kind: 'text', text: '012345678' },
            born: { kind: 'date', iso: '1980-02-01' },
            platform: { kind: 'text', text: '=HYPERLINK("x")' },
          },
        },
        { rowNumber: MAX_IMPORT_ROWS + 1, cells: { name: { kind: 'text', text: 'Rui' } } },
      ],
    })
  })
})

describe('downloadBlob', () => {
  it('downloads under the given name and revokes the object URL', () => {
    const create = vi.fn(() => 'blob:x')
    const revoke = vi.fn()
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke }) // jsdom has neither
    const clicked: string[][] = []
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      expect(revoke).not.toHaveBeenCalled()
      clicked.push([this.href, this.download])
    })
    const blob = new Blob(['a'])
    downloadBlob(blob, 'modelo.xlsx')
    expect(create).toHaveBeenCalledWith(blob)
    expect(clicked).toEqual([['blob:x', 'modelo.xlsx']])
    expect(revoke).toHaveBeenCalledWith('blob:x')
    click.mockRestore()
  })
})
