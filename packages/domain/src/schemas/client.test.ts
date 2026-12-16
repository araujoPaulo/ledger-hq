import { describe, expect, it } from 'vitest'
import { createClientSchema, updateClientSchema } from './client'

const company = {
  kind: 'COMPANY',
  name: 'Padaria Central, Lda.',
  taxId: '501442600',
  accounting: 'ORGANIZED',
  legalForm: 'LDA',
} as const

const individual = {
  kind: 'INDIVIDUAL',
  name: 'Maria Santos',
  taxId: '123456789',
  accounting: 'SIMPLIFIED',
} as const

describe('createClientSchema', () => {
  it('accepts a company with a legal form', () => {
    expect(createClientSchema.safeParse(company).success).toBe(true)
  })

  it('accepts an individual with optional personal fields', () => {
    const result = createClientSchema.safeParse({
      ...individual,
      socialSecurityNo: '11234567890',
      dateOfBirth: '1980-07-14',
    })

    expect(result.success).toBe(true)
  })

  it('rejects a company without a legal form', () => {
    const { legalForm: _omitted, ...withoutLegalForm } = company

    expect(createClientSchema.safeParse(withoutLegalForm).success).toBe(false)
  })

  it('rejects a legal form on an individual', () => {
    const result = createClientSchema.safeParse({ ...individual, legalForm: 'LDA' })

    expect(result.success).toBe(false)
  })

  it('rejects personal fields on a company', () => {
    const result = createClientSchema.safeParse({
      ...company,
      socialSecurityNo: '11234567890',
    })

    expect(result.success).toBe(false)
  })

  it('rejects an invalid tax number', () => {
    expect(createClientSchema.safeParse({ ...company, taxId: '501442601' }).success).toBe(false)
  })

  it('trims the name and rejects an empty one', () => {
    const parsed = createClientSchema.parse({ ...company, name: '  Padaria  ' })
    expect(parsed.name).toBe('Padaria')

    expect(createClientSchema.safeParse({ ...company, name: '   ' }).success).toBe(false)
  })

  it('rejects a malformed date of birth', () => {
    const result = createClientSchema.safeParse({ ...individual, dateOfBirth: '14/07/1980' })

    expect(result.success).toBe(false)
  })
})

describe('citizen card fields', () => {
  it('stores the number normalised, with its expiry date', () => {
    const parsed = createClientSchema.parse({
      ...individual,
      citizenCardNo: '00000000 0 zz4',
      citizenCardExpiresOn: '2031-05-20',
    })

    expect(parsed).toMatchObject({ citizenCardNo: '000000000ZZ4', citizenCardExpiresOn: '2031-05-20' })
  })

  it.each([{ citizenCardNo: '000000000ZZ4' }, { citizenCardExpiresOn: '2031-05-20' }])(
    'accepts either field alone (%o)',
    (field) => {
      expect(createClientSchema.safeParse({ ...individual, ...field }).success).toBe(true)
      expect(updateClientSchema.safeParse({ kind: 'INDIVIDUAL', ...field }).success).toBe(true)
    },
  )

  it('rejects a number whose check digit is wrong', () => {
    expect(createClientSchema.safeParse({ ...individual, citizenCardNo: '000000000ZZ5' }).success).toBe(false)
  })

  it.each([{ citizenCardNo: '000000000ZZ4' }, { citizenCardExpiresOn: '2031-05-20' }])(
    'rejects card data on a company (%o)',
    (field) => {
      expect(createClientSchema.safeParse({ ...company, ...field }).success).toBe(false)
    },
  )

  it('does not let a client write the notified date', () => {
    const field = { citizenCardNotifiedOn: '2026-12-16' }

    expect(createClientSchema.safeParse({ ...individual, ...field }).success).toBe(false)
    expect(updateClientSchema.safeParse({ kind: 'INDIVIDUAL', ...field }).success).toBe(false)
  })
})
