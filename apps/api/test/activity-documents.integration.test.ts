import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { uuidv7 } from 'uuidv7'
import request from 'supertest'
import type { INestApplication } from '@nestjs/common'
import { createTestApp } from './app.js'
import { getTestPrisma, resetDatabase } from './database.js'
import { authenticate } from './authenticate.js'

const prisma = getTestPrisma()

const PDF = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3])
const PDF_2 = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x32, 0x30, 0x32, 0x36])
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])

let app: INestApplication
let cookie: string[]

beforeEach(async () => {
  await resetDatabase()
  app = await createTestApp()
  cookie = await authenticate(app)
})

async function aClientWithoutProfile(taxId: string): Promise<string> {
  const client = await prisma.client.create({
    data: { id: uuidv7(), kind: 'COMPANY', name: 'Sem Perfil, Lda.', taxId, accounting: 'ORGANIZED', legalForm: 'LDA' },
  })
  return client.id
}

async function aProfile(taxId: string): Promise<string> {
  const clientId = await aClientWithoutProfile(taxId)
  await prisma.fiscalProfile.create({
    data: {
      clientId,
      hasOpenActivity: true,
      vatRegime: 'MONTHLY',
      incomeTax: 'CIT',
      hasEmployees: false,
      hasWithholding: false,
      isVatCashBasis: false,
      startedAt: new Date('2024-03-01T00:00:00Z'),
    },
  })
  return clientId
}

function baseUrl(clientId: string) {
  return `/api/v1/clients/${clientId}/fiscal-profile/activity-documents`
}

function addDocument(
  clientId: string,
  fields: Record<string, string>,
  bytes: Buffer = PDF,
  filename = 'doc.pdf',
  contentType = 'application/pdf',
) {
  let req = request(app.getHttpServer())
    .post(baseUrl(clientId))
    .set('Cookie', cookie)
    .set('X-Requested-With', 'ledger-hq')
  for (const [key, value] of Object.entries(fields)) {
    req = req.field(key, value)
  }
  return req.attach('file', bytes, { filename, contentType })
}

function putCurrent(
  clientId: string,
  bytes: Buffer = PDF,
  filename = 'situacao.pdf',
  contentType = 'application/pdf',
) {
  return request(app.getHttpServer())
    .put(`${baseUrl(clientId)}/current`)
    .set('Cookie', cookie)
    .set('X-Requested-With', 'ledger-hq')
    .attach('file', bytes, { filename, contentType })
}

function downloadRaw(clientId: string, id: string) {
  return request(app.getHttpServer())
    .get(`${baseUrl(clientId)}/${id}`)
    .set('Cookie', cookie)
    .buffer(true)
    .parse((res, callback) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => callback(null, Buffer.concat(chunks)))
    })
}

/**
 * Holds a row lock on one document until `waiters` other backends are blocked
 * on a lock, so concurrent requests reliably overlap instead of by luck.
 */
async function whileDocumentLocked<T>(
  id: string,
  waiters: number,
  start: () => Promise<T>,
): Promise<T> {
  let pending!: Promise<T>
  await prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "ActivityDocument" WHERE "id" = ${id}::uuid FOR UPDATE`
      pending = start()
      const deadline = Date.now() + 10_000
      for (;;) {
        const [row] = await prisma.$queryRaw<Array<{ blocked: number }>>`
          SELECT count(*)::int AS blocked FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND datname = current_database()`
        const blocked = row?.blocked ?? 0
        if (blocked >= waiters) break
        if (Date.now() > deadline) throw new Error(`only ${blocked} of ${waiters} requests blocked`)
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
    },
    { timeout: 15_000 },
  )
  return pending
}

function dateOffsetDays(days: number): string {
  const date = new Date()
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

describe('activity documents API', () => {
  it('adds a start document and round-trips its bytes', async () => {
    const clientId = await aProfile('507111111')

    const created = await addDocument(clientId, { kind: 'START' }, PDF, 'inicio.pdf').expect(201)
    expect(Object.keys(created.body).sort()).toEqual([
      'changedOn',
      'contentType',
      'filename',
      'id',
      'kind',
      'sizeBytes',
      'uploadedAt',
    ])
    expect(created.body).toMatchObject({
      kind: 'START',
      changedOn: null,
      filename: 'inicio.pdf',
      contentType: 'application/pdf',
      sizeBytes: PDF.length,
    })
    expect(created.body.sha256).toBeUndefined()

    const downloaded = await downloadRaw(clientId, created.body.id).expect(200)
    expect(downloaded.body).toEqual(PDF)
  })

  it('adds changes with their dates', async () => {
    const clientId = await aProfile('507111112')

    await addDocument(clientId, { kind: 'CHANGE', changedOn: '2025-01-10' }, PDF, 'c1.pdf').expect(201)
    await addDocument(clientId, { kind: 'CHANGE', changedOn: '2026-05-10' }, PDF_2, 'c2.pdf').expect(201)

    const listed = await request(app.getHttpServer()).get(baseUrl(clientId)).set('Cookie', cookie).expect(200)
    expect(listed.body).toHaveLength(2)
    expect(listed.body.map((d: { changedOn: string }) => d.changedOn).sort()).toEqual(['2025-01-10', '2026-05-10'])
  })

  it('keeps an accented filename', async () => {
    const clientId = await aProfile('507111113')
    const created = await addDocument(clientId, { kind: 'START' }, PDF, 'Declaração de início.pdf').expect(201)

    const downloaded = await downloadRaw(clientId, created.body.id).expect(200)
    expect(downloaded.headers['content-disposition']).toMatch(/^attachment;/)
    expect(downloaded.headers['content-disposition']).toContain(
      `filename*=UTF-8''Declara%C3%A7%C3%A3o%20de%20in%C3%ADcio.pdf`,
    )
  })

  it('refuses a second start', async () => {
    const clientId = await aProfile('507111114')
    await addDocument(clientId, { kind: 'START' }, PDF, 'inicio1.pdf').expect(201)

    const refused = await addDocument(clientId, { kind: 'START' }, PDF_2, 'inicio2.pdf').expect(409)
    expect(refused.body.error.code).toBe('activity_documents.start_exists')
    expect(await prisma.activityDocument.count({ where: { clientId } })).toBe(1)
    expect(await readdir(join(process.env.ATTACHMENTS_DIR!, clientId))).toHaveLength(1)
  })

  it('refuses a change dated after today', async () => {
    const clientId = await aProfile('507111115')
    const tomorrow = dateOffsetDays(1)

    const refused = await addDocument(clientId, { kind: 'CHANGE', changedOn: tomorrow }, PDF, 'futuro.pdf').expect(422)
    expect(refused.body.error.code).toBe('activity_documents.date_in_future')
    expect(await prisma.activityDocument.count({ where: { clientId } })).toBe(0)
    await expect(readdir(join(process.env.ATTACHMENTS_DIR!, clientId))).rejects.toThrow()
  })

  it('accepts a change dated before the profile start', async () => {
    const clientId = await aProfile('507111116')

    await addDocument(clientId, { kind: 'CHANGE', changedOn: '2020-01-01' }, PDF, 'antiga.pdf').expect(201)
  })

  it('refuses a change without a date', async () => {
    const clientId = await aProfile('507111117')

    const refused = await addDocument(clientId, { kind: 'CHANGE' }, PDF, 'sem-data.pdf').expect(422)
    expect(refused.body.error.code).toBe('common.validation_failed')
  })

  it('replaces the current situation, removing the old file', async () => {
    const clientId = await aProfile('507111118')
    const start = await addDocument(clientId, { kind: 'START' }, PDF, 'inicio.pdf').expect(201)
    const first = await putCurrent(clientId, PDF, 'situacao-1.pdf').expect(200)
    const second = await putCurrent(clientId, PDF_2, 'situacao-2.pdf').expect(200)

    const currents = await prisma.activityDocument.findMany({ where: { clientId, kind: 'CURRENT' } })
    expect(currents).toHaveLength(1)
    expect(currents[0]?.id).toBe(second.body.id)

    const filesOnDisk = (await readdir(join(process.env.ATTACHMENTS_DIR!, clientId))).sort()
    expect(filesOnDisk).toEqual([start.body.id, second.body.id].sort())

    const downloaded = await downloadRaw(clientId, second.body.id).expect(200)
    expect(downloaded.body).toEqual(PDF_2)

    await downloadRaw(clientId, first.body.id).expect(404)
  })

  it('keeps the previous current situation when the replacement is refused', async () => {
    const clientId = await aProfile('507111119')
    const first = await putCurrent(clientId, PDF, 'situacao-1.pdf').expect(200)

    const refused = await putCurrent(clientId, PNG, 'fake.pdf', 'application/pdf').expect(415)
    expect(refused.body.error.code).toBe('attachments.type_not_allowed')

    const downloaded = await downloadRaw(clientId, first.body.id).expect(200)
    expect(downloaded.body).toEqual(PDF)
  })

  it('serialises two replacements of the current situation', async () => {
    const clientId = await aProfile('507111120')

    const [first, second] = await Promise.all([
      putCurrent(clientId, PDF, 'a.pdf'),
      putCurrent(clientId, PDF_2, 'b.pdf'),
    ])
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)

    const currents = await prisma.activityDocument.findMany({ where: { clientId, kind: 'CURRENT' } })
    expect(currents).toHaveLength(1)
    const filesOnDisk = await readdir(join(process.env.ATTACHMENTS_DIR!, clientId))
    expect(filesOnDisk).toEqual([currents[0]!.id])
  })

  it('deletes a document and its file', async () => {
    const clientId = await aProfile('507111121')
    const created = await addDocument(clientId, { kind: 'START' }, PDF, 'inicio.pdf').expect(201)

    await request(app.getHttpServer())
      .delete(`${baseUrl(clientId)}/${created.body.id}`)
      .set('Cookie', cookie)
      .set('X-Requested-With', 'ledger-hq')
      .expect(204)

    await downloadRaw(clientId, created.body.id).expect(404)
    expect(await readdir(join(process.env.ATTACHMENTS_DIR!, clientId))).toEqual([])
  })

  it('answers one delete and refuses the other when two delete the same document', async () => {
    const clientId = await aProfile('507111130')
    const created = await addDocument(clientId, { kind: 'START' }, PDF, 'inicio.pdf').expect(201)
    const deleteIt = () =>
      request(app.getHttpServer())
        .delete(`${baseUrl(clientId)}/${created.body.id}`)
        .set('Cookie', cookie)
        .set('X-Requested-With', 'ledger-hq')

    const [first, second] = await whileDocumentLocked(created.body.id, 2, () =>
      Promise.all([deleteIt().then((r) => r), deleteIt().then((r) => r)]),
    )

    expect([first.status, second.status].sort()).toEqual([204, 404])
    expect(await prisma.activityDocument.count({ where: { clientId } })).toBe(0)
    expect(await readdir(join(process.env.ATTACHMENTS_DIR!, clientId))).toEqual([])
  })

  it('never answers 500 when the current situation is deleted while it is replaced', async () => {
    const clientId = await aProfile('507111131')
    const first = await putCurrent(clientId, PDF, 'situacao-1.pdf').expect(200)

    const [replaced, deleted] = await whileDocumentLocked(first.body.id, 2, () =>
      Promise.all([
        putCurrent(clientId, PDF_2, 'situacao-2.pdf').then((response) => response),
        request(app.getHttpServer())
          .delete(`${baseUrl(clientId)}/${first.body.id}`)
          .set('Cookie', cookie)
          .set('X-Requested-With', 'ledger-hq')
          .then((response) => response),
      ]),
    )

    expect(replaced.status).toBe(200)
    expect([204, 404]).toContain(deleted.status)
    const currents = await prisma.activityDocument.findMany({ where: { clientId, kind: 'CURRENT' } })
    expect(currents.map((row) => row.id)).toEqual([replaced.body.id])
    expect(await readdir(join(process.env.ATTACHMENTS_DIR!, clientId))).toEqual([replaced.body.id])
  })

  it('finds a document only under its own profile', async () => {
    const profileA = await aProfile('507111122')
    const profileB = await aProfile('507111123')
    const created = await addDocument(profileA, { kind: 'START' }, PDF, 'a.pdf').expect(201)

    await downloadRaw(profileB, created.body.id).expect(404)
    await request(app.getHttpServer())
      .delete(`${baseUrl(profileB)}/${created.body.id}`)
      .set('Cookie', cookie)
      .set('X-Requested-With', 'ledger-hq')
      .expect(404)

    expect(await prisma.activityDocument.count({ where: { id: created.body.id } })).toBe(1)
  })

  it('refuses everything for a client with no fiscal profile', async () => {
    const clientId = await aClientWithoutProfile('507111124')

    const listed = await request(app.getHttpServer()).get(baseUrl(clientId)).set('Cookie', cookie).expect(404)
    expect(listed.body.error.code).toBe('common.not_found')

    const added = await addDocument(clientId, { kind: 'START' }, PDF, 'inicio.pdf').expect(404)
    expect(added.body.error.code).toBe('common.not_found')

    const replaced = await putCurrent(clientId, PDF, 'situacao.pdf').expect(404)
    expect(replaced.body.error.code).toBe('common.not_found')

    await expect(readdir(join(process.env.ATTACHMENTS_DIR!, clientId))).rejects.toThrow()
  })

  it('answers 410 when the file is missing', async () => {
    const clientId = await aProfile('507111125')
    const created = await addDocument(clientId, { kind: 'START' }, PDF, 'inicio.pdf').expect(201)

    await rm(join(process.env.ATTACHMENTS_DIR!, clientId, String(created.body.id)), { force: true })

    const response = await downloadRaw(clientId, created.body.id).expect(410)
    expect(JSON.parse(response.body.toString('utf8')).error.code).toBe('attachments.file_missing')
  })

  it('refuses a file over the limit', async () => {
    const clientId = await aProfile('507111126')
    const oversized = Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024, 0x41)])

    const response = await addDocument(clientId, { kind: 'START' }, oversized, 'huge.pdf').expect(413)
    expect(response.body).toEqual({
      error: { code: 'attachments.too_large', params: { maxBytes: 10 * 1024 * 1024 } },
    })
    expect(await prisma.activityDocument.count({ where: { clientId } })).toBe(0)
  })

  it('refuses a body with no file', async () => {
    const clientId = await aProfile('507111127')

    const response = await request(app.getHttpServer())
      .post(baseUrl(clientId))
      .set('Cookie', cookie)
      .set('X-Requested-With', 'ledger-hq')
      .field('kind', 'START')
      .expect(422)

    expect(response.body).toEqual({ error: { code: 'common.validation_failed', params: {} } })
  })

  it('refuses every route without a session', async () => {
    const clientId = await aProfile('507111128')
    const id = uuidv7()

    const checks = [
      () => request(app.getHttpServer()).get(baseUrl(clientId)),
      () => request(app.getHttpServer()).post(baseUrl(clientId)).set('X-Requested-With', 'ledger-hq'),
      () => request(app.getHttpServer()).put(`${baseUrl(clientId)}/current`).set('X-Requested-With', 'ledger-hq'),
      () => request(app.getHttpServer()).get(`${baseUrl(clientId)}/${id}`),
      () => request(app.getHttpServer()).delete(`${baseUrl(clientId)}/${id}`).set('X-Requested-With', 'ledger-hq'),
    ]

    for (const call of checks) {
      const response = await call().expect(401)
      expect(response.body).toEqual({ error: { code: 'auth.session_expired', params: {} } })
    }
  })

  it('audits adding, replacing and deleting', async () => {
    const clientId = await aProfile('507111129')

    await addDocument(clientId, { kind: 'START' }, PDF, 'inicio.pdf').expect(201)
    await putCurrent(clientId, PDF, 'sit-1.pdf').expect(200)
    const replaced = await putCurrent(clientId, PDF_2, 'sit-2.pdf').expect(200)
    await request(app.getHttpServer())
      .delete(`${baseUrl(clientId)}/${replaced.body.id}`)
      .set('Cookie', cookie)
      .set('X-Requested-With', 'ledger-hq')
      .expect(204)

    const events = await prisma.auditEvent.findMany({
      where: { entityType: 'FiscalProfile', entityId: clientId },
      orderBy: { occurredAt: 'asc' },
    })

    expect(events.map((e) => ({ action: e.action, metadata: e.metadata }))).toEqual([
      { action: 'activity_document.added', metadata: { kind: 'START', filename: 'inicio.pdf' } },
      {
        action: 'activity_document.replaced',
        metadata: { kind: 'CURRENT', filename: 'sit-1.pdf', previousFilename: null },
      },
      {
        action: 'activity_document.replaced',
        metadata: { kind: 'CURRENT', filename: 'sit-2.pdf', previousFilename: 'sit-1.pdf' },
      },
      { action: 'activity_document.deleted', metadata: { kind: 'CURRENT', filename: 'sit-2.pdf' } },
    ])
  })
})
