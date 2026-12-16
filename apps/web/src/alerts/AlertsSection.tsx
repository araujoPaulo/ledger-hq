import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { ErrorMessage } from '../shell/ErrorMessage'
import { formatDate } from '../i18n/format'
import type { SupportedLocale } from '../i18n/format'
import { Badge, Button, Card, DataList } from '../ui'
import { CITIZEN_CARD_TONE } from '../clients/citizenCardTone'
import { listAlerts, markCitizenCardNotified } from './api'
import type { CitizenCardAlert } from './api'

const LINK_CLASS = 'text-accent-700 hover:underline'

/** Owns its mutation, so only the row that was clicked loads or shows an error. */
function CitizenCardAlertRow({ alert }: { alert: CitizenCardAlert }) {
  const { t, i18n } = useTranslation(['alerts', 'clients'])
  const queryClient = useQueryClient()

  const notify = useMutation({
    mutationFn: () => markCitizenCardNotified(alert.clientId),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['alerts'] }),
        queryClient.invalidateQueries({ queryKey: ['client', alert.clientId] }),
      ])
    },
  })

  return (
    <DataList.Row
      wrap
      label={
        <span className="flex min-w-0 flex-col gap-1">
          <span className="flex flex-wrap items-center gap-2">
            <Link to="/clients/$clientId" params={{ clientId: alert.clientId }} className="font-medium">
              {alert.clientName}
            </Link>
            <Badge tone={CITIZEN_CARD_TONE[alert.status]}>{t(`clients:citizenCard.status.${alert.status}`)}</Badge>
          </span>
          <span className="text-muted">
            {t(`alerts:citizenCard.${alert.status}`, {
              date: formatDate(alert.expiresOn, i18n.language as SupportedLocale),
            })}
          </span>
          {(alert.phone !== null || alert.email !== null) && (
            // What the owner needs to tell the client, without opening the client.
            <span className="flex flex-wrap gap-x-4 gap-y-1">
              {alert.phone !== null && (
                <a href={`tel:${alert.phone.replace(/\s/g, '')}`} className={`tabular-nums ${LINK_CLASS}`}>
                  {alert.phone}
                </a>
              )}
              {alert.email !== null && (
                <a href={`mailto:${alert.email}`} className={`break-all ${LINK_CLASS}`}>
                  {alert.email}
                </a>
              )}
            </span>
          )}
          <ErrorMessage error={notify.error} />
        </span>
      }
      value={
        <Button
          variant="secondary"
          size="sm"
          aria-label={t('alerts:notifiedFor', { name: alert.clientName })}
          onClick={() => notify.mutate()}
          isLoading={notify.isPending}
        >
          {t('alerts:notified')}
        </Button>
      }
    />
  )
}

/**
 * General alerts, absent while there are none. It also stays absent while
 * loading: a skeleton would promise a section that usually never comes. A
 * failed load or refresh always shows, so it never reads as "no alerts".
 */
export function AlertsSection() {
  const { t } = useTranslation('alerts')
  const alerts = useQuery({ queryKey: ['alerts'], queryFn: listAlerts })
  const items = alerts.data ?? []

  if (items.length === 0 && !alerts.isError) return null

  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-lg font-semibold">{t('title')}</h2>
      <ErrorMessage error={alerts.error} />
      {items.length > 0 && (
        <Card padding="none" className="px-5">
          <DataList>
            {items.map((alert) => (
              <CitizenCardAlertRow key={`${alert.type}:${alert.clientId}`} alert={alert} />
            ))}
          </DataList>
        </Card>
      )}
    </section>
  )
}
