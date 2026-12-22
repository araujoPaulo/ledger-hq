// Imports credentials from Excel. The file's rows hold plaintext passwords: they live in the panel, inside the unlock
// gate, and leave the browser only as ciphertext. No row goes through `useMutation`, whose cache would keep it.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { Globe, TriangleAlert } from 'lucide-react'
import { encryptCredentialItem, toBase64 } from '@ledger-hq/crypto'
import { listClients } from '../clients/api'
import { ImportPanel } from '../import/ImportPanel'
import { ImportResult, type ImportOutcome } from '../import/ImportResult'
import type { SheetRow } from '../import/sheet'
import { ErrorMessage } from '../shell/ErrorMessage'
import { Button, Callout, Card, EmptyState, PageHeader, Skeleton } from '../ui'
import { createCredential, listPlatforms, syncCredentials } from './api'
import {
  buildCredentialTemplate,
  credentialSheet,
  parseCredentialRows,
  type CredentialColumn,
  type CredentialImport,
} from './credentialImport'
import { syncVault } from './sync'
import { getVaultState, noteActivity } from './vault-session'
import { VaultUnlockGate } from './VaultUnlockGate'

/** Fetches what the rows are checked against directly, so none of it stays in the query cache. */
async function parse(rows: SheetRow<CredentialColumn>[]) {
  const [clients, platforms, credentials] = await Promise.all([
    listClients({ includeArchived: true }),
    listPlatforms(),
    syncCredentials(null),
  ])
  return parseCredentialRows(rows, { clients, platforms, credentials })
}

/** The request comes last: an error thrown after it would report a saved row as refused. */
async function send({ clientId, platformId, label, item }: CredentialImport) {
  const vault = getVaultState()
  if (vault.status !== 'unlocked') throw new Error('vault locked')
  noteActivity()
  const { ciphertext, iv } = await encryptCredentialItem(vault.key, item)
  await createCredential({ clientId, platformId, label, ciphertext: toBase64(ciphertext), iv: toBase64(iv) })
}

// Read live: the panel keeps this function for the whole import.
const isVaultLocked = () => getVaultState().status !== 'unlocked'

export function CredentialImportPage() {
  const { t } = useTranslation('imports')
  const queryClient = useQueryClient()
  // Kept above the gate, which unmounts its children when the vault locks.
  const [outcomes, setOutcomes] = useState<ImportOutcome[] | null>(null)

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('credentials.title')} description={t('credentials.description')} />

      {/* Before the result, whose list of rows can be long. */}
      {outcomes !== null && (
        <Callout tone="warning" icon={TriangleAlert} role="status">
          {t('credentials.deleteFile')}
        </Callout>
      )}
      <ImportResult outcomes={outcomes} itemLabel="credentials" />

      {/* The gate's own heading is an h3. */}
      <h2 className="sr-only">{t('credentials.file')}</h2>
      <VaultUnlockGate>
        <CredentialImport
          onStart={() => setOutcomes(null)}
          onFinished={(finished) => {
            setOutcomes(finished)
            void queryClient.invalidateQueries({ queryKey: ['credentials'] })
            // The credentials are saved whether or not the offline copy can be refreshed now; the next sync catches up.
            syncVault().catch(() => {})
          }}
        />
      </VaultUnlockGate>
    </div>
  )
}

type CredentialImportProps = { onStart: () => void; onFinished: (outcomes: ImportOutcome[]) => void }

function CredentialImport({ onStart, onFinished }: CredentialImportProps) {
  const { t } = useTranslation(['imports', 'vault'])
  const platforms = useQuery({ queryKey: ['platforms'], queryFn: listPlatforms })

  // Data first: a later refresh that fails must not take the panel, and an import, off the page.
  if (platforms.data === undefined) {
    // Offline, the retry waits for the connection, and the query with it.
    if (platforms.isError || platforms.isPaused) return <ErrorMessage error={platforms.failureReason} />
    return (
      <Card aria-busy="true">
        <Skeleton height="2rem" />
      </Card>
    )
  }

  if (platforms.data.length === 0) {
    return (
      <EmptyState
        icon={Globe}
        title={t('vault:platforms.empty')}
        description={t('imports:credentials.platformNeeded')}
        action={
          <Button asChild variant="primary">
            <Link to="/vault/platforms">{t('imports:credentials.platformsLink')}</Link>
          </Button>
        }
      />
    )
  }

  const available = platforms.data
  return (
    <ImportPanel
      spec={credentialSheet(available)}
      templateFilename="modelo-credenciais.xlsx"
      buildTemplate={() => buildCredentialTemplate(available)}
      parse={parse}
      send={send}
      shouldStop={isVaultLocked}
      itemLabel="credentials"
      onStart={onStart}
      onFinished={onFinished}
    />
  )
}
