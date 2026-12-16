/** How many days before the expiry date a card starts to count as expiring. */
export const CITIZEN_CARD_WARNING_DAYS = 14

export type CitizenCardStatus = 'VALID' | 'EXPIRING' | 'EXPIRED'

/**
 * Both dates are `YYYY-MM-DD`, so they compare as strings. The card is still
 * good on its expiry date and expired from the day after.
 */
export function citizenCardStatus(expiresOn: string, today: string): CitizenCardStatus {
  if (expiresOn < today) return 'EXPIRED'

  const lastWarningDay = new Date(`${today}T00:00:00Z`)
  lastWarningDay.setUTCDate(lastWarningDay.getUTCDate() + CITIZEN_CARD_WARNING_DAYS)

  return expiresOn <= lastWarningDay.toISOString().slice(0, 10) ? 'EXPIRING' : 'VALID'
}

/**
 * Whether the owner still has to tell the client. Notifying hides the alert,
 * but a client told before the card expired comes back once it has: that is
 * the moment to ask for the new card's data.
 */
export function isCitizenCardAlertVisible(
  card: { expiresOn: string; notifiedOn: string | null },
  today: string,
): boolean {
  const status = citizenCardStatus(card.expiresOn, today)
  if (status === 'VALID') return false
  if (card.notifiedOn === null) return true

  return status === 'EXPIRED' && card.notifiedOn <= card.expiresOn
}
