import { beforeEach, describe, expect, it } from 'vitest'
import { uuidv7 } from 'uuidv7'
import { getTestPrisma, resetDatabase } from './database.js'

const prisma = getTestPrisma()

async function createCompany(taxId: string): Promise<string> {
  const id = uuidv7()
  await prisma.client.create({
    data: { id, kind: 'COMPANY', name: 'Padaria Central, Lda.', taxId, accounting: 'ORGANIZED', legalForm: 'LDA' },
  })
  return id
}

async function createIndividual(taxId: string): Promise<string> {
  const id = uuidv7()
  await prisma.client.create({
    data: { id, kind: 'INDIVIDUAL', name: 'Maria Santos', taxId, accounting: 'SIMPLIFIED' },
  })
  return id
}

async function createClient(taxId: string, name = 'Test Client'): Promise<string> {
  const client = await prisma.client.create({
    data: { id: uuidv7(), kind: 'COMPANY', name, taxId, accounting: 'ORGANIZED', legalForm: 'LDA' },
  })
  return client.id
}

function employment(employerId: string, employeeId: string, startedOn: string, endedOn?: string) {
  return {
    id: uuidv7(),
    employerId,
    employerKind: 'COMPANY' as const,
    employeeId,
    employeeKind: 'INDIVIDUAL' as const,
    startedOn: new Date(`${startedOn}T00:00:00Z`),
    endedOn: endedOn === undefined ? null : new Date(`${endedOn}T00:00:00Z`),
  }
}

beforeEach(resetDatabase)

describe('client kind constraints', () => {
  it('rejects a company without a legal form', async () => {
    await expect(
      prisma.client.create({
        data: { id: uuidv7(), kind: 'COMPANY', name: 'X', taxId: '501442600', accounting: 'ORGANIZED' },
      }),
    ).rejects.toThrow(/client_kind_fields/)
  })

  it('rejects a legal form on an individual', async () => {
    await expect(
      prisma.client.create({
        data: {
          id: uuidv7(),
          kind: 'INDIVIDUAL',
          name: 'Y',
          taxId: '123456789',
          accounting: 'SIMPLIFIED',
          legalForm: 'LDA',
        },
      }),
    ).rejects.toThrow(/client_kind_fields/)
  })

  it('rejects a social security number on a company', async () => {
    await expect(
      prisma.client.create({
        data: {
          id: uuidv7(),
          kind: 'COMPANY',
          name: 'Z',
          taxId: '501442600',
          accounting: 'ORGANIZED',
          legalForm: 'LDA',
          socialSecurityNo: '21234567890',
        },
      }),
    ).rejects.toThrow(/client_kind_fields/)
  })

  it('rejects a date of birth on a company', async () => {
    await expect(
      prisma.client.create({
        data: {
          id: uuidv7(),
          kind: 'COMPANY',
          name: 'W',
          taxId: '501442600',
          accounting: 'ORGANIZED',
          legalForm: 'LDA',
          dateOfBirth: new Date('1990-01-01T00:00:00Z'),
        },
      }),
    ).rejects.toThrow(/client_kind_fields/)
  })

  it.each([
    ['citizen card number', { citizenCardNo: '000000000ZZ4' }],
    ['citizen card expiry date', { citizenCardExpiresOn: new Date('2031-05-20T00:00:00Z') }],
    ['citizen card notified date', { citizenCardNotifiedOn: new Date('2026-12-16T00:00:00Z') }],
  ])('rejects a %s on a company', async (_field, cardData) => {
    await expect(
      prisma.client.create({
        data: {
          id: uuidv7(),
          kind: 'COMPANY',
          name: 'V',
          taxId: '501442600',
          accounting: 'ORGANIZED',
          legalForm: 'LDA',
          ...cardData,
        },
      }),
    ).rejects.toThrow(/client_kind_fields/)
  })
})

describe('employment constraints', () => {
  it('accepts an open-ended spell between a company and a person', async () => {
    const employerId = await createCompany('501442600')
    const employeeId = await createIndividual('123456789')

    const created = await prisma.employment.create({ data: employment(employerId, employeeId, '2024-01-15') })

    expect(created.endedOn).toBeNull()
  })

  it('rejects a person as the employer', async () => {
    const personA = await createIndividual('123456789')
    const personB = await createIndividual('999999990')

    await expect(
      prisma.employment.create({
        data: { ...employment(personA, personB, '2024-01-15'), employerKind: 'INDIVIDUAL' },
      }),
    ).rejects.toThrow(/employment_employer_is_company/)
  })

  it('rejects a company as the employee', async () => {
    const employerId = await createCompany('501442600')
    const employeeCompanyId = await createCompany('999999990')

    await expect(
      prisma.employment.create({
        data: { ...employment(employerId, employeeCompanyId, '2024-01-15'), employeeKind: 'COMPANY' },
      }),
    ).rejects.toThrow(/employment_employee_is_individual/)
  })

  it('rejects an employment where the employer and employee are the same client', async () => {
    const companyId = await createCompany('501442600')

    // Confirmed against the raw constraint (see the report): Postgres checks
    // non-deferred CHECK constraints inline during the insert, before the
    // AFTER-ROW triggers that enforce the composite foreign keys run, so
    // "employment_not_self" is what actually rejects this row.
    await expect(
      prisma.employment.create({ data: employment(companyId, companyId, '2024-01-15') }),
    ).rejects.toThrow(/employment_not_self/)
  })

  it('rejects overlapping spells for the same pair', async () => {
    const employerId = await createCompany('501442600')
    const employeeId = await createIndividual('123456789')

    await prisma.employment.create({ data: employment(employerId, employeeId, '2024-01-01', '2024-12-31') })

    await expect(
      prisma.employment.create({ data: employment(employerId, employeeId, '2024-06-01', '2025-01-31') }),
    ).rejects.toThrow(/employment_no_overlap/)
  })

  it('accepts consecutive spells for the same pair', async () => {
    const employerId = await createCompany('501442600')
    const employeeId = await createIndividual('123456789')

    await prisma.employment.create({ data: employment(employerId, employeeId, '2024-01-01', '2024-12-31') })
    const second = await prisma.employment.create({ data: employment(employerId, employeeId, '2025-01-01') })

    expect(second.startedOn).toEqual(new Date('2025-01-01T00:00:00Z'))
  })

  it('accepts concurrent spells with two different employers', async () => {
    const firstEmployer = await createCompany('501442600')
    const secondEmployer = await createCompany('999999990')
    const employeeId = await createIndividual('123456789')

    await prisma.employment.create({ data: employment(firstEmployer, employeeId, '2024-01-01') })

    await expect(
      prisma.employment.create({ data: employment(secondEmployer, employeeId, '2024-06-01') }),
    ).resolves.toBeDefined()
  })

  it('rejects an end date before the start date', async () => {
    const employerId = await createCompany('501442600')
    const employeeId = await createIndividual('123456789')

    await expect(
      prisma.employment.create({ data: employment(employerId, employeeId, '2024-06-01', '2024-01-01') }),
    ).rejects.toThrow(/employment_ended_after_started/)
  })
})

describe('fiscal profile constraints', () => {
  function fiscalProfile(clientId: string, startedAt: string, obligationsFrom: string | null) {
    return {
      clientId,
      hasOpenActivity: true,
      vatRegime: 'MONTHLY' as const,
      incomeTax: 'CIT' as const,
      hasEmployees: false,
      hasWithholding: false,
      isVatCashBasis: false,
      startedAt: new Date(`${startedAt}T00:00:00Z`),
      obligationsFrom: obligationsFrom === null ? null : new Date(`${obligationsFrom}T00:00:00Z`),
    }
  }

  it('rejects an obligationsFrom before startedAt', async () => {
    const clientId = await createCompany('501442600')

    await expect(
      prisma.fiscalProfile.create({ data: fiscalProfile(clientId, '2026-05-01', '2026-04-30') }),
    ).rejects.toThrow(/fiscal_profile_obligations_from_after_started/)
  })

  it('accepts an obligationsFrom on or after startedAt, or none', async () => {
    const first = await createCompany('501442600')
    const second = await createClient('500000003')
    const third = await createClient('500000004')

    await expect(prisma.fiscalProfile.create({ data: fiscalProfile(first, '2026-05-01', '2026-05-01') })).resolves.toBeDefined()
    await expect(prisma.fiscalProfile.create({ data: fiscalProfile(second, '2026-05-01', '2026-08-01') })).resolves.toBeDefined()
    await expect(prisma.fiscalProfile.create({ data: fiscalProfile(third, '2026-05-01', null) })).resolves.toBeDefined()
  })
})

describe('credential constraints', () => {
  it('rejects two credentials with the same client, platform and label', async () => {
    const client = await prisma.client.create({
      data: { id: uuidv7(), kind: 'COMPANY', name: 'X', taxId: '500000001', accounting: 'ORGANIZED', legalForm: 'LDA' },
    })
    const platform = await prisma.platform.create({
      data: { id: uuidv7(), name: 'Test Platform', authKind: 'PASSWORD' },
    })
    const shared = { clientId: client.id, platformId: platform.id, label: 'Acesso principal' }

    await prisma.credential.create({ data: { id: uuidv7(), ...shared } })

    await expect(prisma.credential.create({ data: { id: uuidv7(), ...shared } })).rejects.toThrow()
  })
})

describe('obligation constraints', () => {
  it('rejects two instances with the same client, definition and period start', async () => {
    const prisma = getTestPrisma()
    const client = await prisma.client.create({
      data: { id: uuidv7(), kind: 'COMPANY', name: 'X', taxId: '500000002', accounting: 'ORGANIZED', legalForm: 'LDA' },
    })
    const definition = await prisma.obligationDefinition.create({
      data: { code: 'TEST_OBLIGATION', name: 'Test', authority: 'TAX', periodicity: 'MONTHLY', source: 'CATALOG' },
    })
    const shared = {
      clientId: client.id,
      definitionCode: definition.code,
      periodStart: new Date('2026-01-01T00:00:00Z'),
      periodEnd: new Date('2026-01-31T00:00:00Z'),
      periodLabel: '2026-01',
      dueDate: new Date('2026-03-20T00:00:00Z'),
    }

    await prisma.obligationInstance.create({ data: { id: uuidv7(), ...shared } })

    await expect(prisma.obligationInstance.create({ data: { id: uuidv7(), ...shared } })).rejects.toThrow()
  })
})

describe('billing constraints', () => {
  it('rejects two charges with the same client, plan and period label', async () => {
    const prisma = getTestPrisma()
    const client = await prisma.client.create({
      data: { id: uuidv7(), kind: 'COMPANY', name: 'Y', taxId: '500000003', accounting: 'ORGANIZED', legalForm: 'LDA' },
    })
    const plan = await prisma.retainerPlan.create({
      data: { id: uuidv7(), clientId: client.id, amountCents: 9000, periodicity: 'MONTHLY', dueDayOfMonth: 8, validFrom: new Date('2026-01-01T00:00:00Z') },
    })
    const shared = {
      clientId: client.id,
      kind: 'RETAINER' as const,
      description: 'Retainer',
      periodLabel: '2026-01',
      amountCents: 9000,
      issuedOn: new Date('2026-01-01T00:00:00Z'),
      dueOn: new Date('2026-01-08T00:00:00Z'),
      planId: plan.id,
    }

    await prisma.charge.create({ data: { id: uuidv7(), ...shared } })

    await expect(prisma.charge.create({ data: { id: uuidv7(), ...shared } })).rejects.toThrow()
  })

  it('allows two EXTRA charges with the same client and no period label (planId is null for both)', async () => {
    const prisma = getTestPrisma()
    const client = await prisma.client.create({
      data: { id: uuidv7(), kind: 'COMPANY', name: 'Z', taxId: '500000004', accounting: 'ORGANIZED', legalForm: 'LDA' },
    })
    const shared = {
      clientId: client.id,
      kind: 'EXTRA' as const,
      description: 'Extra work',
      periodLabel: null,
      amountCents: 15000,
      issuedOn: new Date('2026-01-01T00:00:00Z'),
      dueOn: new Date('2026-02-01T00:00:00Z'),
      planId: null,
    }

    await prisma.charge.create({ data: { id: uuidv7(), ...shared } })
    // Must not throw — two EXTRA charges never collide on the unique
    // constraint, since Postgres treats each NULL planId as distinct.
    await expect(prisma.charge.create({ data: { id: uuidv7(), ...shared } })).resolves.toBeDefined()
  })

  it('rejects two overlapping in-force retainer plans for the same client', async () => {
    const prisma = getTestPrisma()
    const client = await prisma.client.create({
      data: { id: uuidv7(), kind: 'COMPANY', name: 'W', taxId: '500000005', accounting: 'ORGANIZED', legalForm: 'LDA' },
    })
    await prisma.retainerPlan.create({
      data: { id: uuidv7(), clientId: client.id, amountCents: 9000, periodicity: 'MONTHLY', dueDayOfMonth: 8, validFrom: new Date('2026-01-01T00:00:00Z') },
    })

    await expect(
      prisma.retainerPlan.create({
        data: { id: uuidv7(), clientId: client.id, amountCents: 12000, periodicity: 'MONTHLY', dueDayOfMonth: 8, validFrom: new Date('2026-06-01T00:00:00Z') },
      }),
    ).rejects.toThrow()
  })

  it('the charge_balances view derives status and outstanding balance without a stored column', async () => {
    const prisma = getTestPrisma()
    const client = await prisma.client.create({
      data: { id: uuidv7(), kind: 'COMPANY', name: 'V', taxId: '500000006', accounting: 'ORGANIZED', legalForm: 'LDA' },
    })
    const charge = await prisma.charge.create({
      data: {
        id: uuidv7(),
        clientId: client.id,
        kind: 'EXTRA',
        description: 'Test',
        amountCents: 10000,
        issuedOn: new Date('2026-01-01T00:00:00Z'),
        dueOn: new Date('2026-01-08T00:00:00Z'),
      },
    })
    const payment = await prisma.payment.create({
      data: { id: uuidv7(), clientId: client.id, amountCents: 4000, receivedOn: new Date('2026-01-05T00:00:00Z'), method: 'TRANSFER' },
    })
    await prisma.paymentAllocation.create({ data: { id: uuidv7(), paymentId: payment.id, chargeId: charge.id, amountCents: 4000 } })

    const rows = await prisma.$queryRaw<Array<{ outstandingCents: number; status: string }>>`
      SELECT "outstandingCents", status FROM charge_balances WHERE id = ${charge.id}::uuid
    `
    expect(rows).toHaveLength(1)
    expect(typeof rows[0]!.outstandingCents).toBe('number')
    expect(rows[0]!.outstandingCents).toBe(6000)
    expect(rows[0]!.status).toBe('PARTIAL')
  })
})

describe('search vectors', () => {
  // Review Focus 5: accents fold both ways, and a number matches by prefix.
  it('finds an accented name from an unaccented query and back', async () => {
    await createClient('501111111', 'Padaria Araújo, Lda.')

    const unaccented = await prisma.$queryRaw<Array<{ name: string }>>`
      SELECT name FROM "Client" WHERE "searchVector" @@ to_tsquery('portuguese_unaccent', 'araujo:*')
    `
    const accented = await prisma.$queryRaw<Array<{ name: string }>>`
      SELECT name FROM "Client" WHERE "searchVector" @@ to_tsquery('portuguese_unaccent', 'araújo:*')
    `

    expect(unaccented).toHaveLength(1)
    expect(accented).toHaveLength(1)
  })

  it('finds a client by the first digits of its tax number', async () => {
    await createClient('501442634', 'Padaria Central, Lda.')

    const rows = await prisma.$queryRaw<Array<{ name: string }>>`
      SELECT name FROM "Client" WHERE "searchVector" @@ to_tsquery('portuguese_unaccent', '5014:*')
    `

    expect(rows).toHaveLength(1)
  })

  it('recomputes the vector when the row changes', async () => {
    const clientId = await createClient('501222222', 'Old Name, Lda.')
    await prisma.client.update({ where: { id: clientId }, data: { name: 'Renamed Bakery, Lda.' } })

    const stale = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "Client" WHERE "searchVector" @@ to_tsquery('portuguese_unaccent', 'old:*')
    `
    const fresh = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "Client" WHERE "searchVector" @@ to_tsquery('portuguese_unaccent', 'renamed:*')
    `

    expect(stale).toEqual([])
    expect(fresh).toHaveLength(1)
  })

  it('weights a name above a note', async () => {
    await createClient('501333333', 'Talho Silva, Lda.')
    const otherId = await createClient('501444444', 'Mercearia Costa, Lda.')
    await prisma.client.update({ where: { id: otherId }, data: { notes: 'Talho vizinho do Silva' } })

    const rows = await prisma.$queryRaw<Array<{ name: string; rank: number }>>`
      SELECT name, ts_rank_cd("searchVector", to_tsquery('portuguese_unaccent', 'silva:*')) AS rank
      FROM "Client"
      WHERE "searchVector" @@ to_tsquery('portuguese_unaccent', 'silva:*')
      ORDER BY rank DESC
    `

    expect(rows[0]?.name).toBe('Talho Silva, Lda.')
  })
})

describe('search vector guard (the migrate dev drift hazard)', () => {
  // `prisma migrate dev` cannot tell a GENERATED ALWAYS AS (...) STORED column
  // or a GIN index it doesn't recognise from schema.prisma apart from
  // something safe to drop — see the header of the search_vectors migration
  // for the full story. If a future `migrate dev` run (or schema drift) ever
  // strips the configuration or an index, search silently degrades to
  // sequential scans with no error anywhere. This test turns that into a red
  // test instead of silence.
  it('keeps the portuguese_unaccent configuration and all five GIN search indexes on a freshly migrated database', async () => {
    const configs = await prisma.$queryRaw<Array<{ cfgname: string }>>`
      SELECT cfgname FROM pg_ts_config WHERE cfgname = 'portuguese_unaccent'
    `
    expect(configs).toHaveLength(1)

    const indexes = await prisma.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE indexname IN (
        'Client_searchVector_idx',
        'Platform_searchVector_idx',
        'ObligationDefinition_searchVector_idx',
        'ObligationInstance_searchVector_idx',
        'Charge_searchVector_idx'
      )
      ORDER BY indexname
    `
    expect(indexes.map((row) => row.indexname)).toEqual([
      'Charge_searchVector_idx',
      'Client_searchVector_idx',
      'ObligationDefinition_searchVector_idx',
      'ObligationInstance_searchVector_idx',
      'Platform_searchVector_idx',
    ])
    expect(indexes.every((row) => row.indexdef.includes('USING gin'))).toBe(true)
  })
})

describe('payment_credits view', () => {
  it('reports the unallocated remainder as credit, as a JSON-safe number', async () => {
    const clientId = await createClient('501111111')
    const chargeId = uuidv7()
    await prisma.charge.create({
      data: {
        id: chargeId,
        clientId,
        kind: 'EXTRA',
        description: 'Ad-hoc',
        amountCents: 5000,
        issuedOn: new Date('2026-01-01T00:00:00Z'),
        dueOn: new Date('2026-01-31T00:00:00Z'),
      },
    })
    const paymentId = uuidv7()
    await prisma.payment.create({
      data: { id: paymentId, clientId, amountCents: 12000, receivedOn: new Date('2026-02-01T00:00:00Z'), method: 'TRANSFER' },
    })
    await prisma.paymentAllocation.create({ data: { id: uuidv7(), paymentId, chargeId, amountCents: 5000 } })

    const [row] = await prisma.$queryRaw<Array<{ creditCents: number; allocatedCents: number }>>`
      SELECT "creditCents", "allocatedCents" FROM payment_credits WHERE "paymentId" = ${paymentId}::uuid
    `
    expect(row?.creditCents).toBe(7000)
    expect(row?.allocatedCents).toBe(5000)
    // ADR 0007: a missed ::int hands back a bigint and fails at
    // serialization, in the response, not here — so assert the type.
    expect(typeof row?.creditCents).toBe('number')
    expect(typeof row?.allocatedCents).toBe('number')
  })

  it('reports zero credit for a payment allocated to the last cent', async () => {
    const clientId = await createClient('501222222')
    const chargeId = uuidv7()
    await prisma.charge.create({
      data: {
        id: chargeId,
        clientId,
        kind: 'EXTRA',
        description: 'Ad-hoc',
        amountCents: 9000,
        issuedOn: new Date('2026-01-01T00:00:00Z'),
        dueOn: new Date('2026-01-31T00:00:00Z'),
      },
    })
    const paymentId = uuidv7()
    await prisma.payment.create({
      data: { id: paymentId, clientId, amountCents: 9000, receivedOn: new Date('2026-02-01T00:00:00Z'), method: 'TRANSFER' },
    })
    await prisma.paymentAllocation.create({ data: { id: uuidv7(), paymentId, chargeId, amountCents: 9000 } })

    const [row] = await prisma.$queryRaw<Array<{ creditCents: number }>>`
      SELECT "creditCents" FROM payment_credits WHERE "paymentId" = ${paymentId}::uuid
    `
    expect(row?.creditCents).toBe(0)
  })

  it('reports the full amount as credit for a payment with no allocations', async () => {
    const clientId = await createClient('501333333')
    const paymentId = uuidv7()
    await prisma.payment.create({
      data: { id: paymentId, clientId, amountCents: 27000, receivedOn: new Date('2026-02-01T00:00:00Z'), method: 'TRANSFER' },
    })

    const [row] = await prisma.$queryRaw<Array<{ creditCents: number }>>`
      SELECT "creditCents" FROM payment_credits WHERE "paymentId" = ${paymentId}::uuid
    `
    expect(row?.creditCents).toBe(27000)
  })
})

describe('ObligationAttachment', () => {
  async function anObligation(taxId: string): Promise<string> {
    const clientId = await createCompany(taxId)
    // `source` is required and has no default (schema.prisma's
    // DefinitionSource enum): CUSTOM, because this definition is a fixture,
    // not a row the catalog sync owns.
    await prisma.obligationDefinition.upsert({
      where: { code: 'TEST_ATTACHMENTS' },
      update: {},
      create: {
        code: 'TEST_ATTACHMENTS',
        name: 'Test obligation',
        authority: 'TAX',
        periodicity: 'MONTHLY',
        source: 'CUSTOM',
      },
    })
    const obligation = await prisma.obligationInstance.create({
      data: {
        id: uuidv7(),
        clientId,
        definitionCode: 'TEST_ATTACHMENTS',
        periodStart: new Date('2026-01-01T00:00:00Z'),
        periodEnd: new Date('2026-01-31T00:00:00Z'),
        periodLabel: '2026-01',
        dueDate: new Date('2026-02-20T00:00:00Z'),
      },
    })
    return obligation.id
  }

  it('stores the uploaded filename as data, not as a path', async () => {
    const obligationId = await anObligation('508111111')
    const id = uuidv7()

    await prisma.obligationAttachment.create({
      data: {
        id,
        obligationId,
        // Deliberately hostile: this is allowed in the column precisely
        // because it never reaches the filesystem (design §3.2).
        filename: '../../etc/passwd',
        contentType: 'application/pdf',
        sizeBytes: 1234,
        sha256: 'a'.repeat(64),
      },
    })

    const stored = await prisma.obligationAttachment.findUniqueOrThrow({ where: { id } })
    expect(stored.filename).toBe('../../etc/passwd')
    expect(stored.uploadedAt).toBeInstanceOf(Date)
  })

  it('cascades when the obligation is deleted', async () => {
    const obligationId = await anObligation('508222222')
    await prisma.obligationAttachment.create({
      data: { id: uuidv7(), obligationId, filename: 'receipt.pdf', contentType: 'application/pdf', sizeBytes: 10, sha256: 'b'.repeat(64) },
    })

    await prisma.obligationInstance.delete({ where: { id: obligationId } })

    expect(await prisma.obligationAttachment.count({ where: { obligationId } })).toBe(0)
  })

  it('refuses an attachment on an obligation that does not exist', async () => {
    await expect(
      prisma.obligationAttachment.create({
        data: { id: uuidv7(), obligationId: uuidv7(), filename: 'x.pdf', contentType: 'application/pdf', sizeBytes: 1, sha256: 'c'.repeat(64) },
      }),
    ).rejects.toThrow()
  })
})

describe('activity documents', () => {
  async function aProfile(taxId: string): Promise<string> {
    const clientId = await createCompany(taxId)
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

  function docData(
    clientId: string,
    kind: 'START' | 'CHANGE' | 'CURRENT',
    changedOn: string | null = kind === 'CHANGE' ? '2026-05-10' : null,
  ) {
    return {
      id: uuidv7(),
      clientId,
      kind,
      changedOn: changedOn === null ? null : new Date(`${changedOn}T00:00:00Z`),
      filename: 'doc.pdf',
      contentType: 'application/pdf',
      sizeBytes: 10,
      sha256: 'a'.repeat(64),
    }
  }

  it('rejects a second START for one profile', async () => {
    const clientId = await aProfile('508333331')
    await prisma.activityDocument.create({ data: docData(clientId, 'START') })

    await expect(prisma.activityDocument.create({ data: docData(clientId, 'START') })).rejects.toThrow(
      /ActivityDocument_one_start_and_one_current/,
    )
  })

  it('rejects a second CURRENT for one profile', async () => {
    const clientId = await aProfile('508333332')
    await prisma.activityDocument.create({ data: docData(clientId, 'CURRENT') })

    await expect(prisma.activityDocument.create({ data: docData(clientId, 'CURRENT') })).rejects.toThrow(
      /ActivityDocument_one_start_and_one_current/,
    )
  })

  it('accepts two CHANGE documents for one profile', async () => {
    const clientId = await aProfile('508333333')
    await prisma.activityDocument.create({ data: docData(clientId, 'CHANGE', '2025-01-10') })

    await expect(
      prisma.activityDocument.create({ data: docData(clientId, 'CHANGE', '2026-05-10') }),
    ).resolves.toBeDefined()
  })

  it('rejects a CHANGE without changedOn', async () => {
    const clientId = await aProfile('508333334')

    await expect(prisma.activityDocument.create({ data: docData(clientId, 'CHANGE', null) })).rejects.toThrow(
      /activity_document_changed_on/,
    )
  })

  it('rejects a START with changedOn', async () => {
    const clientId = await aProfile('508333335')

    await expect(prisma.activityDocument.create({ data: docData(clientId, 'START', '2024-03-01') })).rejects.toThrow(
      /activity_document_changed_on/,
    )
  })

  it('deletes documents when the fiscal profile is deleted', async () => {
    const clientId = await aProfile('508333336')
    await prisma.activityDocument.create({ data: docData(clientId, 'START') })
    await prisma.activityDocument.create({ data: docData(clientId, 'CHANGE', '2026-05-10') })

    await prisma.fiscalProfile.delete({ where: { clientId } })

    expect(await prisma.activityDocument.count({ where: { clientId } })).toBe(0)
  })
})
