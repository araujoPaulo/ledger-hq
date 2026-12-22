import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Outlet, RouterProvider, createBrowserHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router'
import ExcelJS from 'exceljs'
import { I18nextProvider } from 'react-i18next'
import i18next from 'i18next'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../i18n'
import { ApiError } from '../api/client'
import { buildClientTemplate } from './clientImport'

const listClients = vi.hoisted(() => vi.fn())
const importClient = vi.hoisted(() => vi.fn())
vi.mock('./api', () => ({ listClients, importClient }))

const { ClientImportPage } = await import('./ClientImportPage')

await initI18n()
await i18next.changeLanguage('pt-PT')

type Row = Record<string, string>

const ana: Row = { Tipo: 'Pessoa singular', Nome: 'Ana Inventada', NIF: '256781230', Contabilidade: 'Não organizada' }
const rui: Row = { ...ana, Nome: 'Rui Inventado', NIF: '501442600' }
const eva: Row = { ...ana, Nome: 'Eva Inventada', NIF: '507555589' }
const bad: Row = { ...ana, Nome: 'Zé Errado', NIF: '123456780' }
const profile: Row = {
  'Atividade aberta': 'Sim',
  'Regime de IVA': 'Isento',
  'Imposto sobre o rendimento': 'IRS categoria B',
  'Tem empregados': 'Não',
  'Faz retenções na fonte': 'Não',
  'IVA de caixa': 'Não',
  Início: '01/01/2020',
}

/** The downloadable template filled in with `rows`, keyed by header. */
async function fileOf(rows: Row[], extraHeader?: string): Promise<File> {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(await (await buildClientTemplate()).arrayBuffer())
  const sheet = workbook.getWorksheet('Clientes')!
  const columns = new Map<string, number>()
  sheet.getRow(1).eachCell((cell, column) => columns.set(String(cell.value).replace(' *', ''), column))
  if (extraHeader) sheet.getCell(1, columns.size + 1).value = extraHeader
  rows.forEach((row, index) => {
    for (const [header, value] of Object.entries(row)) sheet.getCell(index + 2, columns.get(header)!).value = value
  })
  return new File([await workbook.xlsx.writeBuffer()], 'clientes.xlsx')
}

let history: ReturnType<typeof createBrowserHistory>

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const rootRoute = createRootRoute({ component: Outlet })
  const route = (path: string, component: () => React.ReactNode) =>
    createRoute({ getParentRoute: () => rootRoute, path, component })
  window.history.replaceState(null, '', '/clients/import')
  // The browser history, as in the app: the memory one does not handle `beforeunload`.
  history = createBrowserHistory()
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      route('/clients/import', ClientImportPage),
      route('/clients', () => <p>the list</p>),
    ]),
    history,
  })
  render(
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18next}>
        <RouterProvider router={router} />
      </I18nextProvider>
    </QueryClientProvider>,
  )
  return { queryClient, router }
}

const fileInput = () => screen.findByLabelText('Escolher ficheiro')
const importButton = () => screen.getByRole('button', { name: /^importar \d+ clientes?$/i })

async function choose(file: File) {
  await userEvent.upload(await fileInput(), file)
}

/** Chooses a file and waits for its preview. */
async function preview(rows: Row[], extraHeader?: string) {
  await choose(await fileOf(rows, extraHeader))
  await screen.findByRole('heading', { level: 2, name: /^clientes\.xlsx:/ })
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => (resolve = done))
  return { promise, resolve }
}

/** What the live regions hold, which is what a screen reader announces. */
const announcements = () => screen.getAllByRole('status').map((region) => region.textContent)
const items = () => screen.getAllByRole('listitem').map((item) => item.textContent)

beforeEach(() => {
  vi.resetAllMocks()
  listClients.mockResolvedValue([])
  importClient.mockResolvedValue({})
  // The router scrolls to the top on navigation; jsdom has no scrolling.
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => {
  history.destroy()
  vi.restoreAllMocks()
})

describe('ClientImportPage', () => {
  it('previews counts, and rows with errors first, naming row, column and reason', async () => {
    listClients.mockResolvedValue([{ taxId: '501442600' }])
    renderPage()
    await preview([ana, rui, bad])

    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('clientes.xlsx: 1 pronta, 2 com erros')
    expect(announcements()).toContain('clientes.xlsx: 1 pronta, 2 com erros')
    expect(listClients).toHaveBeenCalledWith({ includeArchived: true })
    expect(items()[0]).toMatch(/Linha 3.*Rui Inventado.*NIF: já existe um registo com este valor/)
    expect(items()[1]).toMatch(/Linha 4.*Zé Errado.*NIF: valor inválido/)
    expect(screen.queryByText('Ana Inventada')).not.toBeInTheDocument()
    expect(screen.getByText('1 linha pronta, sem avisos.')).toBeInTheDocument()
  })

  it('shows how many rows will produce past obligations, and still allows the import', async () => {
    renderPage()
    await preview([{ ...ana, ...profile }, rui])

    expect(screen.getByText(/1 linha vai gerar obrigações já passadas/)).toBeInTheDocument()
    expect(items()[0]).toMatch(/Linha 2.*Ana Inventada.*Início:/)
    expect(importButton()).toBeEnabled()
  })

  it('sends only the valid rows and shows the created and refused ones', async () => {
    importClient.mockResolvedValueOnce({}).mockRejectedValueOnce(
      new ApiError('clients.tax_id_taken', { taxId: '501442600' }, 409),
    )
    const { queryClient } = renderPage()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    await preview([ana, bad, rui])

    await userEvent.click(importButton())

    expect(
      await screen.findByRole('group', { name: '1 cliente criado · 1 linha recusada · 1 linha com erros' }),
    ).toHaveFocus()
    expect(importClient.mock.calls.map(([input]) => input.client.taxId)).toEqual(['256781230', '501442600'])
    // Not created, in file order: the row the preview refused, then the one the server refused.
    expect(items()[0]).toMatch(/Linha 3.*Zé Errado.*Com erros.*NIF: valor inválido/)
    expect(items()[1]).toMatch(/Linha 4.*Rui Inventado.*Recusada.*Já existe um cliente com o NIF 501442600\./)
    expect(items()[2]).toMatch(/Linha 2.*Ana Inventada/)
    expect(items()).toHaveLength(3)
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['clients'] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['alerts'] })
    // The result replaces the preview.
    expect(screen.queryByRole('button', { name: /^importar/i })).not.toBeInTheDocument()

    await preview([eva])
    expect(screen.queryByText(/cliente criado/)).not.toBeInTheDocument()
  })

  it('lists a row the preview refused with every issue worded as in the preview', async () => {
    const twice: Row = { ...bad, Contabilidade: '', Email: 'sem arroba' }
    renderPage()
    await preview([ana, twice])
    const reasons = () =>
      within(screen.getAllByRole('listitem')[0]!)
        .getAllByText(/: /)
        .map((line) => line.textContent)
    const inPreview = reasons()
    expect(inPreview).toEqual(['NIF: valor inválido', 'Contabilidade: obrigatório', 'Email: valor inválido'])

    await userEvent.click(importButton())

    await screen.findByText('1 cliente criado · 1 linha com erros')
    expect(reasons()).toEqual(inPreview)
  })

  it('names the columns of a row the server found invalid, and words a failure in the browser', async () => {
    importClient
      .mockRejectedValueOnce(
        new ApiError(
          'common.validation_failed',
          { issues: [{ path: 'client.taxId' }, { path: 'client.taxId' }, { path: 'fiscalProfile.startedAt' }] },
          422,
        ),
      )
      .mockRejectedValueOnce(new TypeError('not sent'))
    renderPage()
    await preview([ana, rui])

    await userEvent.click(importButton())

    expect(await screen.findByText(/2 linhas recusadas/)).toBeInTheDocument()
    expect(items()[0]).toMatch(/Há campos por corrigir\..*Colunas: NIF, Início\./)
    expect(items()[1]).toMatch(/Não foi possível criar esta linha\./)
  })

  it('disables the import when no row is valid', async () => {
    renderPage()
    await preview([bad])

    expect(importButton()).toHaveTextContent('Importar 0 clientes')
    expect(importButton()).toBeDisabled()
  })

  it('starts one import on a double click', async () => {
    const sending = deferred()
    importClient.mockReturnValue(sending.promise)
    renderPage()
    await preview([ana])

    const button = importButton()
    // Both clicks before React re-renders, so only a ref can tell them apart.
    act(() => {
      button.click()
      button.click()
    })
    expect(announcements()).toContain('A importar 1 cliente…')
    await act(async () => sending.resolve())

    expect(await screen.findByText('1 cliente criado')).toBeInTheDocument()
    expect(importClient).toHaveBeenCalledTimes(1)
  })

  it('names the problem of a refused file, and accepts another file after it', async () => {
    renderPage()
    await choose(new File(['Nome;NIF'], 'clientes.xlsx'))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Se for um Excel, abre-o no Excel, guarda-o outra vez como .xlsx e volta a escolhê-lo.',
    )

    await choose(new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'grande.xlsx'))
    expect(screen.getByRole('alert')).toHaveTextContent('O ficheiro excede o limite de 5 MiB.')

    await preview([ana])
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows an error when the existing clients cannot be fetched, and lets the file be chosen again', async () => {
    listClients.mockRejectedValueOnce(new ApiError('common.offline', {}, 0))
    renderPage()
    await choose(await fileOf([ana]))
    expect(await screen.findByRole('alert')).toHaveTextContent('Sem ligação ao servidor.')

    await preview([ana])
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows ignored columns as a notice', async () => {
    renderPage()
    await preview([ana], 'Cor favorita')

    expect(screen.getByText('Colunas ignoradas: Cor favorita.')).toBeInTheDocument()
  })

  it('shows unconfirmed and not imported rows when the connection drops', async () => {
    importClient.mockResolvedValueOnce({}).mockRejectedValueOnce(new ApiError('common.offline', {}, 0))
    renderPage()
    await preview([ana, rui, eva, bad])

    await userEvent.click(importButton())

    expect(
      await screen.findByText(
        '1 cliente criado · 1 linha com erros · 1 linha por confirmar · 1 linha não importada',
      ),
    ).toBeInTheDocument()
    const [unconfirmed, notImported, invalid] = items()
    expect(invalid).toMatch(/Linha 5.*Zé Errado.*Com erros.*NIF: valor inválido/)
    expect(unconfirmed).toMatch(/Rui Inventado.*Por confirmar.*Sem ligação ao servidor\./)
    expect(notImported).toMatch(/Eva Inventada.*Não importada/)
    expect(importClient).toHaveBeenCalledTimes(2)
  })

  it('asks for confirmation before leaving during an import, and not after it', async () => {
    const sending = deferred()
    importClient.mockReturnValue(sending.promise)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const { router } = renderPage()
    const unload = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    await preview([ana])
    expect(unload()).toBe(false)

    await userEvent.click(importButton())
    expect(unload()).toBe(true)
    await act(async () => router.history.push('/clients'))
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('the list')).not.toBeInTheDocument()

    await act(async () => sending.resolve())
    await screen.findByText('1 cliente criado')
    expect(unload()).toBe(false)
    await act(async () => router.history.push('/clients'))
    expect(await screen.findByText('the list')).toBeInTheDocument()
    expect(confirm).toHaveBeenCalledTimes(1)
  })

  it('disables downloading, choosing and importing while offline', async () => {
    renderPage()
    await preview([ana])

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    act(() => {
      window.dispatchEvent(new Event('offline'))
    })

    expect(screen.getByRole('button', { name: 'Descarregar modelo' })).toBeDisabled()
    expect(await fileInput()).toBeDisabled()
    expect(within(document.body).getByRole('button', { name: /^importar/i })).toBeDisabled()
  })
})
