/**
 * The number printed on a Portuguese citizen card (cartão de cidadão):
 * eight digits, a check digit, two letters or digits that change with each
 * card issued, and a final check digit over all of them.
 *
 * Stored as twelve characters, upper case, with no spaces.
 */
const CITIZEN_CARD_SHAPE = /^\d{9}[A-Z0-9]{2}\d$/

export function normaliseCitizenCardNo(value: string): string {
  return value.replace(/\s/g, '').toUpperCase()
}

/** Expects a normalised value. */
export function isValidCitizenCardNo(value: string): boolean {
  if (!CITIZEN_CARD_SHAPE.test(value)) return false

  // Digits count as themselves, letters as A=10 … Z=35. From the right, every
  // second value is doubled, less 9 when the result exceeds 9. The number is
  // valid when the sum is a multiple of 10.
  const sum = [...value].reverse().reduce((total, character, index) => {
    const digit = Number.parseInt(character, 36)
    if (index % 2 === 0) return total + digit

    const doubled = digit * 2
    return total + (doubled > 9 ? doubled - 9 : doubled)
  }, 0)

  return sum % 10 === 0
}

/** The eight digits that never change, and the four characters after them. */
export function splitCitizenCardNo(value: string): { number: string; control: string } {
  return { number: value.slice(0, 8), control: value.slice(8) }
}

/** `000000000ZZ4` as the card prints it: `00000000 0 ZZ4`. */
export function formatCitizenCardNo(value: string): string {
  return `${value.slice(0, 8)} ${value.slice(8, 9)} ${value.slice(9)}`
}
