import { describe, expect, it } from 'vitest'
import {
  formatCitizenCardNo,
  isValidCitizenCardNo,
  normaliseCitizenCardNo,
  splitCitizenCardNo,
} from './citizen-card'

describe('normaliseCitizenCardNo', () => {
  it('normalises spaces and case', () => {
    expect(normaliseCitizenCardNo(' 00000000 0 zz4 ')).toBe('000000000ZZ4')
  })
})

describe('isValidCitizenCardNo', () => {
  it.each(['000000000ZZ4', '000000000ZY6', '000000000A18'])('accepts %s', (value) => {
    expect(isValidCitizenCardNo(value)).toBe(true)
  })

  it.each([
    ['wrong check digit', '000000000ZZ5'],
    ['mistyped digit', '000000010ZZ4'],
    ['too short', '00000000ZZ4'],
    ['too long', '0000000000ZZ4'],
    ['letter among the digits', '0000A0000ZZ4'],
    ['letter as last character', '000000000ZZZ'],
    ['empty', ''],
  ])('rejects a number with %s', (_reason, value) => {
    expect(isValidCitizenCardNo(value)).toBe(false)
  })
})

describe('splitting and formatting', () => {
  it('splits a number into its stable and renewable parts', () => {
    expect(splitCitizenCardNo('000000000ZZ4')).toEqual({ number: '00000000', control: '0ZZ4' })
  })

  it('formats a number as printed on the card', () => {
    expect(formatCitizenCardNo('000000000ZZ4')).toBe('00000000 0 ZZ4')
  })
})
