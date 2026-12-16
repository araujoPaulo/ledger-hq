import { beforeEach, describe, expect, it } from 'vitest'
import { uuidv7 } from 'uuidv7'
import request from 'supertest'
import type { INestApplication } from '@nestjs/common'
import { getTestPrisma, resetDatabase } from './database.js'
import { createTestApp } from './app.js'
import { authenticate } from './authenticate.js'

const prisma = getTestPrisma()

let app: INestApplication
let cookie: string[]

beforeEach(async () => {
  await resetDatabase()
  app = await createTestApp()
  cookie = await authenticate(app)
})

/** Midnight UTC, the given number of days from today. */
function day(offset: number): Date {
  const date = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + offset)
  return date
}

const iso = (date: Date) => date.toISOString().slice(0, 10)

type Card = { expiresOn: Date; notifiedOn?: Date; archivedAt?: Date }

async function createIndividual(name: string, taxId: string, card: Card): Promise<string> {
  const client = await prisma.client.create({
    data: {
      id: uuidv7(),
      kind: 'INDIVIDUAL',
      name,
      taxId,
      accounting: 'SIMPLIFIED',
      email: 'cliente@example.com',
      phone: '912 345 678',
      citizenCardNo: '000000000ZZ4',
      citizenCardExpiresOn: card.expiresOn,
      citizenCardNotifiedOn: card.notifiedOn ?? null,
      archivedAt: card.archivedAt ?? null,
    },
  })
  return client.id
}

const getAlerts = () => request(app.getHttpServer()).get('/api/v1/alerts').set('Cookie', cookie)

describe('GET /alerts', () => {
  it('lists expired and expiring cards, earliest expiry first', async () => {
    await createIndividual('Ana Valente', '100000001', { expiresOn: day(15) })
    await createIndividual('João Costa', '100000002', { expiresOn: day(14) })
    const mariaId = await createIndividual('Maria Silva', '100000003', { expiresOn: day(-1) })

    const { body } = await getAlerts().expect(200)

    expect(body).toHaveLength(2)
    expect(body[0]).toEqual({
      type: 'CITIZEN_CARD',
      clientId: mariaId,
      clientName: 'Maria Silva',
      email: 'cliente@example.com',
      phone: '912 345 678',
      expiresOn: iso(day(-1)),
      status: 'EXPIRED',
    })
    expect(body[1]).toMatchObject({ clientName: 'João Costa', status: 'EXPIRING' })
  })

  it('leaves out clients already notified', async () => {
    await createIndividual('Maria Silva', '100000003', { expiresOn: day(7), notifiedOn: day(0) })

    expect((await getAlerts().expect(200)).body).toEqual([])
  })

  it('brings a client back once the card expires', async () => {
    await createIndividual('Maria Silva', '100000003', { expiresOn: day(-1), notifiedOn: day(-5) })

    const { body } = await getAlerts().expect(200)

    expect(body).toHaveLength(1)
    expect(body[0].status).toBe('EXPIRED')
  })

  it('leaves out archived clients', async () => {
    await createIndividual('Maria Silva', '100000003', { expiresOn: day(-1), archivedAt: new Date() })

    expect((await getAlerts().expect(200)).body).toEqual([])
  })

  it('requires a session', async () => {
    await request(app.getHttpServer()).get('/api/v1/alerts').expect(401)
  })
})
