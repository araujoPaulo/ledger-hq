import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { I18nextProvider } from 'react-i18next'
import i18next from 'i18next'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../i18n'
import { ApiError } from '../api/client'

const listAlerts = vi.hoisted(() => vi.fn())
const markCitizenCardNotified = vi.hoisted(() => vi.fn())
vi.mock('./api', () => ({ listAlerts, markCitizenCardNotified }))

const { AlertsSection } = await import('./AlertsSection')

await initI18n()
await i18next.changeLanguage('pt-PT')

const maria = {
  type: 'CITIZEN_CARD',
  clientId: 'c1',
  clientName: 'Maria Silva',
  email: 'maria@example.com',
  phone: '912 345 678',
  expiresOn: '2026-12-02',
  status: 'EXPIRED',
}

const joao = { ...maria, clientId: 'c2', clientName: 'João Costa', expiresOn: '2026-12-24', status: 'EXPIRING' }

// The marker proves the page around the section rendered, so "nothing here"
// is never asserted against a router that has not resolved yet.
function renderSection() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const rootRoute = createRootRoute()
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: () => (
      <>
        <p>página</p>
        <AlertsSection />
      </>
    ),
  })
  const clientRoute = createRoute({ getParentRoute: () => rootRoute, path: '/clients/$clientId', component: () => null })
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, clientRoute]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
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

const heading = () => screen.queryByRole('heading', { level: 2, name: 'Alertas' })

describe('AlertsSection', () => {
  beforeEach(() => {
    listAlerts.mockReset()
    markCitizenCardNotified.mockReset()
  })

  it('renders nothing when there are no alerts', async () => {
    listAlerts.mockResolvedValue([])
    const queryClient = renderSection()

    await screen.findByText('página')
    await vi.waitFor(() => expect(queryClient.getQueryState(['alerts'])?.status).toBe('success'))
    expect(heading()).not.toBeInTheDocument()
  })

  it('renders nothing while loading', async () => {
    listAlerts.mockReturnValue(new Promise(() => {}))
    renderSection()

    await screen.findByText('página')
    expect(heading()).not.toBeInTheDocument()
  })

  it('lists each alert with its client, date and contacts', async () => {
    listAlerts.mockResolvedValue([maria, joao])
    renderSection()

    expect(await screen.findByRole('link', { name: 'Maria Silva' })).toHaveAttribute('href', '/clients/c1')
    expect(heading()).toBeInTheDocument()
    expect(screen.getByText('Cartão de cidadão expirou a 02/12/2026')).toBeInTheDocument()
    expect(screen.getByText('Expirado')).toBeInTheDocument()
    expect(screen.getByText('Cartão de cidadão expira a 24/12/2026')).toBeInTheDocument()
    expect(screen.getByText('A expirar')).toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: '912 345 678' })[0]).toHaveAttribute('href', 'tel:912345678')
    expect(screen.getAllByRole('link', { name: 'maria@example.com' })[0]).toHaveAttribute(
      'href',
      'mailto:maria@example.com',
    )
  })

  // Review Focus 5.
  it('shows an alert for a client with no contacts', async () => {
    listAlerts.mockResolvedValue([{ ...maria, email: null, phone: null }])
    renderSection()

    await screen.findByRole('link', { name: 'Maria Silva' })
    expect(screen.getAllByRole('link')).toHaveLength(1)
  })

  it('removes the alert once the client is notified', async () => {
    listAlerts.mockResolvedValueOnce([maria]).mockResolvedValue([])
    markCitizenCardNotified.mockResolvedValue({})
    renderSection()

    await userEvent.click(await screen.findByRole('button', { name: 'Avisado: Maria Silva' }))

    expect(markCitizenCardNotified).toHaveBeenCalledWith('c1')
    await vi.waitFor(() => expect(heading()).not.toBeInTheDocument())
  })

  // Review Focus 4.
  it('keeps the alert and shows the error when notifying fails', async () => {
    listAlerts.mockResolvedValue([maria])
    markCitizenCardNotified.mockRejectedValue(new ApiError('clients.citizen_card_not_due', {}, 409))
    renderSection()

    await userEvent.click(await screen.findByRole('button', { name: 'Avisado: Maria Silva' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(/não está a expirar nem expirado/i)
    expect(screen.getByRole('link', { name: 'Maria Silva' })).toBeInTheDocument()
  })

  it('shows the heading and the error when loading fails', async () => {
    listAlerts.mockRejectedValue(new ApiError('common.internal_error', {}, 500))
    renderSection()

    const title = await screen.findByRole('heading', { level: 2, name: 'Alertas' })
    expect(within(title.parentElement as HTMLElement).getByRole('alert')).toBeInTheDocument()
  })

  it('shows the error when a refresh fails after an empty list', async () => {
    listAlerts.mockResolvedValueOnce([]).mockRejectedValue(new ApiError('common.internal_error', {}, 500))
    const queryClient = renderSection()
    await vi.waitFor(() => expect(queryClient.getQueryState(['alerts'])?.status).toBe('success'))

    await queryClient.invalidateQueries({ queryKey: ['alerts'] })

    const title = await screen.findByRole('heading', { level: 2, name: 'Alertas' })
    expect(within(title.parentElement as HTMLElement).getByRole('alert')).toBeInTheDocument()
  })

  it('keeps the loaded alerts below the error when a refresh fails', async () => {
    listAlerts.mockResolvedValueOnce([maria]).mockRejectedValue(new ApiError('common.internal_error', {}, 500))
    const queryClient = renderSection()
    await screen.findByRole('link', { name: 'Maria Silva' })

    await queryClient.invalidateQueries({ queryKey: ['alerts'] })

    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Maria Silva' })).toBeInTheDocument()
  })
})
