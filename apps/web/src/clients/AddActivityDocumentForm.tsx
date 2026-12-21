import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ACCEPTED_ATTACHMENT_TYPES, MAX_ATTACHMENT_BYTES } from '@ledger-hq/domain'
import { ErrorMessage } from '../shell/ErrorMessage'
import { Button, Dialog, FilePicker, Input, Select } from '../ui'
import { activityDocumentsKey, addActivityDocument } from './activityDocumentsApi'

type Props = {
  clientId: string
  canAddStart: boolean
  onAdded: () => void
}

type DocKindChoice = 'START' | 'CHANGE'

/** Renders inside `Dialog.Content`: its footer is a `Dialog.Footer` with a `Dialog.Close`. */
export function AddActivityDocumentForm({ clientId, canAddStart, onAdded }: Props) {
  const { t } = useTranslation(['clients', 'common', 'errors'])
  const queryClient = useQueryClient()
  const today = new Date().toISOString().slice(0, 10)

  const [kind, setKind] = useState<DocKindChoice>('CHANGE')
  const [changedOn, setChangedOn] = useState(today)
  const [file, setFile] = useState<File | null>(null)
  const [tooLarge, setTooLarge] = useState(false)
  const [dateError, setDateError] = useState<string | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error('unreachable')
      const input = kind === 'CHANGE' ? { kind: 'CHANGE' as const, changedOn } : { kind: 'START' as const }
      return addActivityDocument(clientId, file, input)
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: activityDocumentsKey(clientId) })
      onAdded()
    },
  })

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        let valid = true

        if (kind === 'CHANGE') {
          if (changedOn === '') {
            setDateError(t('clients:activityDocuments.form.dateRequired'))
            valid = false
          } else if (changedOn > today) {
            setDateError(t('errors:activity_documents.date_in_future'))
            valid = false
          } else {
            setDateError(null)
          }
        } else {
          setDateError(null)
        }

        if (file === null) {
          setFileError(t('clients:activityDocuments.form.fileRequired'))
          valid = false
        } else {
          setFileError(null)
        }

        if (!valid) return
        mutation.mutate()
      }}
    >
      <Select
        label={t('clients:activityDocuments.form.kind')}
        value={kind}
        disabled={mutation.isPending}
        onChange={(event) => {
          setKind(event.target.value as DocKindChoice)
          setDateError(null)
        }}
      >
        <option value="CHANGE">{t('clients:activityDocuments.kind.CHANGE')}</option>
        {canAddStart && <option value="START">{t('clients:activityDocuments.kind.START')}</option>}
      </Select>

      {kind === 'CHANGE' && (
        <Input
          type="date"
          label={t('clients:activityDocuments.form.changedOn')}
          value={changedOn}
          max={today}
          error={dateError ?? undefined}
          disabled={mutation.isPending}
          onChange={(event) => {
            setChangedOn(event.target.value)
            setDateError(null)
          }}
        />
      )}

      <div className="flex flex-col gap-1.5">
        <FilePicker
          accept={ACCEPTED_ATTACHMENT_TYPES.join(',')}
          maxBytes={MAX_ATTACHMENT_BYTES}
          disabled={mutation.isPending}
          onPick={(picked) => {
            setTooLarge(false)
            setFileError(null)
            setFile(picked)
          }}
          onTooLarge={() => {
            setTooLarge(true)
          }}
        >
          {t('clients:activityDocuments.form.file')}
        </FilePicker>
        {file && <p className="break-words text-sm font-medium">{file.name}</p>}
        <p className="text-xs text-muted">{t('clients:activityDocuments.hint')}</p>
        {tooLarge && (
          <p role="alert" className="text-sm text-danger-700">
            {t('errors:attachments.too_large')}
          </p>
        )}
        {fileError && (
          <p role="alert" className="text-sm text-danger-700">
            {fileError}
          </p>
        )}
      </div>

      <ErrorMessage error={mutation.error} />

      <Dialog.Footer>
        <Dialog.Close asChild>
          <Button variant="ghost" disabled={mutation.isPending}>
            {t('common:actions.cancel')}
          </Button>
        </Dialog.Close>
        <Button variant="primary" type="submit" isLoading={mutation.isPending}>
          {t('common:actions.save')}
        </Button>
      </Dialog.Footer>
    </form>
  )
}
