import { z } from 'zod'
import { isoDateSchema, uuidSchema } from './common'

export const ACTIVITY_DOCUMENT_KINDS = ['START', 'CHANGE', 'CURRENT'] as const
export type ActivityDocumentKind = (typeof ACTIVITY_DOCUMENT_KINDS)[number]

/** The fields the rules read; API rows and web responses both satisfy it. */
export type ActivityDocumentFacts = {
  kind: ActivityDocumentKind
  changedOn: string | null
  uploadedAt: string
}

export type CurrentSituation<T> =
  | { state: 'NONE' }
  | { state: 'START'; document: T }
  | { state: 'MISSING' }
  | { state: 'CURRENT'; document: T; outdatedBy: string | null }

/**
 * Resolves what the current situation slot shows, and whether a stored
 * current situation may be outdated by a later change.
 */
export function currentSituation<T extends ActivityDocumentFacts>(documents: readonly T[]): CurrentSituation<T> {
  const current = documents.find((doc) => doc.kind === 'CURRENT')
  if (current) {
    const uploadedDay = current.uploadedAt.slice(0, 10)
    let latestLaterChange: string | null = null
    for (const doc of documents) {
      if (doc.kind !== 'CHANGE' || doc.changedOn === null) continue
      if (doc.changedOn > uploadedDay && (latestLaterChange === null || doc.changedOn > latestLaterChange)) {
        latestLaterChange = doc.changedOn
      }
    }
    return { state: 'CURRENT', document: current, outdatedBy: latestLaterChange }
  }

  if (documents.some((doc) => doc.kind === 'CHANGE')) {
    return { state: 'MISSING' }
  }

  const start = documents.find((doc) => doc.kind === 'START')
  if (start) {
    return { state: 'START', document: start }
  }

  return { state: 'NONE' }
}

/** Changes newest first (by changedOn, then uploadedAt), then the start. No CURRENT. */
export function activityHistory<T extends ActivityDocumentFacts>(documents: readonly T[]): T[] {
  const changes = documents
    .filter((doc) => doc.kind === 'CHANGE')
    .sort((a, b) => {
      const dateCmp = (b.changedOn ?? '').localeCompare(a.changedOn ?? '')
      if (dateCmp !== 0) return dateCmp
      return b.uploadedAt.localeCompare(a.uploadedAt)
    })

  const start = documents.find((doc) => doc.kind === 'START')
  return start ? [...changes, start] : changes
}

export const activityDocumentParamsSchema = z.object({ clientId: uuidSchema, id: uuidSchema }).strict()
export type ActivityDocumentParams = z.infer<typeof activityDocumentParamsSchema>

/**
 * Real calendar date check: `Date.parse('2026-02-30T00:00:00Z')` rolls over
 * to March 2 instead of returning NaN, so verify the formatted date matches.
 */
const calendarDateSchema = isoDateSchema.refine((value) => {
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
})

export const addActivityDocumentSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('START') }).strict(),
  z.object({ kind: z.literal('CHANGE'), changedOn: calendarDateSchema }).strict(),
])

export type AddActivityDocumentInput = z.infer<typeof addActivityDocumentSchema>
