import { describe, expect, it, vi } from 'vitest'
import { ApiError, type ClientErrorCode } from '../api/client'
import type { ImportRow } from './rows'
import { type RowOutcome, runImport } from './runImport'

const row = (rowNumber: number): ImportRow<string> => ({
  rowNumber,
  title: `Row ${rowNumber}`,
  input: `input-${rowNumber}`,
  issues: [],
  warnings: [],
})

const rows = [row(2), row(3), row(4)]

const apiError = (code: ClientErrorCode, status: number) => new ApiError(code, {}, status)

/** Runs the rows, failing the send of each input listed in `failures`. */
async function run(failures: Record<string, unknown> = {}) {
  const sent: string[] = []
  const outcomes: RowOutcome[] = []
  await runImport(
    rows,
    async (input) => {
      sent.push(input)
      if (input in failures) throw failures[input]
    },
    { onOutcome: (outcome) => outcomes.push(outcome) },
  )
  return { sent, outcomes }
}

const statuses = (outcomes: RowOutcome[]) => outcomes.map((o) => [o.rowNumber, o.status])

describe('runImport', () => {
  it('sends only rows without issues, one at a time, in file order', async () => {
    const log: string[] = []
    const invalid: ImportRow<string> = {
      ...row(3),
      input: null,
      issues: [{ header: 'NIF', code: 'required' }],
    }

    await runImport(
      [row(2), invalid, row(4), row(5)],
      async (input) => {
        log.push(`start ${input}`)
        await new Promise((resolve) => setTimeout(resolve, 0))
        log.push(`end ${input}`)
      },
      {
        onOutcome: ({ rowNumber, title, status }) => log.push(`${status} ${rowNumber} ${title}`),
      },
    )

    expect(log).toEqual([
      'start input-2',
      'end input-2',
      'created 2 Row 2',
      'start input-4',
      'end input-4',
      'created 4 Row 4',
      'start input-5',
      'end input-5',
      'created 5 Row 5',
    ])
  })

  it.each([
    ['clients.tax_id_taken', 409],
    ['common.validation_failed', 422],
  ] as const)('reports a refused row and goes on (%s)', async (code, status) => {
    const error = apiError(code, status)

    const { sent, outcomes } = await run({ 'input-3': error })

    expect(sent).toEqual(['input-2', 'input-3', 'input-4'])
    expect(statuses(outcomes)).toEqual([
      [2, 'created'],
      [3, 'refused'],
      [4, 'created'],
    ])
    expect(outcomes[1]?.error).toBe(error)
  })

  it('reports a 500 common.internal_error row and goes on', async () => {
    const { outcomes } = await run({
      'input-3': apiError('common.internal_error', 500),
    })

    expect(statuses(outcomes)).toEqual([
      [2, 'created'],
      [3, 'refused'],
      [4, 'created'],
    ])
  })

  it('reports a failure in the browser as refused, without an error, and goes on', async () => {
    const { outcomes } = await run({
      'input-3': new Error('could not encrypt'),
    })

    expect(statuses(outcomes)).toEqual([
      [2, 'created'],
      [3, 'refused'],
      [4, 'created'],
    ])
    expect(outcomes[1]).not.toHaveProperty('error')
  })

  it.each([
    ['stops when the connection drops', 'common.offline', 0],
    ['treats an answer the API did not write as unconfirmed, and stops', 'common.unexpected', 502],
  ] as const)('%s', async (_, code, status) => {
    const error = apiError(code, status)

    const { sent, outcomes } = await run({ 'input-3': error })

    expect(sent).toEqual(['input-2', 'input-3'])
    expect(statuses(outcomes)).toEqual([
      [2, 'created'],
      [3, 'unconfirmed'],
      [4, 'not_imported'],
    ])
    expect(outcomes[1]?.error).toBe(error)
    expect(outcomes[2]).not.toHaveProperty('error')
  })

  // The status decides, even when the body was not the API's.
  it.each(['auth.session_expired', 'common.unexpected'] as const)(
    'stops on a lost session, with that row not imported (%s)',
    async (code) => {
      const error = apiError(code, 401)

      const { sent, outcomes } = await run({ 'input-3': error })

      expect(sent).toEqual(['input-2', 'input-3'])
      expect(statuses(outcomes)).toEqual([
        [2, 'created'],
        [3, 'not_imported'],
        [4, 'not_imported'],
      ])
      expect(outcomes[1]?.error).toBe(error)
    },
  )

  it('checks shouldStop before each row and marks the rest not imported', async () => {
    const send = vi.fn(async () => {})
    const outcomes: RowOutcome[] = []
    // True once only: a stop must hold for the rows after it.
    const shouldStop = vi
      .fn()
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true)
      .mockReturnValue(false)

    await runImport(rows, send, {
      onOutcome: (o) => outcomes.push(o),
      shouldStop,
    })

    expect(send.mock.calls).toEqual([['input-2']])
    expect(statuses(outcomes)).toEqual([
      [2, 'created'],
      [3, 'not_imported'],
      [4, 'not_imported'],
    ])
  })
})
