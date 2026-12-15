import { expect, test } from '@playwright/test'

test('the application shell still renders with the network down', async ({ page, context }) => {
  await page.goto('/')
  // Let the service worker install and precache the shell.
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, {
    timeout: 20_000,
  })

  await context.setOffline(true)
  await page.reload()

  await expect(page.getByText(/ledger hq/i)).toBeVisible()
  await expect(page.getByRole('status')).toContainText(/sem ligação ao servidor/i)

  await context.setOffline(false)
})

test('a page first opened after the network drops still shows its cached data', async ({ page, context }) => {
  const MASTER_PASSWORD = 'a sufficiently long master password'
  const CLIENT = 'Padaria Sem Rede, Lda.'

  await page.goto('/')
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, {
    timeout: 20_000,
  })

  // Same bootstrap-or-sign-in block as the other specs: bootstrap succeeds
  // only once per install, so the confirm field is absent on a reused DB.
  await page.getByLabel(/email/i).fill('paulo@example.com')
  await page.getByLabel(/^palavra-passe mestra$/i).fill(MASTER_PASSWORD)
  const confirmPasswordField = page.getByLabel(/confirma/i)
  if (await confirmPasswordField.isVisible().catch(() => false)) {
    await confirmPasswordField.fill(MASTER_PASSWORD)
  }
  await page.getByRole('button', { name: /criar|entrar/i }).click()
  const clientsLink = page.getByRole('navigation').getByRole('link', { name: /clientes/i })
  await expect(clientsLink).toBeVisible()

  await clientsLink.click()
  await page.getByRole('link', { name: /^criar$/i }).first().click()
  await page.getByLabel(/tipo/i).selectOption('COMPANY')
  await page.getByLabel(/^nome$/i).fill(CLIENT)
  await page.getByLabel(/^nif$/i).fill('503504564')
  await page.getByRole('button', { name: /^criar$/i }).click()
  await expect(page.getByText(CLIENT).first()).toBeVisible()

  // Open the client list online, so the service worker caches its read.
  await page.goto('/clients')
  await expect(page.getByText(CLIENT).first()).toBeVisible()

  // A fresh load of another page: the in-memory query cache no longer holds
  // the list, only the service worker does. Then the network drops while
  // the app is open — the browser fires `offline` — and the list is opened
  // by client-side navigation. Reloading after going offline (the test
  // above) does not cover this: no `offline` event fires on a fresh load.
  await page.goto('/')
  await expect(clientsLink).toBeVisible()
  await context.setOffline(true)
  await clientsLink.click()

  await expect(page.getByText(CLIENT).first()).toBeVisible()
  await expect(page.getByRole('status')).toContainText(/sem ligação ao servidor/i)

  await context.setOffline(false)
})

test('a write made offline fails visibly and is not sent when the network returns', async ({ page, context }) => {
  const MASTER_PASSWORD = 'a sufficiently long master password'
  const CLIENT = 'Escrita Offline, Lda.'

  await page.goto('/')
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, {
    timeout: 20_000,
  })
  await page.getByLabel(/email/i).fill('paulo@example.com')
  await page.getByLabel(/^palavra-passe mestra$/i).fill(MASTER_PASSWORD)
  const confirmPasswordField = page.getByLabel(/confirma/i)
  if (await confirmPasswordField.isVisible().catch(() => false)) {
    await confirmPasswordField.fill(MASTER_PASSWORD)
  }
  await page.getByRole('button', { name: /criar|entrar/i }).click()
  const clientsLink = page.getByRole('navigation').getByRole('link', { name: /clientes/i })
  await expect(clientsLink).toBeVisible()

  await clientsLink.click()
  await page.getByRole('link', { name: /^criar$/i }).first().click()
  await page.getByLabel(/tipo/i).selectOption('COMPANY')
  await page.getByLabel(/^nome$/i).fill(CLIENT)
  await page.getByLabel(/^nif$/i).fill('502011378')

  // The browser fires `offline` with the form open; the write is attempted
  // at once and fails where the user can see it.
  await context.setOffline(true)
  await page.getByRole('button', { name: /^criar$/i }).click()
  await expect(page.getByRole('alert')).toContainText(/sem ligação ao servidor/i)

  // Back online, nothing is replayed behind the user's back.
  await context.setOffline(false)
  await page.waitForTimeout(2_000)
  await page.goto('/clients')
  await expect(page.getByRole('navigation').getByRole('link', { name: /clientes/i })).toBeVisible()
  await expect(page.getByText(CLIENT)).toHaveCount(0)
})
