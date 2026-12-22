import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ImportPanel } from '../import/ImportPanel'
import { ImportResult, type ImportOutcome } from '../import/ImportResult'
import type { SheetRow } from '../import/sheet'
import { PageHeader } from '../ui'
import { importClient, listClients } from './api'
import { buildClientTemplate, CLIENT_SHEET, parseClientRows, type ClientColumn } from './clientImport'

// Fetched directly rather than through the query cache, for the newest list there is. It can still be out of date (the
// service worker answers from its own cache when the network is slow), and then the server refuses the existing NIF.
async function parse(rows: SheetRow<ClientColumn>[]) {
  const existing = await listClients({ includeArchived: true })
  const today = new Date().toISOString().slice(0, 10)
  return parseClientRows(rows, new Set(existing.map((client) => client.taxId)), today)
}

export function ClientImportPage() {
  const { t } = useTranslation('imports')
  const queryClient = useQueryClient()
  const [outcomes, setOutcomes] = useState<ImportOutcome[] | null>(null)

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('clients.title')} description={t('clients.description')} />

      <ImportPanel
        spec={CLIENT_SHEET}
        templateFilename="modelo-clientes.xlsx"
        buildTemplate={buildClientTemplate}
        parse={parse}
        send={importClient}
        itemLabel="clients"
        onStart={() => setOutcomes(null)}
        onFinished={(finished) => {
          setOutcomes(finished)
          void queryClient.invalidateQueries({ queryKey: ['clients'] })
          void queryClient.invalidateQueries({ queryKey: ['alerts'] })
        }}
      />

      <ImportResult outcomes={outcomes} itemLabel="clients" />
    </div>
  )
}
