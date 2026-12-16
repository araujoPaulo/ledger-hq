import type { BadgeTone } from '../ui'

/** Shared by the client's details and the home page's alerts. A valid card has no badge. */
export const CITIZEN_CARD_TONE: Record<'EXPIRING' | 'EXPIRED', BadgeTone> = {
  EXPIRING: 'warning',
  EXPIRED: 'danger',
}
