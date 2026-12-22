import { Buffer } from 'node:buffer'
import { expect, test, type Page } from '@playwright/test'
import ExcelJS from 'exceljs'
import { openVault } from './vault'

const MASTER_PASSWORD = 'a sufficiently long master password'

/** Signs in, or sets up the account when this spec is the first to reach the install. */
async function signIn(page: Page) {
  await page.goto('/')
  await page.getByLabel(/email/i).fill('paulo@example.com')
  await page.getByLabel(/^palavra-passe mestra$/i).fill(MASTER_PASSWORD)
  const confirmPasswordField = page.getByLabel(/confirma/i)
  if (await confirmPasswordField.isVisible().catch(() => false)) {
    await confirmPasswordField.fill(MASTER_PASSWORD)
  }
  await page.getByRole('button', { name: /criar|entrar/i }).click()
  await expect(page.getByRole('navigation').getByRole('link', { name: /clientes/i })).toBeVisible()
}

/** Records every breach of the production content policy, which `vite preview` serves. */
async function watchPolicy(page: Page) {
  const violations: { blocked: string; source: string }[] = []
  await page.exposeFunction('reportViolation', (blocked: string, source: string) => violations.push({ blocked, source }))
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      const { reportViolation } = window as unknown as { reportViolation: (b: string, s: string) => void }
      reportViolation(event.blockedURI, event.sourceFile)
    })
  })
  return violations
}

/** The downloaded template with `rows` typed into its data sheet, matched by header. */
async function fill(templatePath: string, sheetName: string, rows: Record<string, string>[]) {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.readFile(templatePath)
  const sheet = workbook.getWorksheet(sheetName)!
  const columns = new Map<string, number>()
  sheet.getRow(1).eachCell((cell, column) => columns.set(String(cell.value).replace(' *', ''), column))
  rows.forEach((row, index) => {
    for (const [header, value] of Object.entries(row)) sheet.getCell(index + 2, columns.get(header)!).value = value
  })
  return {
    name: 'preenchido.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from(await workbook.xlsx.writeBuffer()),
  }
}

test('imports clients from the downloaded template', async ({ page }) => {
  const violations = await watchPolicy(page)
  await signIn(page)

  await page.getByRole('navigation').getByRole('link', { name: /clientes/i }).click()
  await page.getByRole('link', { name: /^importar$/i }).click()
  const downloading = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Descarregar modelo' }).click()
  const download = await downloading
  expect(download.suggestedFilename()).toBe('modelo-clientes.xlsx')

  const individual = { Tipo: 'Pessoa singular', Contabilidade: 'Não organizada' }
  const file = await fill(await download.path(), 'Clientes', [
    {
      Tipo: 'Empresa',
      Nome: 'Importada Um, Lda.',
      NIF: '510123457',
      Contabilidade: 'Organizada',
      'Forma jurídica': 'Sociedade por quotas',
      'Atividade aberta': 'Sim',
      'Regime de IVA': 'Trimestral',
      'Imposto sobre o rendimento': 'IRC',
      'Tem empregados': 'Não',
      'Faz retenções na fonte': 'Sim',
      'IVA de caixa': 'Não',
      Início: '01/03/2020',
    },
    { ...individual, Nome: 'Importada Dois', NIF: '256781230' },
    { ...individual, Nome: 'Importada Errada', NIF: '123456780' },
  ])

  await page.getByLabel('Escolher ficheiro').setInputFiles(file)
  await expect(page.getByRole('heading', { name: 'preenchido.xlsx: 2 prontas, 1 com erros' })).toBeVisible()
  await expect(page.getByText('NIF: valor inválido')).toBeVisible()
  await page.getByRole('button', { name: 'Importar 2 clientes' }).click()
  await expect(page.getByRole('group', { name: '2 clientes criados · 1 linha com erros' })).toBeFocused()
  const refused = page.getByRole('listitem').filter({ hasText: 'Importada Errada' })
  await expect(refused.getByText('NIF: valor inválido')).toBeVisible()

  await page.getByRole('navigation').getByRole('link', { name: /clientes/i }).click()
  await expect(page.getByRole('link', { name: 'Importada Dois' })).toBeVisible()
  await page.getByRole('link', { name: 'Importada Um, Lda.' }).click()
  await expect(page.getByRole('heading', { name: 'Importada Um, Lda.' })).toBeVisible()
  await expect(page.getByText('Trimestral')).toBeVisible()

  // The same file again creates nothing.
  await page.getByRole('navigation').getByRole('link', { name: /clientes/i }).click()
  await page.getByRole('link', { name: /^importar$/i }).click()
  await page.getByLabel('Escolher ficheiro').setInputFiles(file)
  await expect(page.getByRole('heading', { name: 'preenchido.xlsx: 0 prontas, 3 com erros' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Importar 0 clientes' })).toBeDisabled()

  // zod probes once for `Function` support, catching the refusal. Anything else, including an eval
  // from another script such as the ExcelJS chunk, is a breach.
  const zodProbe = ({ blocked, source }: (typeof violations)[number]) =>
    blocked === 'eval' && /\/assets\/index-[^/]+\.js$/.test(source)
  expect(violations.filter((violation) => !zodProbe(violation))).toEqual([])
  expect(violations.filter(zodProbe).length).toBeLessThanOrEqual(1)
})

test('imports credentials without sending them in plain text', async ({ page }) => {
  const password = 'senha-e2e-única'
  const requests: { url: string; body: string }[] = []
  page.on('request', (request) => requests.push({ url: request.url(), body: request.postData() ?? '' }))
  await signIn(page)

  await page.getByRole('navigation').getByRole('link', { name: /clientes/i }).click()
  await page.getByRole('link', { name: /^criar$/i }).first().click()
  await page.getByLabel(/tipo/i).selectOption('INDIVIDUAL')
  await page.getByLabel(/^nome$/i).fill('Cliente Com Credencial')
  await page.getByLabel(/^nif$/i).fill('267812345')
  await page.getByRole('button', { name: /^criar$/i }).click()
  await expect(page.getByRole('heading', { name: 'Cliente Com Credencial' })).toBeVisible()

  await page.getByRole('navigation').getByRole('link', { name: /cofre/i }).click()
  await page.getByRole('button', { name: /nova plataforma/i }).click()
  const platformDialog = page.getByRole('dialog', { name: /nova plataforma/i })
  await platformDialog.getByLabel(/^nome$/i).fill('Plataforma Importada')
  await platformDialog.getByRole('button', { name: /^criar$/i }).click()
  await expect(platformDialog).toBeHidden()

  await page.getByRole('link', { name: /^importar$/i }).click()
  await openVault(page, MASTER_PASSWORD)
  const downloading = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Descarregar modelo' }).click()
  const download = await downloading
  expect(download.suggestedFilename()).toBe('modelo-credenciais.xlsx')
  const file = await fill(await download.path(), 'Credenciais', [
    { 'NIF do cliente': '267812345', Plataforma: 'Plataforma Importada', Senha: password },
  ])

  await page.getByLabel('Escolher ficheiro').setInputFiles(file)
  await expect(page.getByRole('heading', { name: 'preenchido.xlsx: 1 pronta, 0 com erros' })).toBeVisible()
  await page.getByRole('button', { name: 'Importar 1 credencial' }).click()
  await expect(page.getByRole('group', { name: /^1 credencial criada/ })).toBeFocused()
  await expect(page.getByText(/apaga-o e apaga também todas as cópias/)).toBeVisible()

  await page.getByRole('navigation').getByRole('link', { name: /clientes/i }).click()
  await page.getByRole('link', { name: 'Cliente Com Credencial' }).click()
  await page.getByRole('tab', { name: /credenciais/i }).click()
  await page.getByRole('button', { name: /^ver$/i }).click()
  // A stored password is only ever shown masked, so it is read back through the copy button.
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.getByRole('button', { name: /^copiar$/i }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(password)

  // The credential did go out, as ciphertext.
  const created = requests.filter(({ url, body }) => url.endsWith('/api/v1/credentials') && body !== '')
  expect(created.map(({ body }) => Object.keys(JSON.parse(body) as object).sort())).toEqual([
    ['ciphertext', 'clientId', 'iv', 'label', 'platformId'],
  ])
  for (const { url, body } of requests) {
    expect(decodeURIComponent(url)).not.toContain(password)
    expect(body).not.toContain(password)
  }
})

test('brings the result into view on a phone, below a long list of errors', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const nav = (name: RegExp) => page.getByRole('navigation').getByRole('link', { name })
  /** Fills in the page's own template and imports it; the import button is below the list of rows with errors. */
  async function importRows(sheetName: string, rows: Record<string, string>[], button: string) {
    const downloading = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Descarregar modelo' }).click()
    await page.getByLabel('Escolher ficheiro').setInputFiles(await fill(await (await downloading).path(), sheetName, rows))
    await page.getByRole('button', { name: button }).click()
  }
  await signIn(page)

  await nav(/clientes/i).click()
  await page.getByRole('link', { name: /^importar$/i }).click()
  const individual = { Tipo: 'Pessoa singular', Contabilidade: 'Não organizada' }
  await importRows(
    'Clientes',
    [
      { ...individual, Nome: 'Importada No Telemóvel', NIF: '298765438' },
      ...Array.from({ length: 25 }, (_, index) => ({ ...individual, Nome: `Errada ${index}`, NIF: '123456780' })),
    ],
    'Importar 1 cliente',
  )
  const clientsSummary = '1 cliente criado · 25 linhas com erros'
  await expect(page.getByRole('group', { name: clientsSummary })).toBeFocused()
  await expect(page.getByText(clientsSummary)).toBeInViewport({ ratio: 1 })

  await nav(/cofre/i).click()
  await page.getByRole('button', { name: /nova plataforma/i }).click()
  const platformDialog = page.getByRole('dialog', { name: /nova plataforma/i })
  await platformDialog.getByLabel(/^nome$/i).fill('Plataforma No Telemóvel')
  await platformDialog.getByRole('button', { name: /^criar$/i }).click()
  await expect(platformDialog).toBeHidden()
  await page.getByRole('link', { name: /^importar$/i }).click()
  await openVault(page, MASTER_PASSWORD)
  const credential = { Plataforma: 'Plataforma No Telemóvel', Senha: 'senha-inventada' }
  await importRows(
    'Credenciais',
    [
      { ...credential, 'NIF do cliente': '298765438' },
      ...Array.from({ length: 25 }, () => ({ ...credential, 'NIF do cliente': '123456780' })),
    ],
    'Importar 1 credencial',
  )
  await expect(page.getByRole('group', { name: /^1 credencial criada · 25 linhas com erros/ })).toBeFocused()
  await expect(page.getByText(/apaga-o e apaga também todas as cópias/)).toBeInViewport({ ratio: 1 })
  await expect(page.getByText('1 credencial criada · 25 linhas com erros')).toBeInViewport({ ratio: 1 })
})
