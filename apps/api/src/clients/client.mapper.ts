import type { Client } from '../generated/prisma/client.js'

export type ClientResponse = {
  id: string
  kind: Client['kind']
  name: string
  taxId: string
  accounting: Client['accounting']
  email: string | null
  phone: string | null
  notes: string | null
  legalForm: Client['legalForm']
  socialSecurityNo: string | null
  dateOfBirth: string | null
  citizenCardNo: string | null
  citizenCardExpiresOn: string | null
  citizenCardNotifiedOn: string | null
  archivedAt: string | null
}

function toIsoDate(date: Date | null): string | null {
  return date ? date.toISOString().slice(0, 10) : null
}

/** `date` columns become plain YYYY-MM-DD strings; instants become ISO 8601. */
export function toClientResponse(client: Client): ClientResponse {
  return {
    id: client.id,
    kind: client.kind,
    name: client.name,
    taxId: client.taxId,
    accounting: client.accounting,
    email: client.email,
    phone: client.phone,
    notes: client.notes,
    legalForm: client.legalForm,
    socialSecurityNo: client.socialSecurityNo,
    dateOfBirth: toIsoDate(client.dateOfBirth),
    citizenCardNo: client.citizenCardNo,
    citizenCardExpiresOn: toIsoDate(client.citizenCardExpiresOn),
    citizenCardNotifiedOn: toIsoDate(client.citizenCardNotifiedOn),
    archivedAt: client.archivedAt ? client.archivedAt.toISOString() : null,
  }
}
