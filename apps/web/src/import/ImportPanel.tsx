// The steps every import page shares: download the template, choose the file, check the preview, send the rows.
// An `input` is never rendered: for credentials it holds a password.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useBlocker } from '@tanstack/react-router'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { Download, TriangleAlert } from 'lucide-react'
import { ApiError } from '../api/client'
import { ErrorMessage } from '../shell/ErrorMessage'
import { useOnlineStatus } from '../shell/useOnlineStatus'
import { Badge, Button, Callout, Card, FilePicker } from '../ui'
import { RowIssues, type ImportOutcome, type ItemLabel } from './ImportResult'
import type { ImportRow } from './rows'
import { type RowOutcome, runImport } from './runImport'
import { MAX_IMPORT_BYTES, MAX_IMPORT_ROWS, readSheet, type FileProblem, type SheetRow, type SheetSpec } from './sheet'
import { downloadBlob } from './template'

export type ImportPanelProps<K extends string, T> = {
  spec: SheetSpec<K>
  templateFilename: string
  buildTemplate: () => Promise<Blob>
  parse: (rows: SheetRow<K>[]) => Promise<ImportRow<T>[]> // fetches what it needs, fresh
  send: (input: T) => Promise<unknown>
  shouldStop?: () => boolean
  itemLabel: ItemLabel // picks the counted texts
  /** A file was chosen, so the result of the previous one is out of date. */
  onStart?: () => void
  /** Also called when the panel was unmounted during the import. */
  onFinished: (outcomes: ImportOutcome[]) => void
}

type View<T> =
  | { kind: 'preview'; fileName: string; rows: ImportRow<T>[]; unknownHeaders: string[] }
  | { kind: 'problem'; problem: FileProblem | { code: 'too_large' } }
  | { kind: 'failed'; error: unknown }
  | null

function withColumns<K extends string>(outcome: RowOutcome, spec: SheetSpec<K>): ImportOutcome {
  if (outcome.error?.code !== 'common.validation_failed') return outcome
  const issues = (outcome.error.params.issues ?? []) as { path: string }[]
  // The API names a field by its path in the request body; its last segment is the column's key.
  const columns = issues.map(({ path }) => {
    const key = path.slice(path.lastIndexOf('.') + 1)
    return spec.columns.find((column) => column.key === key)?.header ?? key
  })
  // One column can have several issues.
  return { ...outcome, columns: [...new Set(columns)].filter((column) => column !== '') }
}

export function ImportPanel<K extends string, T>(props: ImportPanelProps<K, T>) {
  const { spec, itemLabel } = props
  const { t } = useTranslation('imports')
  const online = useOnlineStatus()
  const [view, setView] = useState<View<T>>(null)
  const [reading, setReading] = useState(false)
  const [building, setBuilding] = useState(false)
  const [templateFailed, setTemplateFailed] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  // A ref, so a second click before the next render finds it set.
  const running = useRef(false)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useBlocker({
    shouldBlockFn: () => running.current && !window.confirm(t('leave')),
    enableBeforeUnload: () => running.current,
  })

  async function download() {
    setTemplateFailed(false)
    setBuilding(true)
    try {
      downloadBlob(await props.buildTemplate(), props.templateFilename)
    } catch {
      if (mounted.current) setTemplateFailed(true)
    }
    if (mounted.current) setBuilding(false)
  }

  async function read(file: File) {
    props.onStart?.()
    setView(null)
    setReading(true)
    let next: View<T>
    try {
      const result = await readSheet(await file.arrayBuffer(), spec)
      next = result.ok
        ? {
            kind: 'preview',
            fileName: file.name,
            rows: await props.parse(result.rows),
            unknownHeaders: result.unknownHeaders,
          }
        : { kind: 'problem', problem: result.problem }
    } catch (error) {
      next = { kind: 'failed', error }
    }
    if (!mounted.current) return
    setView(next)
    setReading(false)
  }

  async function send(rows: ImportRow<T>[]) {
    if (running.current) return
    running.current = true
    const total = rows.filter((row) => row.input !== null).length
    const sent: ImportOutcome[] = []
    setProgress({ done: 0, total })
    await runImport(rows, props.send, {
      onOutcome: (outcome) => {
        sent.push(withColumns(outcome, spec))
        if (mounted.current) setProgress({ done: sent.length, total })
      },
      // Once the panel is gone (the page was left, or the vault locked), nothing more is sent.
      shouldStop: () => !mounted.current || (props.shouldStop?.() ?? false),
    })
    running.current = false
    if (mounted.current) {
      // The parsed rows are dropped as soon as the import ends.
      setView(null)
      setProgress(null)
    }
    const invalid: ImportOutcome[] = rows
      .filter((row) => row.input === null)
      .map(({ rowNumber, title, issues }) => ({ rowNumber, title, status: 'invalid', issues }))
    props.onFinished([...sent, ...invalid].sort((a, b) => a.rowNumber - b.rowNumber))
  }

  // The running count is left out: announcing every row would drown everything else.
  function announcement() {
    if (reading) return t('reading')
    if (progress) return t(`importing.${itemLabel}`, { count: progress.total })
    return view?.kind === 'preview' ? summaryOf(t, view.fileName, view.rows) : ''
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-4">
        <Button
          size="sm"
          disabled={!online || progress !== null}
          isLoading={building}
          onClick={() => void download()}
        >
          {!building && <Download aria-hidden="true" className="h-3.5 w-3.5" />}
          {t('download')}
        </Button>
        <FilePicker
          accept=".xlsx"
          maxBytes={MAX_IMPORT_BYTES}
          isLoading={reading}
          disabled={!online || progress !== null}
          onPick={(file) => void read(file)}
          onTooLarge={() => {
            props.onStart?.()
            setView({ kind: 'problem', problem: { code: 'too_large' } })
          }}
        >
          {t('choose')}
        </FilePicker>
      </div>

      {templateFailed && <Alert>{t('failed.template')}</Alert>}
      {view?.kind === 'problem' && (
        <Alert>{t(`fileProblem.${view.problem.code}`, { ...view.problem, max: MAX_IMPORT_ROWS })}</Alert>
      )}
      {view?.kind === 'failed' &&
        (view.error instanceof ApiError ? <ErrorMessage error={view.error} /> : <Alert>{t('failed.file')}</Alert>)}

      {/* Always present, so that what appears in it is announced. */}
      <p role="status" className={reading ? 'text-sm text-muted' : 'sr-only'}>
        {announcement()}
      </p>

      {view?.kind === 'preview' && (
        <Preview {...view}>
          {(valid) => (
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-end">
              {progress && (
                <p className="text-sm text-muted tabular-nums">
                  {t(`progress.${itemLabel}`, { count: progress.total, done: progress.done })}
                </p>
              )}
              <Button
                variant="primary"
                className="w-full sm:w-auto"
                disabled={!online || valid === 0}
                isLoading={progress !== null}
                onClick={() => void send(view.rows)}
              >
                {t(`button.${itemLabel}`, { count: valid })}
              </Button>
            </div>
          )}
        </Preview>
      )}
    </div>
  )
}

function Alert({ children }: { children: string }) {
  return (
    <p role="alert" className="text-sm text-danger-700">
      {children}
    </p>
  )
}

/** The preview's heading, which is also announced. */
function summaryOf(t: TFunction<'imports'>, file: string, rows: ImportRow<unknown>[]) {
  const errors = rows.filter((row) => row.issues.length > 0).length
  return t('summary', {
    file,
    ready: t('ready', { count: rows.length - errors }),
    errors: t('withErrors', { count: errors }),
  })
}

function Preview<T>({
  fileName,
  rows,
  unknownHeaders,
  children,
}: {
  fileName: string
  rows: ImportRow<T>[]
  unknownHeaders: string[]
  children: (valid: number) => ReactNode
}) {
  const { t } = useTranslation('imports')
  const withErrors = rows.filter((row) => row.issues.length > 0)
  const warned = rows.filter((row) => row.issues.length === 0 && row.warnings.length > 0)
  const valid = rows.length - withErrors.length
  const unlisted = valid - warned.length
  const warningCounts = new Map<'past_obligations' | 'value_was_number', number>()
  // Counts rows, not warnings: one row can have the same warning in several columns.
  for (const code of warned.flatMap((row) => [...new Set(row.warnings.map((warning) => warning.code))])) {
    if (code === 'past_obligations' || code === 'value_was_number') {
      warningCounts.set(code, (warningCounts.get(code) ?? 0) + 1)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-lg font-semibold break-words">
        {summaryOf(t, fileName, rows)}
      </h2>

      {unknownHeaders.length > 0 && (
        <Callout>{t('ignoredColumns', { columns: unknownHeaders.join(', ') })}</Callout>
      )}
      {[...warningCounts].map(([code, count]) => (
        <Callout key={code} tone="warning" icon={TriangleAlert}>
          {t(`warningSummary.${code}.rows`, { count })}
        </Callout>
      ))}

      {withErrors.length + warned.length > 0 && (
        <Card padding="none">
          <ul className="divide-y divide-line">
            {[...withErrors, ...warned].map((row) => {
              const failed = row.issues.length > 0
              return (
                <li key={row.rowNumber} className="flex flex-col gap-1.5 px-5 py-3 text-sm">
                  <div className="flex items-center gap-2">
                    <span className="shrink-0 text-muted tabular-nums">{t('row', { number: row.rowNumber })}</span>
                    <span className="min-w-0 flex-1 font-medium break-words">{row.title}</span>
                    <Badge tone={failed ? 'danger' : 'warning'}>{t(failed ? 'error' : 'warning')}</Badge>
                  </div>
                  <RowIssues issues={[...row.issues, ...row.warnings]} />
                </li>
              )
            })}
          </ul>
        </Card>
      )}
      {unlisted > 0 && <p className="text-sm text-muted">{t('readyUnlisted', { count: unlisted })}</p>}

      {children(valid)}
    </div>
  )
}
