import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from '@tanstack/react-router'
import ExcelJS from 'exceljs'
import { I18nextProvider } from 'react-i18next'
import i18next from 'i18next'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decryptCredentialItem, fromBase64, toBase64, utf8 } from '@ledger-hq/crypto'
import { initI18n } from '../i18n'
import type { CredentialResponse, PlatformResponse } from './api'
import { buildCredentialTemplate } from './credentialImport'
import { CredentialImportPage } from './CredentialImportPage'
import { listCachedCredentials } from './vault-db'
import { INACTIVITY_LOCK_MS, getVaultState, lockVault, unlockVault } from './vault-session'

await initI18n()
await i18next.changeLanguage('pt-PT')

type Row = Record<string, string | number>

const PASSWORD = 'senha-inventada-única'
const TOTP_SECRET = 'KRSXG5CTMVRXEZLU'
const PORTAL: PlatformResponse = { id: 'p1', name: 'Portal Inventado', url: null, authKind: 'PASSWORD' }
const CLIENTS = [
  { id: 'ana', taxId: '256781230', archivedAt: null },
  { id: 'rui', taxId: '501442600', archivedAt: null },
  { id: 'eva', taxId: '507555589', archivedAt: null },
]
const ana: Row = { 'NIF do cliente': '256781230', Plataforma: PORTAL.name, Senha: PASSWORD }
const rui: Row = { ...ana, 'NIF do cliente': '501442600' }
const eva: Row = { ...ana, 'NIF do cliente': '507555589' }
const unknown: Row = { ...ana, 'NIF do cliente': '123456789' }

// The API as the page sees it: only `fetch` is replaced, so every request is the one a browser would send.
let platforms: PlatformResponse[]
let saved: CredentialResponse[]
/** Answers a POST /credentials; by default it is saved. */
let answerPost: (save: () => Response) => Response | Promise<Response>
let failing: Set<string>
const fetchMock = vi.fn(async (url: string, init?: RequestInit): Promise<Response> => {
  const path = url.replace('/api/v1', '').replace(/\?.*/, '')
  if (failing.has(path)) return Response.json({ error: { code: 'common.unexpected', params: {} } }, { status: 500 })
  if (path === '/credentials' && init?.method === 'POST') {
    const body = JSON.parse(String(init.body)) as Omit<CredentialResponse, 'id' | 'updatedAt'>
    return answerPost(() => {
      const credential = { ...body, id: crypto.randomUUID(), updatedAt: '2026-01-01T00:00:00.000Z' }
      saved.push(credential)
      return Response.json(credential, { status: 201 })
    })
  }
  const answers: Record<string, unknown> = {
    '/auth/session': { id: 'u1', email: 'paulo@example.com', locale: 'pt-PT' },
    '/auth/vault-envelope': { protectedVaultKey: 'key', setUpAt: '2026-01-01T00:00:00.000Z' },
    '/auth/kdf': { kdfSalt: 'salt' },
    '/clients': CLIENTS,
    '/platforms': platforms,
    '/vault/sync': saved,
  }
  if (!(path in answers)) throw new Error(`unexpected request: ${path}`)
  return Response.json(answers[path])
})
const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')

/** The downloadable template filled in with `rows`, keyed by header. */
async function fileOf(rows: Row[]): Promise<File> {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(await (await buildCredentialTemplate([PORTAL])).arrayBuffer())
  const sheet = workbook.getWorksheet('Credenciais')!
  const columns = new Map<string, number>()
  sheet.getRow(1).eachCell((cell, column) => columns.set(String(cell.value).replace(' *', ''), column))
  rows.forEach((row, index) => {
    for (const [header, value] of Object.entries(row)) sheet.getCell(index + 2, columns.get(header)!).value = value
  })
  return new File([await workbook.xlsx.writeBuffer()], 'credenciais.xlsx')
}

function renderPage(retry: number | false = false) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry, retryDelay: 1, networkMode: 'offlineFirst' } },
  })
  const router = createRouter({
    routeTree: createRootRoute({ component: CredentialImportPage }),
    history: createMemoryHistory(),
  })
  render(
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18next}>
        <RouterProvider router={router} />
      </I18nextProvider>
    </QueryClientProvider>,
  )
  return queryClient
}

const previewHeading = () => screen.queryByRole('heading', { name: /^credenciais\.xlsx:/ })
const lockedHeading = () => screen.findByRole('heading', { name: 'O cofre está bloqueado' })
const importButton = () => screen.getByRole('button', { name: /^importar \d+ credencia(l|is)$/i })
const items = () => screen.getAllByRole('listitem').map((item) => item.textContent)

/** Chooses a file and waits for its preview. */
async function preview(rows: Row[]) {
  await userEvent.upload(await screen.findByLabelText('Escolher ficheiro'), await fileOf(rows))
  await waitFor(() => expect(previewHeading()).toBeInTheDocument())
}

let vaultKey: CryptoKey

beforeEach(async () => {
  platforms = [PORTAL]
  saved = []
  answerPost = (save) => save()
  failing = new Set()
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
  // The router scrolls to the top; jsdom has no scrolling.
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  Element.prototype.scrollIntoView = vi.fn()
  vaultKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  unlockVault(vaultKey)
})
afterEach(() => {
  // The page is still mounted here, and re-renders when the vault locks.
  act(() => lockVault())
  onlineManager.setOnline(true)
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('CredentialImportPage', () => {
  it('asks to unlock the vault first', async () => {
    lockVault()
    renderPage()

    expect(await lockedHeading()).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Descarregar modelo' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Escolher ficheiro')).not.toBeInTheDocument()

    act(() => unlockVault(vaultKey))
    expect(await screen.findByRole('button', { name: 'Descarregar modelo' })).toBeEnabled()
  })

  it('asks to create a platform, and offers no template, when there are none', async () => {
    platforms = []
    renderPage()

    expect(await screen.findByText('Ainda não há plataformas')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Ir para as plataformas' })).toHaveAttribute('href', '/vault/platforms')
    expect(screen.queryByRole('button', { name: 'Descarregar modelo' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Escolher ficheiro')).not.toBeInTheDocument()
  })

  it('shows an error when the platforms cannot be fetched', async () => {
    failing.add('/platforms')
    renderPage()

    expect(await screen.findByRole('alert')).toHaveTextContent('Ocorreu um erro inesperado')
    expect(screen.queryByLabelText('Escolher ficheiro')).not.toBeInTheDocument()
  })

  it('shows an error, not an endless skeleton, when the platforms cannot be fetched offline', async () => {
    failing.add('/platforms')
    onlineManager.setOnline(false)
    // With a retry, as in the app: offline, it waits for the connection.
    renderPage(1)

    expect(await screen.findByRole('alert')).toHaveTextContent('Ocorreu um erro inesperado')
  })

  it('keeps the preview when a later refresh of the platforms fails', async () => {
    const queryClient = renderPage()
    await preview([ana])

    failing.add('/platforms')
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['platforms'] })
      // The page hears about it one timer later.
      await new Promise((resolve) => setTimeout(resolve))
    })

    expect(queryClient.getQueryState(['platforms'])?.status).toBe('error')
    expect(previewHeading()).toBeInTheDocument()
  })

  it('never shows a password or TOTP secret in the preview or the result', async () => {
    answerPost = (save) =>
      posts().length === 1
        ? save()
        : Response.json({ error: { code: 'common.validation_failed', params: { issues: [] } } }, { status: 422 })
    const secrets = { 'Segredo TOTP': TOTP_SECRET }
    renderPage()
    await preview([
      { ...ana, ...secrets },
      { ...rui, ...secrets },
      { ...unknown, ...secrets },
      { ...eva, ...secrets, Senha: 1234567, Utilizador: 507555589 },
    ])

    const shown = () => document.documentElement.outerHTML
    expect(items()[0]).toMatch(/Linha 4.*123456789 · Portal Inventado.*NIF do cliente: cliente não encontrado/)
    expect(items()[1]).toMatch(/Linha 5.*507555589.*Senha: estava guardado como número.*confirma o valor todo.*Utilizador: estava guardado/)
    // Rows are counted, not cells.
    expect(screen.getByText(/^1 linha tem valores guardados como número.*Confirma cada valor por inteiro/)).toBeInTheDocument()
    for (const secret of [PASSWORD, TOTP_SECRET, '1234567,', '>1234567<']) expect(shown()).not.toContain(secret)

    await userEvent.click(importButton())

    expect(await screen.findByText('1 credencial criada · 2 linhas recusadas · 1 linha com erros')).toBeInTheDocument()
    for (const secret of [PASSWORD, TOTP_SECRET]) expect(shown()).not.toContain(secret)
  })

  it('sends neither in any request, and each ciphertext decrypts to its item', async () => {
    const logged = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {}),
    )
    const queryClient = renderPage()

    /** Everywhere a secret could have been left, as text. */
    async function traces() {
      return {
        requests: fetchMock.mock.calls
          .map(([url, init]) => `${url} ${JSON.stringify([...new Headers(init?.headers)])} ${String(init?.body)}`)
          .join('\n'),
        console: logged.flatMap((spy) => spy.mock.calls.flat().map((part) => `${String(part)}${JSON.stringify(part)}`)).join('\n'),
        localStorage: JSON.stringify({ ...localStorage }),
        sessionStorage: JSON.stringify({ ...sessionStorage }),
        indexedDB: await indexedDbContents(),
        queries: JSON.stringify(queryClient.getQueryCache().getAll().map(({ queryKey, state }) => [queryKey, state])),
        mutations: JSON.stringify(queryClient.getMutationCache().getAll().map(({ state }) => state)),
      }
    }
    async function expectNoSecret() {
      for (const [place, content] of Object.entries(await traces())) {
        for (const secret of [PASSWORD, TOTP_SECRET]) {
          for (const form of [secret, encodeURIComponent(secret), toBase64(utf8(secret))]) {
            expect(content, place).not.toContain(form)
          }
        }
      }
    }

    await preview([{ ...ana, 'Segredo TOTP': TOTP_SECRET, Utilizador: 'ana' }, { ...rui, Etiqueta: 'Gerência' }])
    await expectNoSecret()
    await userEvent.click(importButton())
    await screen.findByText('2 credenciais criadas')
    // The offline copy is written after the result shows.
    await waitFor(async () => expect(await listCachedCredentials('rui')).toHaveLength(1))
    await expectNoSecret()

    // The places searched do hold what they should, so an empty search means something.
    const found = await traces()
    const bodies = posts().map(([, init]) => JSON.parse(String(init!.body)) as CredentialResponse)
    expect(bodies).toHaveLength(2)
    for (const { ciphertext } of bodies) {
      expect(found.requests).toContain(ciphertext)
      expect(found.indexedDB).toContain(ciphertext)
    }
    expect(found.queries).toContain(PORTAL.name)

    const decrypted = bodies.map(({ ciphertext, iv }) =>
      decryptCredentialItem(vaultKey, fromBase64(ciphertext), fromBase64(iv)),
    )
    expect(await Promise.all(decrypted)).toEqual([
      { password: PASSWORD, totpSecret: TOTP_SECRET, username: 'ana' },
      { password: PASSWORD },
    ])
    expect(bodies.map(({ clientId, platformId, label }) => [clientId, platformId, label])).toEqual([
      ['ana', 'p1', 'Portal Inventado'],
      ['rui', 'p1', 'Gerência'],
    ])
  })

  it('stops when the vault locks midway: earlier rows created, the rest not imported, results still visible', async () => {
    let finishSecond!: () => void
    answerPost = (save) =>
      posts().length === 1 ? save() : new Promise((resolve) => (finishSecond = () => resolve(save())))
    renderPage()
    await preview([ana, rui, eva])
    await userEvent.click(importButton())
    await waitFor(() => expect(posts()).toHaveLength(2))

    act(() => lockVault())
    await act(async () => finishSecond())

    expect(await screen.findByText('2 credenciais criadas · 1 linha não importada')).toBeInTheDocument()
    expect(items()[0]).toMatch(/Linha 4.*507555589.*Não importada/)
    expect(posts()).toHaveLength(2)
    expect(await lockedHeading()).toBeInTheDocument()
    expect(screen.getByRole('group', { name: /^2 credenciais criadas .*apaga-o e apaga também/ })).toHaveFocus()

    // Unlocking again neither resumes the import nor hides its result.
    act(() => unlockVault(vaultKey))
    expect(await screen.findByLabelText('Escolher ficheiro')).toBeEnabled()
    expect(screen.getByText('2 credenciais criadas · 1 linha não importada')).toBeInTheDocument()
    expect(previewHeading()).not.toBeInTheDocument()
    expect(posts()).toHaveLength(2)
  })

  it('leaves the user typing the master password when the result arrives after the vault locked', async () => {
    let finish!: () => void
    answerPost = (save) => new Promise((resolve) => (finish = () => resolve(save())))
    renderPage()
    await preview([ana, rui])
    await userEvent.click(importButton())
    await waitFor(() => expect(posts()).toHaveLength(1))

    act(() => lockVault())
    await lockedHeading()
    const field = screen.getByLabelText('Palavra-passe mestra')
    await userEvent.click(field)
    await userEvent.keyboard('inventada')
    await act(async () => finish())
    expect(await screen.findByText('1 credencial criada · 1 linha não importada')).toBeInTheDocument()

    await userEvent.keyboard('/resto')
    expect(field).toHaveFocus()
    expect(field).toHaveValue('inventada/resto')
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled()
  })

  it('drops the preview when the vault locks before the import', async () => {
    renderPage()
    await preview([ana])

    act(() => lockVault())
    expect(await lockedHeading()).toBeInTheDocument()
    expect(previewHeading()).not.toBeInTheDocument()

    act(() => unlockVault(vaultKey))
    expect(await screen.findByLabelText('Escolher ficheiro')).toBeEnabled()
    expect(previewHeading()).not.toBeInTheDocument()
    expect(posts()).toHaveLength(0)
  })

  it('does not lock itself during an import longer than INACTIVITY_LOCK_MS', async () => {
    // Reading the file and encrypting need time to pass by itself as well.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    act(() => unlockVault(vaultKey))
    const finish: (() => void)[] = []
    answerPost = (save) => new Promise((resolve) => finish.push(() => resolve(save())))
    renderPage()
    await preview([ana, rui, eva])
    await userEvent.click(importButton())

    // Three rows of 0.6 of the limit each: only activity between rows keeps the vault open.
    for (let row = 0; row < 3; row++) {
      await waitFor(() => expect(finish).toHaveLength(row + 1))
      await act(() => vi.advanceTimersByTimeAsync(INACTIVITY_LOCK_MS * 0.6))
      expect(getVaultState().status).toBe('unlocked')
      await act(async () => finish[row]!())
    }
    expect(await screen.findByText('3 credenciais criadas')).toBeInTheDocument()

    // Once it ends, the vault locks as usual.
    await act(() => vi.advanceTimersByTimeAsync(INACTIVITY_LOCK_MS))
    expect(getVaultState().status).toBe('locked')
  })

  it('tells the user to delete the file afterwards, and refreshes the offline vault', async () => {
    const queryClient = renderPage()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    await preview([{ ...ana, Etiqueta: 'Offline' }])
    const notice = () => screen.queryByText(/apaga-o e apaga também todas as cópias/)
    expect(notice()).not.toBeInTheDocument()

    await userEvent.click(importButton())

    const result = await screen.findByRole('group', { name: /^1 credencial criada .*apaga-o e apaga também/ })
    expect(result).toHaveFocus()
    expect(result).toContainElement(notice())
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['credentials'] })
    await waitFor(async () =>
      expect(await listCachedCredentials('ana')).toContainEqual(expect.objectContaining({ label: 'Offline' })),
    )
  })

  it('keeps the result, and still asks to delete the file, when nothing was created and the refresh fails', async () => {
    answerPost = () => {
      failing.add('/platforms').add('/vault/sync')
      return Response.json(
        { error: { code: 'credentials.label_taken', params: { label: 'Portal Inventado' } } },
        { status: 409 },
      )
    }
    renderPage()
    await preview([ana])
    fetchMock.mockClear()
    await userEvent.click(importButton())

    expect(await screen.findByText('0 credenciais criadas · 1 linha recusada')).toBeInTheDocument()
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/v1/platforms', expect.anything()))
    expect(screen.getByText('0 credenciais criadas · 1 linha recusada')).toBeInTheDocument()
    expect(screen.getByText(/apaga-o e apaga também todas as cópias/)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('downloads the template with the platforms to choose from', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const create = vi.fn((_: Blob) => 'blob:template')
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() }))
    renderPage()
    await userEvent.click(await screen.findByRole('button', { name: 'Descarregar modelo' }))

    await waitFor(() => expect(click).toHaveBeenCalled())
    expect((click.mock.instances[0] as unknown as HTMLAnchorElement).download).toBe('modelo-credenciais.xlsx')
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(await create.mock.calls[0]![0].arrayBuffer())
    expect(workbook.getWorksheet('Listas')!.getSheetValues().flat()).toContain(PORTAL.name)
  })
})

/** Every record of every IndexedDB database, as text. */
async function indexedDbContents(): Promise<string> {
  const settled = <T,>(request: IDBRequest<T>) =>
    new Promise<T>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  const contents: unknown[] = []
  for (const { name } of await indexedDB.databases()) {
    const db = await settled(indexedDB.open(name!))
    for (const store of db.objectStoreNames) {
      contents.push(await settled(db.transaction(store).objectStore(store).getAll()))
    }
    db.close()
  }
  return JSON.stringify(contents)
}
