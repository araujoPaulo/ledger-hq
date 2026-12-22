// What an import did with each row, and how the issues of a row are worded.
import { useEffect, useId, useRef, useState } from 'react'
import { TriangleAlert } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { ERROR_CODES, type ErrorCode } from '@ledger-hq/domain'
import { translateErrorCode } from '../shell/ErrorMessage'
import { Badge, Callout, Card } from '../ui'
import type { IssueCode, RowIssue } from './rows'
import type { RowOutcome } from './runImport'

export type ItemLabel = 'clients' | 'credentials'
/**
 * What happened to one row of the file. `invalid` is a row the preview refused, which was never sent, with its
 * `issues`; `columns` names the headers the server found invalid in a refused row. It never carries an `input`.
 */
export type ImportOutcome = Omit<RowOutcome, 'status'> & {
  status: RowOutcome['status'] | 'invalid'
  columns?: string[]
  issues?: RowIssue[]
}

const isErrorCode = (code: IssueCode): code is ErrorCode => (ERROR_CODES as readonly string[]).includes(code)

/** One line per issue, each naming its column: the same in the preview and in the result. */
export function RowIssues({ issues }: { issues: RowIssue[] }) {
  const { t } = useTranslation('imports')
  const { t: tError } = useTranslation('errors')

  return issues.map(({ header, code }) => (
    <p key={`${header}:${code}`} className="text-muted">
      {`${header}: ${isErrorCode(code) ? translateErrorCode(tError, code) : t(`issue.${code}`)}`}
    </p>
  ))
}

export type ImportResultProps = {
  /** `null` until an import ends, and again once another file is chosen. */
  outcomes: ImportOutcome[] | null
  itemLabel: ItemLabel
  /** What the user must do next. Shown first, because the list of rows can be long. */
  notice?: string | undefined
}

const NOT_TYPED_IN = ['file', 'button', 'submit', 'reset', 'image', 'checkbox', 'radio', 'range', 'color']

/** Whether the user is in a field, where moving the focus would send the rest of what they type elsewhere. */
function isInField() {
  const active = document.activeElement
  if (active instanceof HTMLInputElement) return !NOT_TYPED_IN.includes(active.type)
  return (
    active instanceof HTMLTextAreaElement ||
    active instanceof HTMLSelectElement ||
    (active instanceof HTMLElement && active.isContentEditable)
  )
}

/**
 * What happened to each row. Rendered by the page, so that it outlives the panel.
 *
 * As outcomes arrive it takes the focus and the screen: the import button may be far below. Its name is the summary
 * and the notice, so a screen reader reads both out once; a live region would repeat them. Only a user who is in a
 * field, such as the master password after the vault locked, is left there, and the live region is used instead.
 */
export function ImportResult({ outcomes, itemLabel, notice }: ImportResultProps) {
  const { t } = useTranslation('imports')
  const { t: tError } = useTranslation('errors')
  const id = useId()
  const resultRef = useRef<HTMLDivElement>(null)

  /** The outcomes that arrived while the user was in a field. */
  const [unfocused, setUnfocused] = useState<ImportOutcome[] | null>(null)

  useEffect(() => {
    if (outcomes === null) return
    if (isInField()) {
      setUnfocused(outcomes)
      return
    }
    resultRef.current?.scrollIntoView({ block: 'start' })
    resultRef.current?.focus({ preventScroll: true })
  }, [outcomes])

  // Always present, so that what appears in it is announced.
  const announce = (text: string) => (
    <p role="status" className="sr-only">
      {text}
    </p>
  )
  if (outcomes === null) return announce('')

  const created = outcomes.filter((outcome) => outcome.status === 'created')
  const notCreated = outcomes.filter((outcome) => outcome.status !== 'created')
  const count = (status: ImportOutcome['status']) => notCreated.filter((outcome) => outcome.status === status).length

  const summary = [
    t(`created.${itemLabel}`, { count: created.length }),
    ...(count('refused') ? [t('refused', { count: count('refused') })] : []),
    ...(count('invalid') ? [t('invalid', { count: count('invalid') })] : []),
    ...(count('unconfirmed') ? [t('unconfirmed', { count: count('unconfirmed') })] : []),
    ...(count('not_imported') ? [t('notImported', { count: count('not_imported') })] : []),
  ].join(' · ')

  /** `undefined` for a row that was simply never sent. */
  function reason({ status, error }: ImportOutcome) {
    if (error) return translateErrorCode(tError, error.code, error.params as Record<string, string>)
    return status === 'refused' ? t('browserError') : undefined
  }

  const row = (outcome: ImportOutcome) => (
    <div className="flex items-center gap-2">
      <span className="shrink-0 text-muted tabular-nums">{t('row', { number: outcome.rowNumber })}</span>
      <span className="min-w-0 flex-1 font-medium break-words">{outcome.title}</span>
      {outcome.status !== 'created' && (
        <Badge tone={outcome.status === 'refused' || outcome.status === 'invalid' ? 'danger' : 'warning'}>
          {t(`status.${outcome.status}`)}
        </Badge>
      )}
    </div>
  )

  return (
    <>
      {announce(unfocused === outcomes ? [summary, notice].filter(Boolean).join('. ') : '')}
      <div
        ref={resultRef}
        role="group"
        aria-labelledby={notice === undefined ? `${id}-summary` : `${id}-summary ${id}-notice`}
        tabIndex={-1}
        className="flex scroll-mt-4 flex-col gap-4 outline-none"
      >
        {notice !== undefined && (
          <Callout tone="warning" icon={TriangleAlert}>
            <span id={`${id}-notice`}>{notice}</span>
          </Callout>
        )}
        <p id={`${id}-summary`} className="text-lg font-semibold">
          {summary}
        </p>

        {notCreated.length > 0 && (
          <>
            <h2 className="text-base font-semibold">{t('notCreatedRows')}</h2>
            <Card padding="none">
              <ul className="divide-y divide-line">
                {notCreated.map((outcome) => (
                  <li key={outcome.rowNumber} className="flex flex-col gap-1.5 px-5 py-3 text-sm">
                    {row(outcome)}
                    {outcome.issues !== undefined && <RowIssues issues={outcome.issues} />}
                    {reason(outcome) !== undefined && <p className="text-muted">{reason(outcome)}</p>}
                    {outcome.columns !== undefined && outcome.columns.length > 0 && (
                      <p className="text-muted">{t('columns', { columns: outcome.columns.join(', ') })}</p>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
            <p className="text-sm text-muted">{t('retryHint')}</p>
          </>
        )}

        {created.length > 0 && (
          <>
            <h2 className="text-base font-semibold">{t('createdRows')}</h2>
            <Card padding="none">
              <ul className="divide-y divide-line">
                {created.map((outcome) => (
                  <li key={outcome.rowNumber} className="px-5 py-3 text-sm">
                    {row(outcome)}
                  </li>
                ))}
              </ul>
            </Card>
          </>
        )}
      </div>
    </>
  )
}
