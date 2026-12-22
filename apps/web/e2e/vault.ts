import { expect, type Page } from '@playwright/test'

/**
 * Opens the vault from a page showing its gate: sets it up the first time, unlocks it after that. All specs share one
 * install, so which of them sets it up depends on the order they run in.
 *
 * Reached through the app's own links, never `page.goto`: a full navigation would drop the unlocked key, which lives
 * only in memory.
 */
export async function openVault(page: Page, masterPassword: string) {
  const setUp = page.getByRole('link', { name: /configurar agora/i })
  const unlock = page.getByRole('button', { name: /desbloquear/i })
  await expect(setUp.or(unlock)).toBeVisible()

  if (await unlock.isVisible()) {
    await page.getByLabel(/palavra-passe mestra/i).fill(masterPassword)
    await unlock.click()
    await expect(unlock).toBeHidden()
    return
  }

  // Setup re-enters the master password by design, then returns to the page it was opened from.
  await setUp.click()
  await page.getByLabel(/confirma a tua palavra-passe/i).fill(masterPassword)
  await page.getByRole('button', { name: /continuar/i }).click()
  // The recovery code, one cell per five-character group.
  const recoveryCode = page.getByRole('list', { name: /código de recuperação/i })
  await expect(recoveryCode).toBeVisible()
  await expect(recoveryCode.getByRole('listitem')).toHaveCount(6)
  await page.getByLabel(/anotei o código/i).check()
  await page.getByRole('button', { name: /continuar/i }).click()
}
