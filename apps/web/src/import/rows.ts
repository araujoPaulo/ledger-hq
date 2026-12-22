// What every import shares: the outcome of checking a row, and how a cell is read.
import type { ErrorCode } from '@ledger-hq/domain'
import type { Cell } from './sheet'

export type IssueCode =
  | 'required'
  | 'invalid'
  | 'invalid_date'
  | 'not_in_list'
  | 'not_allowed'
  | 'cell_error'
  | 'duplicate_in_file'
  | 'already_exists'
  | 'client_not_found'
  | 'client_archived'
  | 'platform_not_found'
  | 'past_obligations'
  | 'password_was_number'
  | ErrorCode
export type RowIssue = { header: string; code: IssueCode }
export type ImportRow<T> = {
  rowNumber: number
  /** What the user recognises the row by; never a secret. */
  title: string
  /** `null` when there are issues. */
  input: T | null
  issues: RowIssue[]
  warnings: RowIssue[]
}

/** The cell as text; empty for an empty or error cell. */
function asText(cell: Cell | undefined): string {
  if (cell?.kind === 'text') return cell.text
  if (cell?.kind === 'number' || cell?.kind === 'boolean') return String(cell.value)
  if (cell?.kind === 'date') return cell.iso
  return ''
}

export function identifierText(cell: Cell | undefined): string {
  return asText(cell).replace(/\s/g, '')
}

export function plainText(cell: Cell | undefined): string {
  return asText(cell).trim()
}

/** ISO date from a date cell or `dd/mm/aaaa` text; `null` when blank. */
export function dateValue(cell: Cell | undefined): string | null | 'invalid' {
  if (cell?.kind === 'date') return cell.iso
  if (cell && cell.kind !== 'text') return 'invalid'
  const typed = plainText(cell)
  if (typed === '') return null
  const [, day, month, year] = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(typed) ?? []
  const iso = `${year}-${month}-${day}`
  const date = new Date(`${iso}T00:00:00Z`)
  // An impossible day such as 31/02 is either refused by Date or rolled over into the next month.
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(iso) ? iso : 'invalid'
}

const comparable = (label: string) => label.trim().replace(/\s+/g, ' ').toLowerCase()

/** The value whose label the cell holds, ignoring case and spaces; `null` when blank. */
export function optionValue<V extends string>(
  cell: Cell | undefined,
  labels: Record<V, string>,
): V | null | 'invalid' {
  if (cell && cell.kind !== 'text') return 'invalid'
  const typed = comparable(plainText(cell))
  if (typed === '') return null
  return (Object.keys(labels) as V[]).find((value) => comparable(labels[value]) === typed) ?? 'invalid'
}
