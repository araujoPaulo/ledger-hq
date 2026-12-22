// Sends an import's valid rows one at a time and records what happened to each.
import { ApiError } from '../api/client'
import type { ImportRow } from './rows'

export type RowOutcome = {
  rowNumber: number
  title: string
  status: 'created' | 'refused' | 'unconfirmed' | 'not_imported'
  error?: ApiError
}

type Result = Pick<RowOutcome, 'status' | 'error'>

function failure(error: unknown): Result {
  // Not from the API client: it failed in the browser, before anything was sent.
  if (!(error instanceof ApiError)) return { status: 'refused' }
  // The session is gone, so the server did nothing.
  if (error.status === 401) return { status: 'not_imported', error }
  // No answer from our API: the server may have saved the row.
  if (error.code === 'common.offline' || error.code === 'common.unexpected') {
    return { status: 'unconfirmed', error }
  }
  return { status: 'refused', error }
}

export async function runImport<T>(
  rows: readonly ImportRow<T>[],
  send: (input: T) => Promise<unknown>,
  options: {
    onOutcome: (outcome: RowOutcome) => void
    shouldStop?: () => boolean
  },
): Promise<void> {
  let stopped = false
  for (const { rowNumber, title, input } of rows) {
    // A row with issues is never sent; the preview already showed it.
    if (input === null) continue

    stopped ||= options.shouldStop?.() ?? false
    let result: Result = { status: 'not_imported' }
    if (!stopped) {
      try {
        await send(input)
        result = { status: 'created' }
      } catch (error) {
        result = failure(error)
        // A refused row is about that row alone; anything else would hit the next ones too.
        stopped = result.status !== 'refused'
      }
    }
    options.onOutcome({ rowNumber, title, ...result })
  }
}
