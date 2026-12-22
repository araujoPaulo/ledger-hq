import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import type { INestApplication } from '@nestjs/common'
import { createTestApp } from './app.js'
import { getTestPrisma, resetDatabase } from './database.js'
import { authenticate } from './authenticate.js'
import { AuditService } from '../src/audit/audit.service.js'
import { ClientsService } from '../src/clients/clients.service.js'

const prisma = getTestPrisma()

const company = {
  kind: 'COMPANY',
  name: 'Padaria Central, Lda.',
  taxId: '509012345',
  accounting: 'ORGANIZED',
  legalForm: 'LDA',
}

const individual = {
  kind: 'INDIVIDUAL',
  name: 'Maria Santos',
  taxId: '234567813',
  accounting: 'SIMPLIFIED',
}

const companyProfile = {
  hasOpenActivity: true,
  vatRegime: 'QUARTERLY',
  incomeTax: 'CIT',
  hasEmployees: true,
  hasWithholding: true,
  isVatCashBasis: false,
  startedAt: '2020-01-01',
}

let app: INestApplication
let cookie: string[]

function post(path: string, body: unknown) {
  return request(app.getHttpServer())
    .post(`/api/v1${path}`)
    .set('Cookie', cookie)
    .set('X-Requested-With', 'ledger-hq')
    .send(body as object)
}

function importClient(client: unknown, fiscalProfile: unknown) {
  return post('/clients/import', { client, fiscalProfile })
}

/** Skips the friendly pre-check, so both requests of a race reach the write. */
function skipTaxIdPreCheck(): void {
  vi.spyOn(ClientsService.prototype as unknown as { assertTaxIdFree: () => Promise<void> }, 'assertTaxIdFree')
    .mockResolvedValue(undefined)
}

async function expectNothingWritten(): Promise<void> {
  expect(await prisma.client.count()).toBe(0)
  expect(await prisma.fiscalProfile.count()).toBe(0)
  expect(await prisma.auditEvent.count()).toBe(0)
}

beforeEach(async () => {
  await resetDatabase()
  app = await createTestApp()
  cookie = await authenticate(app)
})

afterEach(async () => {
  vi.restoreAllMocks()
  await app.close()
})

describe('POST /clients/import', () => {
  it('creates a client with its profile and records fiscal_profile.created', async () => {
    const response = await importClient(company, companyProfile).expect(201)

    expect(response.body).toMatchObject(company)
    const profile = await prisma.fiscalProfile.findUnique({ where: { clientId: response.body.id } })
    expect(profile).toMatchObject({ vatRegime: 'QUARTERLY', incomeTax: 'CIT', obligationsFrom: null })
    const events = await prisma.auditEvent.findMany()
    expect(events).toEqual([
      expect.objectContaining({
        entityType: 'FiscalProfile',
        entityId: response.body.id,
        action: 'fiscal_profile.created',
      }),
    ])
  })

  it('creates only the client when fiscalProfile is null', async () => {
    const response = await importClient(individual, null).expect(201)

    expect(response.body).toMatchObject(individual)
    expect(await prisma.client.count()).toBe(1)
    expect(await prisma.fiscalProfile.count()).toBe(0)
    expect(await prisma.auditEvent.count()).toBe(0)
  })

  it('creates nothing when the profile is inconsistent', async () => {
    const response = await importClient(company, { ...companyProfile, incomeTax: 'PIT_CATEGORY_B' }).expect(422)

    expect(response.body.error).toEqual({
      code: 'common.validation_failed',
      params: {
        issues: [
          { path: 'fiscalProfile.incomeTax', code: 'fiscal_profile.income_tax_incompatible_with_kind' },
        ],
      },
    })
    await expectNothingWritten()
  })

  it('names invalid fields with their prefix', async () => {
    const response = await importClient(
      { ...company, taxId: '123' },
      { ...companyProfile, startedAt: 'yesterday' },
    ).expect(422)

    const paths = response.body.error.params.issues.map((issue: { path: string }) => issue.path)
    expect(paths).toContain('client.taxId')
    expect(paths).toContain('fiscalProfile.startedAt')
    await expectNothingWritten()
  })

  it('creates nothing when writing the audit event fails', async () => {
    const record = vi.spyOn(AuditService.prototype, 'record').mockRejectedValue(new Error('audit is down'))

    await importClient(company, companyProfile).expect(500)

    expect(record).toHaveBeenCalledOnce()
    await expectNothingWritten()
  })

  it.each([
    ['active', null],
    ['archived', new Date()],
  ])('refuses the NIF of an %s client', async (_state, archivedAt) => {
    const existing = await post('/clients', company).expect(201)
    await prisma.client.update({ where: { id: existing.body.id }, data: { archivedAt } })

    const response = await importClient({ ...company, name: 'Outra, Lda.' }, companyProfile).expect(409)

    expect(response.body.error).toEqual({ code: 'clients.tax_id_taken', params: { taxId: company.taxId } })
    expect(await prisma.client.count()).toBe(1)
    expect((await prisma.client.findFirstOrThrow()).name).toBe(company.name)
    expect(await prisma.fiscalProfile.count()).toBe(0)
  })

  it('answers 201 and 409 to two simultaneous requests with one NIF', async () => {
    skipTaxIdPreCheck()

    const responses = await Promise.all([
      importClient(company, companyProfile),
      importClient(company, companyProfile),
    ])

    expect(responses.map((response) => response.status).sort()).toEqual([201, 409])
    expect(responses.find((response) => response.status === 409)?.body.error.code).toBe('clients.tax_id_taken')
    expect(await prisma.client.count()).toBe(1)
    expect(await prisma.fiscalProfile.count()).toBe(1)
    expect(await prisma.auditEvent.count()).toBe(1)
  })

  it('requires a session', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/clients/import')
      .set('X-Requested-With', 'ledger-hq')
      .send({ client: company, fiscalProfile: null })
      .expect(401)
    await expectNothingWritten()
  })
})

describe('POST /clients', () => {
  it('answers 201 and 409 to two simultaneous requests with one NIF', async () => {
    skipTaxIdPreCheck()

    const responses = await Promise.all([post('/clients', company), post('/clients', company)])

    expect(responses.map((response) => response.status).sort()).toEqual([201, 409])
    expect(responses.find((response) => response.status === 409)?.body.error.code).toBe('clients.tax_id_taken')
    expect(await prisma.client.count()).toBe(1)
  })
})
