import type { Cell, DataValidation, Fill, Font, Workbook, Worksheet } from 'exceljs'
import { MAX_IMPORT_ROWS, type ColumnSpec, type SheetSpec } from './sheet'

/** One invented row, as the user would type it. */
export type TemplateExample<K extends string> = Partial<Record<K, string>>

// A template is always in Portuguese, whatever the interface language: the reader expects these headers and values.
const INSTRUCTIONS_SHEET = 'Instruções'
const LISTS_SHEET = 'Listas'

type Requirement = ColumnSpec<string>['requirement']

const solid = (argb: string): Fill => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } })
const REQUIREMENTS: Record<Requirement, { word: string; meaning: string; fill?: Fill; font: Partial<Font> }> = {
  required: {
    word: 'Obrigatório',
    meaning: 'Tem de ser preenchido. O cabeçalho termina em *.',
    fill: solid('FF4338CA'),
    font: { bold: true, color: { argb: 'FFFFFFFF' } },
  },
  conditional: {
    word: 'Condicional',
    meaning: 'Obrigatório só em alguns casos, explicados nas notas.',
    fill: solid('FFFDE68A'),
    font: { bold: true },
  },
  optional: { word: 'Opcional', meaning: 'Pode ficar em branco.', font: { bold: true } },
}

const headerOf = (column: ColumnSpec<string>) =>
  column.requirement === 'required' ? `${column.header} *` : column.header

function paint(cell: Cell, requirement: Requirement) {
  const { fill, font } = REQUIREMENTS[requirement]
  if (fill) cell.fill = fill
  cell.font = font
}

export async function buildTemplate<K extends string>(
  spec: SheetSpec<K>,
  examples: readonly TemplateExample<K>[],
  remarks: readonly string[],
): Promise<Blob> {
  // Loaded on demand, as in readSheet.
  const { default: ExcelJS } = await import('exceljs')
  const workbook = new ExcelJS.Workbook()
  const data = workbook.addWorksheet(spec.sheetName, { views: [{ state: 'frozen', ySplit: 1 }] })
  writeInstructions(workbook.addWorksheet(INSTRUCTIONS_SHEET), spec, examples, remarks)
  writeColumns(workbook, data, spec.columns)
  return new Blob([await workbook.xlsx.writeBuffer()], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
}

/**
 * One rule for the whole range. Set cell by cell, ExcelJS 4.4.0 merges the cells back in string order (B10 before B2)
 * and writes overlapping ranges, which Excel does not allow. The method is missing from its typings.
 */
function addValidation(sheet: Worksheet, range: string, validation: DataValidation) {
  const { dataValidations } = sheet as unknown as {
    dataValidations: { add(range: string, validation: DataValidation): void }
  }
  dataValidations.add(range, validation)
}

/** Headers, cell formats and drop-downs of the data sheet, which has no other content. */
function writeColumns(workbook: Workbook, data: Worksheet, columns: readonly ColumnSpec<string>[]) {
  let lists: Worksheet | undefined
  columns.forEach((column, index) => {
    const header = data.getCell(1, index + 1)
    header.value = headerOf(column)
    // ExcelJS gives every note the same small box, so a note has to be short.
    header.note = column.note
    paint(header, column.requirement)
    data.getColumn(index + 1).width = Math.max(18, header.value.length + 4)

    if (column.options?.length) {
      // On their own sheet because Excel limits an inline list to 255 characters, and splits it at commas.
      lists ??= workbook.addWorksheet(LISTS_SHEET, { state: 'hidden' })
      const list = lists.getColumn(lists.columnCount + 1)
      list.values = [...column.options]
      const { letter } = data.getColumn(index + 1)
      addValidation(data, `${letter}2:${letter}${MAX_IMPORT_ROWS + 1}`, {
        type: 'list',
        formulae: [`${LISTS_SHEET}!$${list.letter}$1:$${list.letter}$${column.options.length}`],
        allowBlank: true,
        showErrorMessage: true,
        errorStyle: 'stop',
        errorTitle: 'Valor inválido',
        error: 'Escolhe um valor da lista.',
      })
    }

    for (let row = 2; row <= MAX_IMPORT_ROWS + 1; row++) {
      data.getCell(row, index + 1).numFmt = column.format === 'date' ? 'dd/mm/yyyy' : '@'
    }
  })
}

function writeInstructions<K extends string>(
  sheet: Worksheet,
  spec: SheetSpec<K>,
  examples: readonly TemplateExample<K>[],
  remarks: readonly string[],
) {
  const title = (text: string) => {
    sheet.addRow([])
    sheet.addRow([text]).font = { bold: true, size: 13 }
  }

  sheet.addRow([
    `Preenche a folha «${spec.sheetName}», uma linha por registo, a partir da linha 2. Máximo de ${MAX_IMPORT_ROWS} linhas.`,
  ])

  title('Cores')
  for (const requirement of ['required', 'conditional', 'optional'] as const) {
    const { word, meaning } = REQUIREMENTS[requirement]
    paint(sheet.addRow([word, meaning]).getCell(1), requirement)
  }

  title('Colunas')
  sheet.addRow(['Coluna', 'Preenchimento', 'Notas']).font = { bold: true }
  for (const column of spec.columns) {
    const row = sheet.addRow([headerOf(column), REQUIREMENTS[column.requirement].word, column.note])
    paint(row.getCell(1), column.requirement)
    row.alignment = { vertical: 'top', wrapText: true }
  }

  if (remarks.length > 0) {
    title('Observações')
    for (const remark of remarks) sheet.addRow([remark])
  }

  if (examples.length > 0) {
    title('Exemplos (dados inventados)')
    sheet.addRow(spec.columns.map(headerOf)).font = { bold: true }
    for (const example of examples) {
      const row = sheet.addRow(spec.columns.map((column) => example[column.key]))
      row.eachCell((cell) => (cell.numFmt = '@'))
    }
  }

  spec.columns.forEach((_, index) => (sheet.getColumn(index + 1).width = 24))
  // The first three columns also hold the explanations, however few columns the spec has.
  sheet.getColumn(1).width = 30
  sheet.getColumn(2).width = 24
  sheet.getColumn(3).width = 60
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  // Safe at once: the browser holds its own reference by the time click() returns.
  URL.revokeObjectURL(url)
}
