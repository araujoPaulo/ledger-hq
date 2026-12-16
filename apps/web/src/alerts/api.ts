import { apiFetch } from '../api/client'
import type { ClientResponse } from '../clients/api'

export type CitizenCardAlert = {
  type: 'CITIZEN_CARD'
  clientId: string
  clientName: string
  email: string | null
  phone: string | null
  expiresOn: string
  status: 'EXPIRING' | 'EXPIRED'
}

export type Alert = CitizenCardAlert

export const listAlerts = () => apiFetch<Alert[]>('/alerts')

export const markCitizenCardNotified = (clientId: string) =>
  apiFetch<ClientResponse>(`/clients/${clientId}/citizen-card/notified`, { method: 'POST' })
