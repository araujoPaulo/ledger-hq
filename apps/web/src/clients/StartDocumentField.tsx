import { useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ACCEPTED_ATTACHMENT_TYPES, MAX_ATTACHMENT_BYTES } from '@ledger-hq/domain'
import { Button, FilePicker } from '../ui'

type Props = {
  file: File | null
  disabled: boolean
  onChange: (file: File | null) => void
}

export function StartDocumentField({ file, disabled, onChange }: Props) {
  const { t } = useTranslation(['clients', 'errors'])
  const labelId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [tooLarge, setTooLarge] = useState(false)

  return (
    <div role="group" aria-labelledby={labelId} className="flex flex-col gap-2">
      <p id={labelId} className="text-sm font-medium text-ink">
        {t('clients:activityDocuments.profile.label')}
      </p>

      {file && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="break-words text-sm font-medium">{file.name}</span>
          <span className="text-xs text-muted">{t('clients:activityDocuments.profile.pending')}</span>
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled}
            aria-label={t('clients:activityDocuments.profile.clearNamed', { filename: file.name })}
            onClick={() => {
              setTooLarge(false)
              onChange(null)
              // Move focus to the file input because the clear button unmounts.
              inputRef.current?.focus()
            }}
          >
            {t('clients:activityDocuments.profile.clear')}
          </Button>
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <FilePicker
          accept={ACCEPTED_ATTACHMENT_TYPES.join(',')}
          maxBytes={MAX_ATTACHMENT_BYTES}
          inputRef={inputRef}
          inputLabel={t('clients:activityDocuments.profile.attachNamed')}
          disabled={disabled}
          onPick={(picked) => {
            setTooLarge(false)
            onChange(picked)
          }}
          onTooLarge={() => setTooLarge(true)}
        >
          {t('clients:activityDocuments.form.file')}
        </FilePicker>
        <p className="text-xs text-muted">{t('clients:activityDocuments.hint')}</p>
        {tooLarge && (
          <p role="alert" className="text-sm text-danger-700">
            {t('errors:attachments.too_large')}
          </p>
        )}
      </div>
    </div>
  )
}
