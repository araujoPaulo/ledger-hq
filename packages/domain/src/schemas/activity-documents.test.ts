import { describe, expect, it } from 'vitest'
import {
  ERROR_CODES,
  activityDocumentParamsSchema,
  activityHistory,
  addActivityDocumentSchema,
  currentSituation,
  type ActivityDocumentFacts,
} from '../index'

const start: ActivityDocumentFacts = {
  kind: 'START',
  changedOn: null,
  uploadedAt: '2024-03-01T10:00:00.000Z',
}

function change(changedOn: string, uploadedAt = '2026-05-10T10:00:00.000Z'): ActivityDocumentFacts {
  return { kind: 'CHANGE', changedOn, uploadedAt }
}

const current: ActivityDocumentFacts = {
  kind: 'CURRENT',
  changedOn: null,
  uploadedAt: '2026-05-12T09:00:00.000Z',
}

describe('currentSituation', () => {
  it('returns NONE when there are no documents', () => {
    expect(currentSituation([])).toEqual({ state: 'NONE' })
  })

  it('returns START with the start document when it is alone', () => {
    expect(currentSituation([start])).toEqual({ state: 'START', document: start })
  })

  it('returns MISSING when a change exists without a current situation', () => {
    expect(currentSituation([start, change('2026-05-10')])).toEqual({ state: 'MISSING' })
    expect(currentSituation([change('2026-05-10')])).toEqual({ state: 'MISSING' })
  })

  it('returns CURRENT when a current situation exists, with or without start and changes', () => {
    expect(currentSituation([current])).toEqual({ state: 'CURRENT', document: current, outdatedBy: null })
    expect(currentSituation([start, current])).toEqual({ state: 'CURRENT', document: current, outdatedBy: null })
    expect(currentSituation([start, change('2026-05-10'), current])).toEqual({
      state: 'CURRENT',
      document: current,
      outdatedBy: null,
    })
  })
})

describe('currentSituation outdatedBy', () => {
  it('reports a change dated after the upload day', () => {
    expect(currentSituation([current, change('2026-05-13')])).toEqual({
      state: 'CURRENT',
      document: current,
      outdatedBy: '2026-05-13',
    })
  })

  it('ignores a change dated on the same day, even uploaded later', () => {
    expect(currentSituation([current, change('2026-05-12', '2026-05-12T22:00:00.000Z')])).toEqual({
      state: 'CURRENT',
      document: current,
      outdatedBy: null,
    })
  })

  it('ignores an older change filed after the current situation', () => {
    expect(currentSituation([current, change('2025-01-10', '2026-06-01T10:00:00.000Z')])).toEqual({
      state: 'CURRENT',
      document: current,
      outdatedBy: null,
    })
  })

  it('reports the latest change date when several are later', () => {
    expect(currentSituation([current, change('2026-05-13'), change('2026-05-20')])).toEqual({
      state: 'CURRENT',
      document: current,
      outdatedBy: '2026-05-20',
    })
  })
})

describe('activityHistory', () => {
  it('orders changes newest first by changedOn, then the start, excluding CURRENT', () => {
    const older = change('2025-01-10')
    const newer = change('2026-05-10')

    expect(activityHistory([start, older, current, newer])).toEqual([newer, older, start])
  })

  it('breaks changedOn ties by uploadedAt newest first', () => {
    const earlierUpload = change('2026-05-10', '2026-05-10T08:00:00.000Z')
    const laterUpload = change('2026-05-10', '2026-05-10T14:00:00.000Z')

    expect(activityHistory([earlierUpload, laterUpload, start])).toEqual([laterUpload, earlierUpload, start])
  })
})

describe('addActivityDocumentSchema', () => {
  it('accepts a START without changedOn', () => {
    expect(addActivityDocumentSchema.safeParse({ kind: 'START' }).success).toBe(true)
  })

  it('accepts a CHANGE with a valid changedOn date', () => {
    expect(addActivityDocumentSchema.safeParse({ kind: 'CHANGE', changedOn: '2026-05-10' }).success).toBe(true)
  })

  it('rejects a CHANGE without changedOn', () => {
    expect(addActivityDocumentSchema.safeParse({ kind: 'CHANGE' }).success).toBe(false)
  })

  it('rejects a START with changedOn', () => {
    expect(addActivityDocumentSchema.safeParse({ kind: 'START', changedOn: '2026-05-10' }).success).toBe(false)
  })

  it('rejects kind CURRENT', () => {
    expect(addActivityDocumentSchema.safeParse({ kind: 'CURRENT' }).success).toBe(false)
  })

  it('rejects an impossible calendar date like 2026-02-30', () => {
    expect(addActivityDocumentSchema.safeParse({ kind: 'CHANGE', changedOn: '2026-02-30' }).success).toBe(false)
  })
})

describe('activityDocumentParamsSchema', () => {
  it('accepts strict clientId and id uuids', () => {
    const clientId = '0199f7b0-0000-7000-8000-000000000001'
    const id = '0199f7b0-0000-7000-8000-000000000002'
    expect(activityDocumentParamsSchema.safeParse({ clientId, id }).success).toBe(true)
    expect(activityDocumentParamsSchema.safeParse({ clientId, id, extra: 'x' }).success).toBe(false)
  })
})

describe('error codes', () => {
  it('includes the new activity document codes', () => {
    expect(ERROR_CODES).toContain('activity_documents.start_exists')
    expect(ERROR_CODES).toContain('activity_documents.date_in_future')
  })
})
