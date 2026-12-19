import { useEffect, useId, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { CircleAlert } from 'lucide-react'
import {
  ACCEPTED_ATTACHMENT_TYPES,
  MAX_ATTACHMENT_BYTES,
  activityHistory,
  currentSituation,
} from '@ledger-hq/domain'
import { ErrorMessage } from '../shell/ErrorMessage'
import { formatDate } from '../i18n/format'
import type { SupportedLocale } from '../i18n/format'
import { Button, Callout, Card, DataList, Dialog, FilePicker, Skeleton } from '../ui'
import {
  activityDocumentUrl,
  activityDocumentsKey,
  deleteActivityDocument,
  listActivityDocuments,
  replaceCurrentSituation,
} from './activityDocumentsApi'
import type { ActivityDocument } from './activityDocumentsApi'
import { AddActivityDocumentForm } from './AddActivityDocumentForm'

type Props = {
  clientId: string
  startedAt: string
}

export function ActivityDocumentsCard({ clientId, startedAt }: Props) {
  const { t, i18n } = useTranslation(['clients', 'common', 'errors'])
  const locale = i18n.language as SupportedLocale
  const queryClient = useQueryClient()
  const titleId = useId()
  const currentHeadingId = useId()
  const historyHeadingId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const replaceInputRef = useRef<HTMLInputElement>(null)
  const [tooLarge, setTooLarge] = useState(false)
  const [adding, setAdding] = useState(false)
  const [confirmingKey, setConfirmingKey] = useState<string | null>(null)
  const [pendingFocus, setPendingFocus] = useState<string | null>(null)

  useEffect(() => {
    if (pendingFocus === null) return
    rootRef.current?.querySelector<HTMLElement>(`[data-focus-id="${pendingFocus}"]`)?.focus()
    setPendingFocus(null)
  }, [pendingFocus])

  const queryKey = activityDocumentsKey(clientId)
  const documents = useQuery({
    queryKey,
    queryFn: () => listActivityDocuments(clientId),
  })

  const invalidate = () => queryClient.invalidateQueries({ queryKey })

  const replaceCurrent = useMutation({
    mutationFn: (file: File) => replaceCurrentSituation(clientId, file),
    onSuccess: () => {
      void invalidate()
    },
  })

  const remove = useMutation({
    mutationFn: (id: string) => deleteActivityDocument(clientId, id),
    onSuccess: () => {
      setConfirmingKey(null)
      replaceInputRef.current?.focus()
      void invalidate()
    },
  })

  const askToDelete = (key: string) => {
    remove.reset()
    setConfirmingKey(key)
    setPendingFocus(`cancel-${key}`)
  }

  const cancelDelete = (key: string) => {
    remove.reset()
    setConfirmingKey(null)
    setPendingFocus(`delete-${key}`)
  }

  const list = documents.data ?? []
  const situation = currentSituation(list)
  const history = activityHistory(list)
  const canAddStart = !list.some((doc) => doc.kind === 'START')

  const renderDeleteControls = (doc: ActivityDocument, scope: 'current' | 'history') => {
    const key = `${scope}-${doc.id}`
    return confirmingKey === key ? (
      <>
        <Button
          variant="danger"
          size="sm"
          aria-label={t('clients:activityDocuments.confirmDeleteNamed', { filename: doc.filename })}
          isLoading={remove.isPending}
          onClick={() => remove.mutate(doc.id)}
        >
          {t('clients:activityDocuments.confirmDeleteAction')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          data-focus-id={`cancel-${key}`}
          onClick={() => cancelDelete(key)}
        >
          {t('common:actions.cancel')}
        </Button>
      </>
    ) : (
      <Button
        variant="ghost"
        size="sm"
        data-focus-id={`delete-${key}`}
        aria-label={t('clients:activityDocuments.delete', { filename: doc.filename })}
        onClick={() => askToDelete(key)}
      >
        {t('common:actions.delete')}
      </Button>
    )
  }

  const renderDownloadLink = (doc: ActivityDocument) => (
    <a
      href={activityDocumentUrl(clientId, doc.id)}
      download={doc.filename}
      aria-label={t('clients:activityDocuments.download', { filename: doc.filename })}
      className="break-words font-medium text-accent-700 hover:underline"
    >
      {doc.filename}
    </a>
  )

  return (
    <section aria-labelledby={titleId} className="mt-6">
      <Card>
        <div ref={rootRef} className="flex flex-col gap-4">
          <div className="flex items-center justify-between gap-4">
            <h2 id={titleId} className="text-base font-semibold">
              {t('clients:activityDocuments.title')}
            </h2>
            <Button
              variant="secondary"
              size="sm"
              disabled={documents.isPending || documents.isError}
              onClick={() => setAdding(true)}
            >
              {t('clients:activityDocuments.add')}
            </Button>
          </div>

          <ErrorMessage error={documents.error} />
          <ErrorMessage error={replaceCurrent.error} />
          <ErrorMessage error={remove.error} />
          {tooLarge && (
            <p role="alert" className="text-sm text-danger-700">
              {t('errors:attachments.too_large')}
            </p>
          )}

          {documents.isPending ? (
            <div className="flex flex-col gap-4" aria-busy="true">
              <Skeleton height="2.75rem" />
            </div>
          ) : documents.isError ? null : (
            <>
              <section aria-labelledby={currentHeadingId} className="flex flex-col gap-2">
                <h3 id={currentHeadingId} className="text-sm font-medium text-muted">
                  {t('clients:activityDocuments.current')}
                </h3>

                {situation.state === 'NONE' && (
                  <p className="text-sm text-muted">{t('clients:activityDocuments.none')}</p>
                )}

                {situation.state === 'START' && (
                  <div className="flex flex-col gap-2">
                    <DataList>
                      <DataList.Row
                        wrap
                        label={renderDownloadLink(situation.document)}
                        value={renderDeleteControls(situation.document, 'current')}
                      />
                    </DataList>
                    <p className="text-xs text-muted">{t('clients:activityDocuments.startServesAsCurrent')}</p>
                  </div>
                )}

                {situation.state === 'MISSING' && (
                  <Callout tone="warning" icon={CircleAlert} title={t('clients:activityDocuments.missing')}>
                    {t('clients:activityDocuments.missingHint')}
                  </Callout>
                )}

                {situation.state === 'CURRENT' && (
                  <div className="flex flex-col gap-2">
                    <DataList>
                      <DataList.Row
                        wrap
                        label={renderDownloadLink(situation.document)}
                        value={renderDeleteControls(situation.document, 'current')}
                      />
                    </DataList>
                    {situation.outdatedBy !== null && (
                      <Callout tone="warning" icon={CircleAlert}>
                        {t('clients:activityDocuments.outdated', {
                          date: formatDate(situation.outdatedBy, locale),
                        })}
                      </Callout>
                    )}
                  </div>
                )}

                <div className="flex flex-col gap-1.5">
                  <FilePicker
                    accept={ACCEPTED_ATTACHMENT_TYPES.join(',')}
                    maxBytes={MAX_ATTACHMENT_BYTES}
                    inputRef={replaceInputRef}
                    inputLabel={
                      situation.state === 'CURRENT'
                        ? t('clients:activityDocuments.replaceCurrentNamed')
                        : t('clients:activityDocuments.attachCurrentNamed')
                    }
                    isLoading={replaceCurrent.isPending}
                    onPick={(file) => {
                      setTooLarge(false)
                      replaceCurrent.mutate(file)
                    }}
                    onTooLarge={() => setTooLarge(true)}
                  >
                    {situation.state === 'CURRENT'
                      ? t('clients:activityDocuments.replaceCurrent')
                      : t('clients:activityDocuments.attachCurrent')}
                  </FilePicker>
                  <p className="text-xs text-muted">{t('clients:activityDocuments.hint')}</p>
                </div>
              </section>

              {history.length > 0 && (
                <section aria-labelledby={historyHeadingId} className="flex flex-col gap-2">
                  <h3 id={historyHeadingId} className="text-sm font-medium text-muted">
                    {t('clients:activityDocuments.history')}
                  </h3>
                  <DataList>
                    {history.map((doc) => (
                      <DataList.Row
                        key={doc.id}
                        wrap
                        label={
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <span className="text-xs text-muted tabular-nums">
                              {formatDate(doc.kind === 'START' ? startedAt : (doc.changedOn ?? startedAt), locale)}
                            </span>
                            <span className="text-xs font-medium text-muted">
                              {doc.kind === 'START'
                                ? t('clients:activityDocuments.kind.START')
                                : t('clients:activityDocuments.kind.CHANGE')}
                            </span>
                            {renderDownloadLink(doc)}
                          </div>
                        }
                        value={renderDeleteControls(doc, 'history')}
                      />
                    ))}
                  </DataList>
                </section>
              )}
            </>
          )}
        </div>
      </Card>

      <Dialog open={adding} onOpenChange={setAdding}>
        <Dialog.Content title={t('clients:activityDocuments.form.title')}>
          <AddActivityDocumentForm
            clientId={clientId}
            canAddStart={canAddStart}
            onAdded={() => setAdding(false)}
          />
        </Dialog.Content>
      </Dialog>
    </section>
  )
}
