import { describe, expect, it } from 'vitest'
import { citizenCardStatus, isCitizenCardAlertVisible } from './citizen-card-alert'

const today = '2026-12-16'

describe('citizenCardStatus', () => {
  it.each([
    ['2026-12-15', 'EXPIRED'],
    ['2026-12-16', 'EXPIRING'],
    ['2026-12-30', 'EXPIRING'],
    ['2026-12-31', 'VALID'],
  ] as const)('a card expiring on %s is %s', (expiresOn, status) => {
    expect(citizenCardStatus(expiresOn, today)).toBe(status)
  })
})

describe('isCitizenCardAlertVisible', () => {
  it.each([
    ['valid card', '2026-12-31', null, false],
    ['expiring, not notified', '2026-12-20', null, true],
    ['expiring, notified', '2026-12-20', '2026-12-10', false],
    ['expired, not notified', '2026-12-15', null, true],
    ['expired, notified before expiry', '2026-12-15', '2026-12-10', true],
    ['expired, notified on the expiry day', '2026-12-15', '2026-12-15', true],
    ['expired, notified after expiry', '2026-12-15', '2026-12-16', false],
  ] as const)('%s', (_case, expiresOn, notifiedOn, visible) => {
    expect(isCitizenCardAlertVisible({ expiresOn, notifiedOn }, today)).toBe(visible)
  })
})
