import { Logger } from '@nestjs/common'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ActivityDocumentsService } from './activity-documents.service.js'
import type { FileStorageService } from '../files/file-storage.service.js'
import type { PrismaService } from '../common/prisma.service.js'
import type { AuditService } from '../audit/audit.service.js'

const CLIENT_ID = '0199f7b0-0000-7000-8000-000000000001'
const PDF_BYTES = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37])
const file = { originalname: 'situacao.pdf', mimetype: 'application/pdf', buffer: PDF_BYTES }

afterEach(() => {
  vi.restoreAllMocks()
})

function fakes(
  overrides: {
    writeFails?: boolean
    txFails?: boolean
    removeFails?: boolean
  } = {},
) {
  const written: string[] = []
  const removed: string[] = []
  const rows: Array<Record<string, unknown>> = []
  const audits: Array<Record<string, unknown>> = []
  const events: string[] = []

  const storage = {
    async write(ownerId: string, fileId: string) {
      if (overrides.writeFails) throw new Error('ENOSPC: no space left on device')
      written.push(`${ownerId}/${fileId}`)
    },
    async read() {
      return PDF_BYTES
    },
    async exists() {
      return true
    },
    async remove(ownerId: string, fileId: string) {
      if (overrides.removeFails) throw new Error('EACCES: permission denied')
      removed.push(`${ownerId}/${fileId}`)
      events.push(`file removed ${fileId}`)
      const index = written.indexOf(`${ownerId}/${fileId}`)
      if (index >= 0) written.splice(index, 1)
    },
  } as unknown as FileStorageService

  const makeDocDelegate = (targetRows: Array<Record<string, unknown>>) => ({
    async create({ data }: { data: Record<string, unknown> }) {
      const row = { ...data, uploadedAt: new Date('2026-05-12T09:00:00Z') }
      targetRows.push(row)
      return row
    },
    async findMany({ where }: { where: { clientId: string } }) {
      return targetRows.filter((row) => row.clientId === where.clientId)
    },
    async findFirst({ where }: { where: Record<string, unknown> }) {
      return (
        targetRows.find((row) =>
          Object.entries(where).every(([key, value]) => row[key] === value),
        ) ?? null
      )
    },
    async delete({ where }: { where: { id: string } }) {
      const index = targetRows.findIndex((row) => row.id === where.id)
      events.push(`row deleted ${where.id}`)
      return targetRows.splice(index, 1)[0]
    },
    async deleteMany({ where }: { where: { id: string; clientId: string } }) {
      const index = targetRows.findIndex(
        (row) => row.id === where.id && row.clientId === where.clientId,
      )
      if (index < 0) return { count: 0 }
      targetRows.splice(index, 1)
      events.push(`row deleted ${where.id}`)
      return { count: 1 }
    },
  })

  const prisma = {
    fiscalProfile: {
      async findUnique({ where }: { where: { clientId: string } }) {
        return where.clientId === CLIENT_ID ? { clientId: CLIENT_ID } : null
      },
    },
    activityDocument: makeDocDelegate(rows),
    async $transaction<T>(fn: (tx: Record<string, unknown>) => Promise<T>): Promise<T> {
      if (overrides.txFails) {
        throw new Error('transaction failed')
      }
      const tx = {
        async $queryRaw() {
          return [{ '?column?': 1 }]
        },
        activityDocument: makeDocDelegate(rows),
      }
      return fn(tx)
    },
  } as unknown as PrismaService

  const audit = {
    async record(input: Record<string, unknown>) {
      audits.push(input)
    },
  } as unknown as AuditService

  return {
    service: new ActivityDocumentsService(prisma, storage, audit),
    written,
    removed,
    rows,
    audits,
    events,
  }
}

describe('ActivityDocumentsService ordering and error handling', () => {
  it('never writes a row when writing the file fails', async () => {
    const { service, rows } = fakes({ writeFails: true })

    await expect(service.add(CLIENT_ID, { kind: 'START' }, file)).rejects.toThrow(/ENOSPC/)

    expect(rows).toHaveLength(0)
  })

  it('removes only the new file when the row swap fails', async () => {
    const { service, rows, removed } = fakes()
    const first = await service.replaceCurrent(CLIENT_ID, file)

    const failing = fakes({ txFails: true })
    // Seed the failing fake with the existing row
    failing.rows.push({
      id: first.id,
      clientId: CLIENT_ID,
      kind: 'CURRENT',
      changedOn: null,
      filename: first.filename,
      contentType: first.contentType,
      sizeBytes: first.sizeBytes,
      sha256: 'a'.repeat(64),
      uploadedAt: new Date(first.uploadedAt),
    })

    await expect(
      failing.service.replaceCurrent(CLIENT_ID, {
        originalname: 'situacao-2.pdf',
        mimetype: 'application/pdf',
        buffer: PDF_BYTES,
      }),
    ).rejects.toThrow(/transaction failed/)

    expect(failing.removed).toHaveLength(1)
    expect(failing.removed[0]).not.toContain(first.id)
    expect(failing.written).toHaveLength(0)
    expect(failing.rows).toHaveLength(1)
    expect(failing.rows[0]?.id).toBe(first.id)
    expect(removed).toHaveLength(0)
    expect(rows).toHaveLength(1)
  })

  it('reports success and logs when the old file cannot be removed', async () => {
    const loggerError = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {})
    const { service, audits } = fakes({ removeFails: true })
    await service.replaceCurrent(CLIENT_ID, file)

    const replaced = await service.replaceCurrent(CLIENT_ID, {
      originalname: 'situacao-2.pdf',
      mimetype: 'application/pdf',
      buffer: PDF_BYTES,
    })

    expect(replaced.filename).toBe('situacao-2.pdf')
    expect(loggerError).toHaveBeenCalledTimes(1)
    expect(audits).toHaveLength(2)
    expect(audits[1]?.action).toBe('activity_document.replaced')
  })

  it('deletes the row before the file, and logs a file that cannot be removed', async () => {
    const loggerError = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {})
    const { service, rows } = fakes({ removeFails: true })
    const created = await service.add(CLIENT_ID, { kind: 'START' }, file)

    await expect(service.remove(CLIENT_ID, created.id)).resolves.toBeUndefined()

    expect(rows).toHaveLength(0)
    expect(loggerError).toHaveBeenCalledTimes(1)
  })

  it('deletes the row before the file', async () => {
    const { service, events } = fakes()
    const created = await service.add(CLIENT_ID, { kind: 'START' }, file)

    await service.remove(CLIENT_ID, created.id)

    expect(events).toEqual([`row deleted ${created.id}`, `file removed ${created.id}`])
  })
})
