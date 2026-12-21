import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import i18next from 'i18next'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_ATTACHMENT_BYTES } from '@ledger-hq/domain'
import { initI18n } from '../i18n'
import { ApiError } from '../api/client'
import type { ActivityDocument } from './activityDocumentsApi'

const listActivityDocuments = vi.hoisted(() => vi.fn())
const addActivityDocument = vi.hoisted(() => vi.fn())
const replaceCurrentSituation = vi.hoisted(() => vi.fn())
const deleteActivityDocument = vi.hoisted(() => vi.fn())

vi.mock('./activityDocumentsApi', () => ({
  activityDocumentsKey: (clientId: string) => ['activity-documents', clientId] as const,
  activityDocumentUrl: (clientId: string, id: string) =>
    `/api/v1/clients/${clientId}/fiscal-profile/activity-documents/${id}`,
  listActivityDocuments,
  addActivityDocument,
  replaceCurrentSituation,
  deleteActivityDocument,
}))

const { ActivityDocumentsCard } = await import('./ActivityDocumentsCard')

await initI18n()
await i18next.changeLanguage('pt-PT')

const start: ActivityDocument = {
  id: 'doc-start',
  kind: 'START',
  changedOn: null,
  filename: 'inicio.pdf',
  contentType: 'application/pdf',
  sizeBytes: 1024,
  uploadedAt: '2024-03-01T10:00:00.000Z',
}

const change: ActivityDocument = {
  id: 'doc-change-1',
  kind: 'CHANGE',
  changedOn: '2026-05-10',
  filename: 'alteracao-iva.pdf',
  contentType: 'application/pdf',
  sizeBytes: 2048,
  uploadedAt: '2026-05-10T12:00:00.000Z',
}

const current: ActivityDocument = {
  id: 'doc-current',
  kind: 'CURRENT',
  changedOn: null,
  filename: 'situacao-2026.pdf',
  contentType: 'application/pdf',
  sizeBytes: 3072,
  uploadedAt: '2026-05-12T09:00:00.000Z',
}

function wrap(children: ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return (
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18next}>{children}</I18nextProvider>
    </QueryClientProvider>
  )
}

function renderCard() {
  return render(wrap(<ActivityDocumentsCard clientId="1" startedAt="2024-03-01" />))
}

beforeEach(() => {
  listActivityDocuments.mockReset()
  addActivityDocument.mockReset()
  replaceCurrentSituation.mockReset()
  deleteActivityDocument.mockReset()
})

describe('ActivityDocumentsCard', () => {
  it('says there is nothing yet', async () => {
    listActivityDocuments.mockResolvedValue([])
    renderCard()

    expect(await screen.findByText('Ainda não há documentos.')).toBeInTheDocument()
    expect(screen.getByLabelText('Anexar situação atual')).toBeInTheDocument()
  })

  it('shows the start as the current situation while it is alone', async () => {
    listActivityDocuments.mockResolvedValue([start])
    renderCard()

    const currentSection = (await screen.findByRole('heading', { name: 'Situação atual' })).parentElement!
    expect(within(currentSection).getByRole('link', { name: 'Transferir inicio.pdf' })).toBeInTheDocument()
    expect(within(currentSection).getByText('Declaração de início, enquanto não houver alterações.')).toBeInTheDocument()

    const historySection = screen.getByRole('heading', { name: 'Histórico' }).parentElement!
    expect(within(historySection).getByText('Início')).toBeInTheDocument()
    expect(within(historySection).getByText('01/03/2024')).toBeInTheDocument()
  })

  it('marks the current situation missing once a change exists', async () => {
    listActivityDocuments.mockResolvedValue([start, change])
    renderCard()

    const currentSection = (await screen.findByRole('heading', { name: 'Situação atual' })).parentElement!
    expect(within(currentSection).getByText('Em falta')).toBeInTheDocument()
    expect(within(currentSection).getByText('Há alterações; anexa a situação atual.')).toBeInTheDocument()
    expect(within(currentSection).queryByRole('link')).not.toBeInTheDocument()
  })

  it('links the current situation and warns when a later change exists', async () => {
    listActivityDocuments.mockResolvedValue([start, current, { ...change, changedOn: '2026-05-13' }])
    renderCard()

    const currentSection = (await screen.findByRole('heading', { name: 'Situação atual' })).parentElement!
    const link = within(currentSection).getByRole('link', { name: 'Transferir situacao-2026.pdf' })
    expect(link).toHaveAttribute('href', '/api/v1/clients/1/fiscal-profile/activity-documents/doc-current')
    expect(link).toHaveAttribute('download', 'situacao-2026.pdf')
    expect(
      within(currentSection).getByText('Pode estar desatualizada: há uma alteração de 13/05/2026.'),
    ).toBeInTheDocument()
  })

  it('lists the history newest first', async () => {
    const older: ActivityDocument = {
      ...change,
      id: 'doc-old',
      changedOn: '2025-01-10',
      filename: 'antiga.pdf',
    }
    const newer: ActivityDocument = {
      ...change,
      id: 'doc-new',
      changedOn: '2026-05-10',
      filename: 'nova.pdf',
    }
    listActivityDocuments.mockResolvedValue([start, older, newer])
    renderCard()

    const historySection = (await screen.findByRole('heading', { name: 'Histórico' })).parentElement!
    const links = within(historySection).getAllByRole('link')
    expect(links.map((link) => link.textContent)).toEqual(['nova.pdf', 'antiga.pdf', 'inicio.pdf'])
  })

  it('replaces the current situation as soon as a file is chosen', async () => {
    listActivityDocuments.mockResolvedValue([current])
    replaceCurrentSituation.mockResolvedValue({ ...current, id: 'doc-current-2', filename: 'nova-sit.pdf' })
    renderCard()

    const file = new File(['%PDF-1.7'], 'nova-sit.pdf', { type: 'application/pdf' })
    await userEvent.upload(await screen.findByLabelText('Substituir situação atual'), file)

    await waitFor(() => expect(replaceCurrentSituation).toHaveBeenCalledWith('1', file))
    await waitFor(() => expect(listActivityDocuments).toHaveBeenCalledTimes(2))
  })

  it('asks again in place before deleting', async () => {
    listActivityDocuments.mockResolvedValue([start])
    deleteActivityDocument.mockResolvedValue(undefined)
    renderCard()

    const historySection = (await screen.findByRole('heading', { name: 'Histórico' })).parentElement!
    await userEvent.click(within(historySection).getByRole('button', { name: 'Eliminar inicio.pdf' }))
    expect(deleteActivityDocument).not.toHaveBeenCalled()

    await userEvent.click(within(historySection).getByRole('button', { name: 'Apagar definitivamente inicio.pdf' }))
    await waitFor(() => expect(deleteActivityDocument).toHaveBeenCalledWith('1', 'doc-start'))
  })

  it('refuses an oversized file without sending it', async () => {
    listActivityDocuments.mockResolvedValue([])
    renderCard()

    const oversized = new File([new Uint8Array(MAX_ATTACHMENT_BYTES + 1)], 'grande.pdf', { type: 'application/pdf' })
    await userEvent.upload(await screen.findByLabelText('Anexar situação atual'), oversized)

    expect(await screen.findByText('O ficheiro excede o limite de 10 MiB.')).toBeInTheDocument()
    expect(replaceCurrentSituation).not.toHaveBeenCalled()
  })

  it('shows the server message when replacing fails', async () => {
    listActivityDocuments.mockResolvedValue([current])
    replaceCurrentSituation.mockRejectedValue(new ApiError('attachments.type_not_allowed', {}, 415))
    renderCard()

    const file = new File(['%PDF-1.7'], 'fake.pdf', { type: 'application/pdf' })
    await userEvent.upload(await screen.findByLabelText('Substituir situação atual'), file)

    expect(await screen.findByText('Só são aceites ficheiros PDF, PNG ou JPEG.')).toBeInTheDocument()
  })

  it('adds a change dated today by default', async () => {
    const today = new Date().toISOString().slice(0, 10)
    listActivityDocuments.mockResolvedValue([])
    addActivityDocument.mockResolvedValue({ ...change, changedOn: today })
    renderCard()

    await userEvent.click(await screen.findByRole('button', { name: 'Adicionar' }))
    const dialog = await screen.findByRole('dialog', { name: 'Adicionar declaração' })

    expect(within(dialog).getByLabelText('Tipo')).toHaveValue('CHANGE')
    const dateInput = within(dialog).getByLabelText('Data da alteração')
    expect(dateInput).toHaveValue(today)
    expect(dateInput).toHaveAttribute('max', today)

    const file = new File(['%PDF-1.7'], 'alteracao.pdf', { type: 'application/pdf' })
    await userEvent.upload(within(dialog).getByLabelText('Escolher ficheiro'), file)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }))

    await waitFor(() =>
      expect(addActivityDocument).toHaveBeenCalledWith('1', file, { kind: 'CHANGE', changedOn: today }),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('adds a change with another past date', async () => {
    listActivityDocuments.mockResolvedValue([])
    addActivityDocument.mockResolvedValue({ ...change, changedOn: '2025-01-10' })
    renderCard()

    await userEvent.click(await screen.findByRole('button', { name: 'Adicionar' }))
    const dialog = await screen.findByRole('dialog', { name: 'Adicionar declaração' })

    const dateInput = within(dialog).getByLabelText('Data da alteração')
    await userEvent.clear(dateInput)
    await userEvent.type(dateInput, '2025-01-10')

    const file = new File(['%PDF-1.7'], 'alteracao.pdf', { type: 'application/pdf' })
    await userEvent.upload(within(dialog).getByLabelText('Escolher ficheiro'), file)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }))

    await waitFor(() =>
      expect(addActivityDocument).toHaveBeenCalledWith('1', file, { kind: 'CHANGE', changedOn: '2025-01-10' }),
    )
  })

  it('refuses an empty or future date without sending', async () => {
    const tomorrowDate = new Date()
    tomorrowDate.setUTCDate(tomorrowDate.getUTCDate() + 1)
    const tomorrow = tomorrowDate.toISOString().slice(0, 10)

    listActivityDocuments.mockResolvedValue([])
    renderCard()

    await userEvent.click(await screen.findByRole('button', { name: 'Adicionar' }))
    const dialog = await screen.findByRole('dialog', { name: 'Adicionar declaração' })

    const file = new File(['%PDF-1.7'], 'alteracao.pdf', { type: 'application/pdf' })
    await userEvent.upload(within(dialog).getByLabelText('Escolher ficheiro'), file)

    const dateInput = within(dialog).getByLabelText('Data da alteração')
    await userEvent.clear(dateInput)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }))

    expect(await within(dialog).findByText('Indica a data da alteração.')).toBeInTheDocument()
    expect(addActivityDocument).not.toHaveBeenCalled()

    await userEvent.type(dateInput, tomorrow)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }))

    expect(await within(dialog).findByText('A data não pode ser futura.')).toBeInTheDocument()
    expect(addActivityDocument).not.toHaveBeenCalled()
  })

  it('offers the start only while there is none', async () => {
    listActivityDocuments.mockResolvedValue([start])
    const { unmount } = renderCard()

    await userEvent.click(await screen.findByRole('button', { name: 'Adicionar' }))
    let dialog = await screen.findByRole('dialog', { name: 'Adicionar declaração' })
    expect(within(dialog).queryByRole('option', { name: 'Início' })).not.toBeInTheDocument()

    unmount()
    listActivityDocuments.mockResolvedValue([])
    addActivityDocument.mockResolvedValue(start)
    renderCard()

    await userEvent.click(await screen.findByRole('button', { name: 'Adicionar' }))
    dialog = await screen.findByRole('dialog', { name: 'Adicionar declaração' })
    expect(within(dialog).getByRole('option', { name: 'Início' })).toBeInTheDocument()

    await userEvent.selectOptions(within(dialog).getByLabelText('Tipo'), 'START')
    expect(within(dialog).queryByLabelText('Data da alteração')).not.toBeInTheDocument()

    const file = new File(['%PDF-1.7'], 'inicio.pdf', { type: 'application/pdf' })
    await userEvent.upload(within(dialog).getByLabelText('Escolher ficheiro'), file)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(addActivityDocument).toHaveBeenCalledWith('1', file, { kind: 'START' }))
  })

  it('asks for a file', async () => {
    listActivityDocuments.mockResolvedValue([])
    renderCard()

    await userEvent.click(await screen.findByRole('button', { name: 'Adicionar' }))
    const dialog = await screen.findByRole('dialog', { name: 'Adicionar declaração' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }))

    expect(await within(dialog).findByText('Escolhe um ficheiro.')).toBeInTheDocument()
    expect(addActivityDocument).not.toHaveBeenCalled()
  })

  it('keeps everything when the upload fails', async () => {
    listActivityDocuments.mockResolvedValue([])
    addActivityDocument.mockRejectedValue(new ApiError('common.offline', {}, 0))
    renderCard()

    await userEvent.click(await screen.findByRole('button', { name: 'Adicionar' }))
    const dialog = await screen.findByRole('dialog', { name: 'Adicionar declaração' })

    const dateInput = within(dialog).getByLabelText('Data da alteração')
    await userEvent.clear(dateInput)
    await userEvent.type(dateInput, '2025-01-10')
    const file = new File(['%PDF-1.7'], 'alteracao.pdf', { type: 'application/pdf' })
    await userEvent.upload(within(dialog).getByLabelText('Escolher ficheiro'), file)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }))

    expect(await within(dialog).findByText('Sem ligação ao servidor.')).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Adicionar declaração' })).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Data da alteração')).toHaveValue('2025-01-10')
    expect(within(dialog).getByText('alteracao.pdf')).toBeInTheDocument()
  })
})
