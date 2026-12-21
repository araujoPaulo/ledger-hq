import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import i18next from 'i18next'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_ATTACHMENT_BYTES } from '@ledger-hq/domain'
import { initI18n } from '../i18n'
import { ApiError } from '../api/client'
import { Dialog } from '../ui'

const getFiscalProfile = vi.hoisted(() => vi.fn())
const putFiscalProfile = vi.hoisted(() => vi.fn())
const addActivityDocument = vi.hoisted(() => vi.fn())
vi.mock('./api', () => ({ getFiscalProfile, putFiscalProfile }))
vi.mock('./activityDocumentsApi', () => ({
  activityDocumentsKey: (clientId: string) => ['activity-documents', clientId] as const,
  activityDocumentUrl: (clientId: string, id: string) =>
    `/api/v1/clients/${clientId}/fiscal-profile/activity-documents/${id}`,
  listActivityDocuments: vi.fn().mockResolvedValue([]),
  addActivityDocument,
  replaceCurrentSituation: vi.fn(),
  deleteActivityDocument: vi.fn(),
}))

const { FiscalProfileForm } = await import('./FiscalProfileForm')
const { FiscalProfileCard } = await import('./FiscalProfileCard')

await initI18n()
// Same pin as the other clients/* tests: jsdom reports navigator.language
// as "en-US", overriding the pt-PT fallback these assertions rely on.
await i18next.changeLanguage('pt-PT')

function wrap(children: ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return (
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18next}>{children}</I18nextProvider>
    </QueryClientProvider>
  )
}

// The form's footer is a Dialog.Footer with a Dialog.Close, so it only ever
// renders inside a dialog — the tests put it in one.
function renderForm(kind: 'COMPANY' | 'INDIVIDUAL', initial: typeof profile | null = null) {
  const onSaved = vi.fn()
  render(
    wrap(
      <Dialog open>
        <Dialog.Content title="Perfil fiscal">
          <FiscalProfileForm clientId="1" kind={kind} initial={initial} onSaved={onSaved} />
        </Dialog.Content>
      </Dialog>,
    ),
  )
  return { onSaved }
}

const pdf = new File(['%PDF-1.7'], 'inicio.pdf', { type: 'application/pdf' })
const startDocument = {
  id: 'doc-start',
  kind: 'START' as const,
  changedOn: null,
  filename: 'inicio.pdf',
  contentType: 'application/pdf',
  sizeBytes: pdf.size,
  uploadedAt: '2026-09-01T10:00:00.000Z',
}

const profile = {
  clientId: '1',
  updatedAt: '2026-09-01T10:00:00.000Z',
  hasOpenActivity: true,
  vatRegime: 'MONTHLY' as const,
  incomeTax: 'CIT' as const,
  hasEmployees: true,
  hasWithholding: false,
  isVatCashBasis: false,
  startedAt: '2024-01-01',
  obligationsFrom: null,
}

beforeEach(() => {
  getFiscalProfile.mockReset()
  putFiscalProfile.mockReset()
  addActivityDocument.mockReset()
})

afterEach(() => {
  focusManager.setFocused(undefined)
})

describe('FiscalProfileForm', () => {
  it('hides hasEmployees entirely for an individual', () => {
    renderForm('INDIVIDUAL')
    expect(screen.queryByLabelText(/tem empregados/i)).not.toBeInTheDocument()
  })

  // Disabled is right here: it applies, and cannot change (spec §7.1).
  it('forces hasOpenActivity on and read-only for a company, and says why', () => {
    renderForm('COMPANY')
    const openActivity = screen.getByRole('checkbox', { name: /atividade aberta/i })
    expect(openActivity).toBeChecked()
    expect(openActivity).toBeDisabled()
    expect(openActivity).toHaveAccessibleDescription(/uma empresa tem sempre atividade aberta/i)
    expect(screen.getByLabelText(/tem empregados/i)).toBeInTheDocument()
  })

  it('shows a live violation in a callout and disables submit, without calling the API', async () => {
    renderForm('INDIVIDUAL')

    const saveButton = screen.getByRole('button', { name: /^guardar$/i })
    expect(saveButton).toBeEnabled()

    await userEvent.selectOptions(screen.getByLabelText(/imposto sobre o rendimento/i), 'CIT')

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /imposto sobre o rendimento não corresponde ao tipo de cliente/i,
    )
    expect(saveButton).toBeDisabled()

    await userEvent.click(saveButton)
    expect(putFiscalProfile).not.toHaveBeenCalled()
  })

  it('saves once the violation is cleared, then reports it saved', async () => {
    putFiscalProfile.mockResolvedValue({})
    const { onSaved } = renderForm('INDIVIDUAL')

    await userEvent.selectOptions(screen.getByLabelText(/imposto sobre o rendimento/i), 'CIT')
    await userEvent.selectOptions(screen.getByLabelText(/imposto sobre o rendimento/i), 'PIT_CATEGORY_B')
    await userEvent.click(screen.getByRole('button', { name: /^guardar$/i }))

    await vi.waitFor(() => {
      expect(putFiscalProfile).toHaveBeenCalledWith('1', expect.objectContaining({ incomeTax: 'PIT_CATEGORY_B' }))
    })
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1))
  })

  it('sends no obligationsFrom when left empty', async () => {
    putFiscalProfile.mockResolvedValue({})
    renderForm('COMPANY')

    expect(screen.getByLabelText(/gerar obrigações desde/i)).toHaveValue('')
    await userEvent.click(screen.getByRole('button', { name: /^guardar$/i }))

    await vi.waitFor(() => {
      expect(putFiscalProfile).toHaveBeenCalledWith('1', expect.objectContaining({ obligationsFrom: null }))
    })
  })

  it('sends the chosen obligationsFrom', async () => {
    putFiscalProfile.mockResolvedValue({})
    renderForm('COMPANY')

    await userEvent.clear(screen.getByLabelText(/^início$/i))
    await userEvent.type(screen.getByLabelText(/^início$/i), '2024-01-01')
    await userEvent.type(screen.getByLabelText(/gerar obrigações desde/i), '2025-07-01')
    await userEvent.click(screen.getByRole('button', { name: /^guardar$/i }))

    await vi.waitFor(() => {
      expect(putFiscalProfile).toHaveBeenCalledWith('1', expect.objectContaining({ startedAt: '2024-01-01', obligationsFrom: '2025-07-01' }))
    })
  })

  it('flags an obligationsFrom before the start date and blocks the save', async () => {
    renderForm('COMPANY')

    await userEvent.clear(screen.getByLabelText(/^início$/i))
    await userEvent.type(screen.getByLabelText(/^início$/i), '2024-06-01')
    await userEvent.type(screen.getByLabelText(/gerar obrigações desde/i), '2024-05-31')

    expect(await screen.findByRole('alert')).toHaveTextContent(/não pode ser anterior ao início/i)
    expect(screen.getByRole('button', { name: /^guardar$/i })).toBeDisabled()
  })

  it('flags an obligationsFrom after today and blocks the save', async () => {
    renderForm('COMPANY')

    await userEvent.type(screen.getByLabelText(/gerar obrigações desde/i), '2999-01-01')

    expect(await screen.findByRole('alert')).toHaveTextContent(/não pode ser posterior a hoje/i)
    expect(screen.getByRole('button', { name: /^guardar$/i })).toBeDisabled()
  })

  it('offers the start document only when creating', () => {
    const { unmount } = render(
      wrap(
        <Dialog open>
          <Dialog.Content title="Perfil fiscal">
            <FiscalProfileForm clientId="1" kind="COMPANY" initial={null} onSaved={vi.fn()} />
          </Dialog.Content>
        </Dialog>,
      ),
    )
    expect(screen.getByLabelText(/anexar declaração de início/i)).toBeInTheDocument()

    unmount()
    renderForm('COMPANY', profile)
    expect(screen.queryByLabelText(/anexar declaração de início/i)).not.toBeInTheDocument()
  })

  it('saves without uploading when no file was chosen', async () => {
    putFiscalProfile.mockResolvedValue(profile)
    const { onSaved } = renderForm('COMPANY')

    await userEvent.click(screen.getByRole('button', { name: /^guardar$/i }))

    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1))
    expect(addActivityDocument).not.toHaveBeenCalled()
  })

  it('saves the profile first, then uploads the start document', async () => {
    putFiscalProfile.mockResolvedValue(profile)
    addActivityDocument.mockResolvedValue(startDocument)
    const { onSaved } = renderForm('COMPANY')

    await userEvent.upload(screen.getByLabelText(/anexar declaração de início/i), pdf)
    expect(addActivityDocument).not.toHaveBeenCalled()
    expect(putFiscalProfile).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: /^guardar$/i }))

    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1))
    expect(addActivityDocument).toHaveBeenCalledWith('1', pdf, { kind: 'START' })
    expect(putFiscalProfile.mock.invocationCallOrder[0]).toBeLessThan(
      addActivityDocument.mock.invocationCallOrder[0]!,
    )
  })

  it('clears the selection', async () => {
    putFiscalProfile.mockResolvedValue(profile)
    renderForm('COMPANY')

    const input = screen.getByLabelText(/anexar declaração de início/i)
    await userEvent.upload(input, pdf)
    expect(screen.getByText('inicio.pdf')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Retirar inicio.pdf da seleção' }))
    expect(screen.queryByText('inicio.pdf')).not.toBeInTheDocument()
    expect(input).toHaveFocus()

    await userEvent.click(screen.getByRole('button', { name: /^guardar$/i }))
    await waitFor(() => expect(putFiscalProfile).toHaveBeenCalledTimes(1))
    expect(addActivityDocument).not.toHaveBeenCalled()
  })

  it('refuses an oversized file on selection', async () => {
    putFiscalProfile.mockResolvedValue(profile)
    renderForm('COMPANY')

    const oversized = new File([new Uint8Array(MAX_ATTACHMENT_BYTES + 1)], 'grande.pdf', { type: 'application/pdf' })
    await userEvent.upload(screen.getByLabelText(/anexar declaração de início/i), oversized)

    expect(await screen.findByText('O ficheiro excede o limite de 10 MiB.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /^guardar$/i }))
    await waitFor(() => expect(putFiscalProfile).toHaveBeenCalledTimes(1))
    expect(addActivityDocument).not.toHaveBeenCalled()
  })

  it('does not upload when the profile itself fails to save', async () => {
    putFiscalProfile.mockRejectedValue(new ApiError('common.internal_error', {}, 500))
    renderForm('COMPANY')

    await userEvent.upload(screen.getByLabelText(/anexar declaração de início/i), pdf)
    await userEvent.click(screen.getByRole('button', { name: /^guardar$/i }))

    expect(await screen.findByText(/ocorreu um erro no servidor/i)).toBeInTheDocument()
    expect(addActivityDocument).not.toHaveBeenCalled()
    expect(screen.getByText('inicio.pdf')).toBeInTheDocument()
    expect(screen.queryByText('O perfil foi guardado, mas o documento não.')).not.toBeInTheDocument()
  })
})

describe('FiscalProfileCard', () => {
  function renderCard(kind: 'COMPANY' | 'INDIVIDUAL' = 'COMPANY') {
    render(wrap(<FiscalProfileCard clientId="1" kind={kind} />))
  }

  it('reads a loaded profile, with a badge for each flag that is on and none for those off', async () => {
    getFiscalProfile.mockResolvedValue(profile)
    renderCard()

    expect(await screen.findByText('Mensal')).toBeInTheDocument()
    expect(screen.getByText('IRC')).toBeInTheDocument()
    expect(screen.getByText('01/01/2024')).toBeInTheDocument()
    expect(screen.getByText('Atividade aberta')).toBeInTheDocument()
    expect(screen.getByText('Tem empregados')).toBeInTheDocument()
    expect(screen.queryByText('Faz retenções na fonte')).not.toBeInTheDocument()
    expect(screen.queryByText('Gerar obrigações desde')).not.toBeInTheDocument()
  })

  it('shows obligationsFrom only when one is set', async () => {
    getFiscalProfile.mockResolvedValue({ ...profile, obligationsFrom: '2025-07-01' })
    renderCard()

    expect(await screen.findByText('Gerar obrigações desde')).toBeInTheDocument()
    expect(screen.getByText('01/07/2025')).toBeInTheDocument()
  })

  it('opens the form, filled from the profile, from the Edit button', async () => {
    getFiscalProfile.mockResolvedValue(profile)
    renderCard()

    await userEvent.click(await screen.findByRole('button', { name: /^editar$/i }))

    const dialog = await screen.findByRole('dialog', { name: 'Perfil fiscal' })
    expect(dialog).toBeInTheDocument()
    expect(screen.getByLabelText(/regime de iva/i)).toHaveValue('MONTHLY')
  })

  it('offers to set up a missing profile, with the kind defaults', async () => {
    getFiscalProfile.mockRejectedValue(new ApiError('common.not_found', {}, 404))
    renderCard('COMPANY')

    expect(await screen.findByText(/ainda não há perfil fiscal/i)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /^preencher$/i }))

    expect(await screen.findByRole('checkbox', { name: /atividade aberta/i })).toBeChecked()
  })

  // The guard against overwriting a profile that merely failed to load.
  it('shows the error and offers no form when the profile fails to load', async () => {
    getFiscalProfile.mockRejectedValue(new ApiError('common.internal_error', {}, 500))
    renderCard()

    expect(await screen.findByText(/ocorreu um erro no servidor/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^editar$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^preencher$/i })).not.toBeInTheDocument()
  })

  it('closes the dialog once the profile is saved', async () => {
    getFiscalProfile.mockResolvedValue(profile)
    putFiscalProfile.mockResolvedValue(profile)
    renderCard()

    await userEvent.click(await screen.findByRole('button', { name: /^editar$/i }))
    await userEvent.click(await screen.findByRole('button', { name: /^guardar$/i }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  // Review Focus 5: a failed save keeps the dialog open, the typed values and
  // shows the server's message inside it.
  it('keeps the dialog open, the typed values and the server message when the save fails', async () => {
    getFiscalProfile.mockResolvedValue(profile)
    putFiscalProfile.mockRejectedValue(new ApiError('common.internal_error', {}, 500))
    renderCard()

    await userEvent.click(await screen.findByRole('button', { name: /^editar$/i }))
    const dialog = await screen.findByRole('dialog', { name: 'Perfil fiscal' })
    await userEvent.selectOptions(within(dialog).getByLabelText(/regime de iva/i), 'QUARTERLY')
    await userEvent.click(within(dialog).getByRole('button', { name: /^guardar$/i }))

    expect(await within(dialog).findByText(/ocorreu um erro no servidor/i)).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Perfil fiscal' })).toBeInTheDocument()
    expect(within(dialog).getByLabelText(/regime de iva/i)).toHaveValue('QUARTERLY')
  })

  it('shows the documents card only once a profile exists', async () => {
    getFiscalProfile.mockRejectedValue(new ApiError('common.not_found', {}, 404))
    const { unmount } = render(wrap(<FiscalProfileCard clientId="1" kind="COMPANY" />))

    expect(await screen.findByText(/ainda não há perfil fiscal/i)).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Declarações de atividade' })).not.toBeInTheDocument()

    unmount()
    getFiscalProfile.mockResolvedValue(profile)
    renderCard()

    expect(await screen.findByRole('heading', { name: 'Declarações de atividade' })).toBeInTheDocument()
  })

  it('keeps the dialog and the file when the upload fails, and retries', async () => {
    getFiscalProfile.mockRejectedValue(new ApiError('common.not_found', {}, 404))
    putFiscalProfile.mockResolvedValue(profile)
    addActivityDocument
      .mockRejectedValueOnce(new ApiError('common.offline', {}, 0))
      .mockResolvedValueOnce(startDocument)
    renderCard()
    await userEvent.click(await screen.findByRole('button', { name: /^preencher$/i }))
    await userEvent.upload(screen.getByLabelText(/anexar declaração de início/i), pdf)
    await userEvent.click(screen.getByRole('button', { name: /^guardar$/i }))

    expect(await screen.findByText('O perfil foi guardado, mas o documento não.')).toBeInTheDocument()
    expect(screen.getByText('inicio.pdf')).toBeInTheDocument()
    // The card behind the dialog already shows the saved profile.
    expect(screen.queryByText(/ainda não há perfil fiscal/i)).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /^guardar$/i }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(addActivityDocument).toHaveBeenCalledTimes(2)
  })

  it('keeps the chosen file when the profile refetches behind the dialog', async () => {
    getFiscalProfile.mockRejectedValueOnce(new ApiError('common.not_found', {}, 404))
    getFiscalProfile.mockReturnValue(new Promise(() => undefined))
    renderCard()
    await userEvent.click(await screen.findByRole('button', { name: /^preencher$/i }))
    await userEvent.upload(screen.getByLabelText(/anexar declaração de início/i), pdf)

    act(() => {
      focusManager.setFocused(false)
      focusManager.setFocused(true)
    })
    await waitFor(() => expect(getFiscalProfile).toHaveBeenCalledTimes(2))
    expect(screen.getByText('inicio.pdf')).toBeInTheDocument()
  })
})
