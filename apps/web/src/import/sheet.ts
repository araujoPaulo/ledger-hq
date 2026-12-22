import type { Cell as ExcelCell, CellValue, Worksheet } from 'exceljs'

export type ColumnSpec<K extends string> = {
  key: K
  /** Without the `*`. */
  header: string
  requirement: 'required' | 'conditional' | 'optional'
  format: 'text' | 'date'
  /** Drop-down values. */
  options?: readonly string[]
  /** When it is required, and what it accepts. */
  note: string
}
export type SheetSpec<K extends string> = { sheetName: string; columns: readonly ColumnSpec<K>[] }

export type Cell =
  | { kind: 'text'; text: string } // untrimmed
  | { kind: 'number'; value: number }
  | { kind: 'date'; iso: string } // YYYY-MM-DD
  | { kind: 'boolean'; value: boolean } // what Excel made of typed text such as `True`
  | { kind: 'error' }
export type SheetRow<K extends string> = { rowNumber: number; cells: Partial<Record<K, Cell>> }

export type FileProblem =
  | { code: 'not_xlsx' }
  | { code: 'sheet_missing'; sheet: string }
  | { code: 'column_missing' | 'column_repeated'; header: string }
  | { code: 'too_many_rows' }
  | { code: 'no_rows' }
export type ReadResult<K extends string> =
  | { ok: true; rows: SheetRow<K>[]; unknownHeaders: string[] }
  | { ok: false; problem: FileProblem }

export const MAX_IMPORT_BYTES = 5 * 1024 * 1024
export const MAX_IMPORT_ROWS = 1000

export async function readSheet<K extends string>(data: ArrayBuffer, spec: SheetSpec<K>): Promise<ReadResult<K>> {
  // Loaded on demand: the library is larger than the rest of the import put together.
  const { default: ExcelJS } = await import('exceljs')
  const workbook = new ExcelJS.Workbook()
  try {
    await workbook.xlsx.load(data)
  } catch {
    return { ok: false, problem: { code: 'not_xlsx' } }
  }

  const sheet = workbook.getWorksheet(spec.sheetName)
  if (!sheet) return { ok: false, problem: { code: 'sheet_missing', sheet: spec.sheetName } }

  const columns = findColumns(sheet, spec)
  if ('problem' in columns) return { ok: false, problem: columns.problem }

  const rows: SheetRow<K>[] = []
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return
    const cells: Partial<Record<K, Cell>> = {}
    for (const [key, column] of columns.found) {
      const cell = toCell(row.getCell(column))
      if (cell) cells[key] = cell
    }
    const blank = Object.values<Cell | undefined>(cells).every((c) => c?.kind === 'text' && c.text.trim() === '')
    if (!blank) rows.push({ rowNumber, cells })
  })

  if (rows.length > MAX_IMPORT_ROWS) return { ok: false, problem: { code: 'too_many_rows' } }
  if (rows.length === 0) return { ok: false, problem: { code: 'no_rows' } }
  return { ok: true, rows, unknownHeaders: columns.unknownHeaders }
}

const normalise = (header: string) => header.replaceAll('*', '').trim().toLowerCase()

/** Column number of every column in the spec, read from the header row. */
function findColumns<K extends string>(
  sheet: Worksheet,
  spec: SheetSpec<K>,
): { found: Map<K, number>; unknownHeaders: string[] } | { problem: FileProblem } {
  const found = new Map<K, number>()
  const unknownHeaders: string[] = []
  let repeated: string | undefined

  sheet.getRow(1).eachCell((excelCell, column) => {
    const cell = toCell(excelCell)
    const header =
      cell?.kind === 'text' ? cell.text.trim() : cell && 'value' in cell ? String(cell.value) : ''
    if (header === '') return
    const known = spec.columns.find((c) => normalise(c.header) === normalise(header))
    if (!known) unknownHeaders.push(header)
    else if (found.has(known.key)) repeated ??= known.header
    else found.set(known.key, column)
  })

  if (repeated !== undefined) return { problem: { code: 'column_repeated', header: repeated } }
  const missing = spec.columns.find((c) => !found.has(c.key))
  if (missing) return { problem: { code: 'column_missing', header: missing.header } }
  return { found, unknownHeaders }
}

/** `undefined` for an empty cell. */
function toCell(cell: ExcelCell): Cell | undefined {
  // ExcelJS repeats a merged range's value in every cell of it; Excel stores it in the top-left one only.
  if (cell.master !== cell) return undefined
  const value = cell.value
  if (value && typeof value === 'object' && ('formula' in value || 'sharedFormula' in value)) {
    // `value` drops a falsy result (0, false); `cell.result` keeps it.
    return fromValue(cell.result as CellValue) ?? { kind: 'error' }
  }
  return fromValue(value)
}

function fromValue(value: CellValue): Cell | undefined {
  if (value === null || value === undefined || value === '') return undefined
  if (typeof value === 'string') return { kind: 'text', text: value }
  if (typeof value === 'boolean') return { kind: 'boolean', value }
  if (typeof value === 'number') return { kind: 'number', value }
  if (value instanceof Date) return fromDate(value)
  if ('richText' in value) return fromValue(value.richText.map((part) => part.text).join(''))
  // A link's text is itself any of the above, rich text included.
  if ('hyperlink' in value) return fromValue(value.text)
  return { kind: 'error' }
}

/** ExcelJS builds dates at UTC midnight, so only the UTC getters give the day that was typed. */
function fromDate(date: Date): Cell {
  if (Number.isNaN(date.getTime())) return { kind: 'error' }
  const two = (n: number) => String(n).padStart(2, '0')
  return { kind: 'date', iso: `${date.getUTCFullYear()}-${two(date.getUTCMonth() + 1)}-${two(date.getUTCDate())}` }
}
