// The panel's own behaviour, independent of what is being imported.
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from '@tanstack/react-router'
import i18next from 'i18next'
import { act } from 'react'
import { I18nextProvider } from 'react-i18next'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../i18n'
import type { ImportRow } from './rows'
import type { SheetSpec } from './sheet'
import type { ImportPanelProps } from './ImportPanel'

const readSheet = vi.hoisted(() => vi.fn())
const downloadBlob = vi.hoisted(() => vi.fn())
vi.mock('./sheet', () => ({ readSheet, MAX_IMPORT_BYTES: 1024, MAX_IMPORT_ROWS: 1000 }))
vi.mock('./template', () => ({ downloadBlob }))

const { ImportPanel } = await import('./ImportPanel')

await initI18n()
await i18next.changeLanguage('pt-PT')

const spec: SheetSpec<'name'> = { sheetName: 'Dados', columns: [] }
const rows: ImportRow<string>[] = [2, 3].map((rowNumber) => ({
  rowNumber,
  title: `Row ${rowNumber}`,
  input: `secret-${rowNumber}`,
  issues: [],
  warnings: [],
}))

function renderPanel(overrides: Partial<ImportPanelProps<'name', string>> = {}) {
  const props: ImportPanelProps<'name', string> = {
    spec,
    templateFilename: 'modelo.xlsx',
    buildTemplate: vi.fn(async () => new Blob()),
    parse: async () => rows,
    send: vi.fn(async () => {}),
    itemLabel: 'credentials',
    onFinished: vi.fn(),
    ...overrides,
  }
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <ImportPanel {...props} /> }),
    history: createMemoryHistory(),
  })
  const view = render(
    <I18nextProvider i18n={i18next}>
      <RouterProvider router={router} />
    </I18nextProvider>,
  )
  return { ...view, props }
}

const choose = async () =>
  userEvent.upload(await screen.findByLabelText('Escolher ficheiro'), new File(['x'], 'f.xlsx'))

beforeEach(() => {
  vi.resetAllMocks()
  readSheet.mockResolvedValue({ ok: true, rows: [], unknownHeaders: [] })
  // The router scrolls to the top; jsdom has no scrolling.
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
})

describe('ImportPanel', () => {
  it('never shows an input', async () => {
    const { container } = renderPanel()
    await choose()

    expect(await screen.findByRole('button', { name: 'Importar 2 credenciais' })).toBeEnabled()
    expect(container).not.toHaveTextContent('secret')
  })

  it('shows an error when the file cannot be read, and accepts it again', async () => {
    readSheet.mockRejectedValueOnce(new TypeError('chunk failed to load'))
    renderPanel()
    await choose()
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível ler o ficheiro.')

    await choose()
    expect(await screen.findByRole('button', { name: /^importar 2/i })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows an error when the template cannot be built, and downloads it on the next try', async () => {
    const buildTemplate = vi.fn(async () => new Blob()).mockRejectedValueOnce(new TypeError('chunk failed to load'))
    renderPanel({ buildTemplate })
    const download = await screen.findByRole('button', { name: 'Descarregar modelo' })

    await userEvent.click(download)
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível criar o modelo.')
    expect(downloadBlob).not.toHaveBeenCalled()

    await userEvent.click(download)
    expect(downloadBlob).toHaveBeenCalledWith(expect.any(Blob), 'modelo.xlsx')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('builds one template on a double click, and shows that it is being built', async () => {
    let finish!: (blob: Blob) => void
    const buildTemplate = vi.fn(() => new Promise<Blob>((resolve) => (finish = resolve)))
    renderPanel({ buildTemplate })
    const download = await screen.findByRole('button', { name: 'Descarregar modelo' })

    await userEvent.dblClick(download)
    expect(download).toHaveAttribute('aria-busy', 'true')
    expect(download).toBeDisabled()

    await act(async () => finish(new Blob()))
    expect(download).toBeEnabled()
    expect(buildTemplate).toHaveBeenCalledTimes(1)
    expect(downloadBlob).toHaveBeenCalledTimes(1)
  })

  it('counts the rows beside the import button, and announces only the start', async () => {
    const finishSend: (() => void)[] = []
    const send = vi.fn(() => new Promise<void>((resolve) => finishSend.push(resolve)))
    renderPanel({ send })
    await choose()
    const button = await screen.findByRole('button', { name: /^importar 2/i })
    await userEvent.click(button)

    const counter = screen.getByText('A importar 0 de 2 credenciais…')
    expect(counter.closest('[role="status"]')).toBeNull()
    expect(counter.parentElement).toContainElement(button)
    expect(screen.getByRole('status')).toHaveTextContent('A importar 2 credenciais…')

    await act(async () => finishSend[0]!())
    expect(counter).toHaveTextContent('A importar 1 de 2 credenciais…')
    expect(screen.getByRole('status')).toHaveTextContent('A importar 2 credenciais…')
    await act(async () => finishSend[1]!())
  })

  it('stops sending once unmounted, and still reports the outcomes', async () => {
    let finishSend!: () => void
    const send = vi.fn(() => new Promise<void>((resolve) => (finishSend = resolve)))
    const invalid: ImportRow<string> = {
      rowNumber: 3,
      title: 'Row 3',
      input: null,
      issues: [{ header: 'Nome', code: 'required' }],
      warnings: [],
    }
    const parse = async () => [rows[0]!, invalid, { ...rows[1]!, rowNumber: 4, title: 'Row 4' }]
    const { props, unmount } = renderPanel({ send, parse })
    await choose()
    await userEvent.click(await screen.findByRole('button', { name: /^importar 2/i }))

    unmount()
    await act(async () => finishSend())

    expect(send).toHaveBeenCalledTimes(1)
    expect(props.onFinished).toHaveBeenCalledWith([
      { rowNumber: 2, title: 'Row 2', status: 'created' },
      // In file order, and with nothing of any `input`.
      { rowNumber: 3, title: 'Row 3', status: 'invalid', issues: [{ header: 'Nome', code: 'required' }] },
      { rowNumber: 4, title: 'Row 4', status: 'not_imported' },
    ])
  })
})
