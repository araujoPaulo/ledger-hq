import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'
import { I18nextProvider } from 'react-i18next'
import i18next from 'i18next'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../i18n'

const createClient = vi.hoisted(() => vi.fn())
vi.mock('./api', () => ({ createClient }))

const { ClientFormPage } = await import('./ClientFormPage')

await initI18n()
// Same pin as ClientListPage.test.tsx and LoginPage.test.tsx: jsdom reports
// navigator.language as "en-US", overriding the pt-PT fallback these
// Portuguese-only assertions rely on.
await i18next.changeLanguage('pt-PT')

// Same fix as ClientListPage.test.tsx: the page renders `<Link>`/calls
// `useNavigate`, both of which need a `<RouterProvider>` ancestor (proven
// empirically) that the brief's bare `render(<ClientFormPage />)` does not
// supply. A minimal single-route router provides that context without
// pulling in the real app router's RequireSession gate.
function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const rootRoute = createRootRoute({ component: ClientFormPage })
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/clients/new'] }),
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

// The brief's own first query in each test below is the synchronous
// `screen.getByLabelText`, which assumes the page renders synchronously.
// With the RouterProvider wrapper above (needed for Link/useNavigate), the
// first render pass is the router resolving its initial match, so the form
// is not yet in the DOM on the same tick — confirmed by the act() warnings
// this produced before the fix. Awaiting `findByLabelText` for the first
// query in each test (only) waits out that one microtask; every assertion
// after it is unchanged from the brief.
describe('ClientFormPage', () => {
  it('shows the legal form field for a company and hides the personal fields', async () => {
    renderPage()

    await userEvent.selectOptions(await screen.findByLabelText(/tipo|kind/i), 'COMPANY')

    expect(screen.getByLabelText(/forma jurídica|legal form/i)).toBeInTheDocument()
    expect(screen.queryByLabelText(/NISS|social security/i)).not.toBeInTheDocument()
  })

  it('shows the personal fields for an individual and hides the legal form', async () => {
    renderPage()

    await userEvent.selectOptions(await screen.findByLabelText(/tipo|kind/i), 'INDIVIDUAL')

    expect(screen.getByLabelText(/NISS|social security/i)).toBeInTheDocument()
    expect(screen.queryByLabelText(/forma jurídica|legal form/i)).not.toBeInTheDocument()
  })

  it('rejects an invalid tax number before calling the API', async () => {
    renderPage()

    await userEvent.selectOptions(await screen.findByLabelText(/tipo|kind/i), 'COMPANY')
    await userEvent.type(screen.getByLabelText(/nome|^name/i), 'Padaria')
    await userEvent.type(screen.getByLabelText(/NIF|tax number/i), '000000000')
    await userEvent.click(screen.getByRole('button', { name: /^criar$/i }))

    expect(createClient).not.toHaveBeenCalled()
    // Two alerts now: the generic summary (kept as a fallback for anything
    // the per-field mapping doesn't cover) and the specific, translated
    // per-field message below the tax number input — not a raw Zod issue
    // code such as "custom".
    const alerts = await screen.findAllByRole('alert')
    expect(alerts.length).toBeGreaterThanOrEqual(1)
    expect(await screen.findByText(/o nif não é válido/i)).toBeInTheDocument()
  })

  it('submits a valid company', async () => {
    createClient.mockResolvedValue({ id: '1' })
    renderPage()

    await userEvent.selectOptions(await screen.findByLabelText(/tipo|kind/i), 'COMPANY')
    await userEvent.type(screen.getByLabelText(/nome|^name/i), 'Padaria Central, Lda.')
    await userEvent.type(screen.getByLabelText(/NIF|tax number/i), '501442600')
    await userEvent.click(screen.getByRole('button', { name: /^criar$/i }))

    await vi.waitFor(() => {
      expect(createClient).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'COMPANY', taxId: '501442600', legalForm: 'LDA' }),
      )
    })
  })

  // Spec §10: still role="alert", now also tied to the field.
  it('links a field error to its field', async () => {
    renderPage()

    await userEvent.type(await screen.findByLabelText(/^nome$/i), 'Padaria')
    await userEvent.type(screen.getByLabelText(/^nif$/i), '000000000')
    await userEvent.click(screen.getByRole('button', { name: /^criar$/i }))

    const taxId = screen.getByLabelText(/^nif$/i)
    expect(taxId).toHaveAttribute('aria-invalid', 'true')
    expect(taxId).toHaveAccessibleDescription(/o nif não é válido/i)
  })

  it('clears the personal fields when the kind switches away and back', async () => {
    renderPage()

    await userEvent.selectOptions(await screen.findByLabelText(/^tipo$/i), 'INDIVIDUAL')
    await userEvent.type(screen.getByLabelText(/^niss$/i), '12345678901')
    await userEvent.selectOptions(screen.getByLabelText(/^tipo$/i), 'COMPANY')
    await userEvent.selectOptions(screen.getByLabelText(/^tipo$/i), 'INDIVIDUAL')

    expect(screen.getByLabelText(/^niss$/i)).toHaveValue('')
  })

  it('lays the form out in two titled sections and says where the fiscal profile went', async () => {
    renderPage()

    expect(await screen.findByRole('heading', { level: 1, name: 'Novo cliente' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: 'Identificação' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: 'Contacto' })).toBeInTheDocument()
    expect(screen.getByText(/o perfil fiscal preenche-se depois/i)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Clientes' })).toHaveAttribute('href', '/clients')
    expect(screen.getByRole('link', { name: /cancelar/i })).toHaveAttribute('href', '/clients')
  })
})

describe('ClientFormPage — citizen card', () => {
  beforeEach(() => createClient.mockReset().mockResolvedValue({ id: '1' }))

  const numberField = () => screen.getByLabelText('N.º do cartão de cidadão')
  const controlField = () => screen.getByLabelText('Dígitos de controlo')
  const expiryField = () => screen.getByLabelText('Validade do cartão')
  const submit = () => userEvent.click(screen.getByRole('button', { name: /^criar$/i }))

  async function renderIndividual() {
    const queryClient = renderPage()
    await userEvent.selectOptions(await screen.findByLabelText(/^tipo$/i), 'INDIVIDUAL')
    await userEvent.type(screen.getByLabelText(/^nome$/i), 'Maria Santos')
    await userEvent.type(screen.getByLabelText(/^nif$/i), '123456789')
    return queryClient
  }

  it('refreshes the alerts after creating a client', async () => {
    const queryClient = await renderIndividual()
    queryClient.setQueryData(['alerts'], [])
    await submit()

    await vi.waitFor(() => expect(queryClient.getQueryState(['alerts'])?.isInvalidated).toBe(true))
  })

  it('joins the two fields into one normalised number', async () => {
    await renderIndividual()
    await userEvent.type(numberField(), '00000000')
    await userEvent.type(controlField(), '0 zz4')
    await userEvent.type(expiryField(), '2031-05-20')
    await submit()

    await vi.waitFor(() => {
      expect(createClient).toHaveBeenCalledWith(
        expect.objectContaining({ citizenCardNo: '000000000ZZ4', citizenCardExpiresOn: '2031-05-20' }),
      )
    })
  })

  it('hides the card fields for a company', async () => {
    renderPage()
    await userEvent.selectOptions(await screen.findByLabelText(/^tipo$/i), 'COMPANY')

    expect(screen.queryByLabelText('N.º do cartão de cidadão')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Dígitos de controlo')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Validade do cartão')).not.toBeInTheDocument()
  })

  it('asks for the missing half of the number', async () => {
    await renderIndividual()
    await userEvent.type(numberField(), '00000000')
    await submit()

    expect(controlField()).toHaveAttribute('aria-invalid', 'true')
    expect(controlField()).toHaveAccessibleDescription(/indica 1 dígito, 2 letras ou números e 1 dígito/i)
    expect(numberField()).not.toHaveAttribute('aria-invalid')

    await userEvent.clear(numberField())
    await userEvent.type(controlField(), '0ZZ4')
    await submit()

    expect(numberField()).toHaveAttribute('aria-invalid', 'true')
    expect(numberField()).toHaveAccessibleDescription(/indica os 8 dígitos do cartão/i)
    expect(controlField()).not.toHaveAttribute('aria-invalid')
    expect(createClient).not.toHaveBeenCalled()
  })

  // The halves join into a valid number, but each is wrong on its own.
  it('refuses a number split in the wrong place', async () => {
    await renderIndividual()
    await userEvent.type(numberField(), '000000000')
    await userEvent.type(controlField(), 'ZZ4')
    await submit()

    expect(numberField()).toHaveAttribute('aria-invalid', 'true')
    expect(controlField()).toHaveAttribute('aria-invalid', 'true')
    expect(createClient).not.toHaveBeenCalled()
  })

  it('says when the check digits do not match', async () => {
    await renderIndividual()
    await userEvent.type(numberField(), '00000000')
    await userEvent.type(controlField(), '0ZZ5')
    await submit()

    expect(controlField()).toHaveAccessibleDescription(/o número e os dígitos de controlo não correspondem/i)
    expect(createClient).not.toHaveBeenCalled()
  })
})
