// Test helper: whether header notes fit the box ExcelJS draws for them, which cannot be resized.
import type { Cell, Worksheet } from 'exceljs'

// ExcelJS 4.4.0 spans the box over the two columns to the right of the header and about 82 px of height, less 14 px of
// padding each way. The text is estimated at 6.5 px a character and 17 px a line.
const CHARACTER_PX = 6.5
const MAX_LINES = 4
const PADDING_PX = 14

const columnPx = (sheet: Worksheet, column: number) => {
  const { width } = sheet.getColumn(column)
  return width === undefined ? 64 : width * 7 + 5
}

function lineCount(text: string, characters: number) {
  let lines = 1
  let used = 0
  for (const word of text.split(' ')) {
    if (used > 0 && used + 1 + word.length > characters) {
      lines++
      used = word.length
    } else used += (used > 0 ? 1 : 0) + word.length
  }
  return lines
}

const noteText = ({ note }: Cell) =>
  typeof note === 'string' ? note : (note?.texts ?? []).map((part) => part.text).join('')

/** The headers of row 1 whose note does not fit. */
export function overflowingNotes(sheet: Worksheet): string[] {
  const overflowing: string[] = []
  sheet.getRow(1).eachCell((cell, column) => {
    const px = columnPx(sheet, column + 1) + columnPx(sheet, column + 2) - 4 - PADDING_PX
    if (lineCount(noteText(cell), Math.floor(px / CHARACTER_PX)) > MAX_LINES) overflowing.push(String(cell.value))
  })
  return overflowing
}
