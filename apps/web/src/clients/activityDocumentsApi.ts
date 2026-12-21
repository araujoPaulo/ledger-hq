import type { ActivityDocumentKind, AddActivityDocumentInput } from '@ledger-hq/domain'
import { apiFetch } from '../api/client'
import { apiUpload } from '../api/upload'

export type ActivityDocument = {
  id: string
  kind: ActivityDocumentKind
  changedOn: string | null
  filename: string
  contentType: string
  sizeBytes: number
  uploadedAt: string
}

export function activityDocumentsKey(clientId: string) {
  return ['activity-documents', clientId] as const
}

function basePath(clientId: string): string {
  return `/clients/${clientId}/fiscal-profile/activity-documents`
}

export function listActivityDocuments(clientId: string): Promise<ActivityDocument[]> {
  return apiFetch<ActivityDocument[]>(basePath(clientId))
}

export function addActivityDocument(
  clientId: string,
  file: File,
  input: AddActivityDocumentInput,
): Promise<ActivityDocument> {
  const fields: Record<string, string> =
    input.kind === 'CHANGE' ? { kind: input.kind, changedOn: input.changedOn } : { kind: input.kind }
  return apiUpload<ActivityDocument>(basePath(clientId), file, { method: 'POST', fields })
}

export function replaceCurrentSituation(clientId: string, file: File): Promise<ActivityDocument> {
  return apiUpload<ActivityDocument>(`${basePath(clientId)}/current`, file, { method: 'PUT' })
}

export function deleteActivityDocument(clientId: string, id: string): Promise<void> {
  return apiFetch<void>(`${basePath(clientId)}/${id}`, { method: 'DELETE' })
}

export function activityDocumentUrl(clientId: string, id: string): string {
  return `/api/v1${basePath(clientId)}/${id}`
}
