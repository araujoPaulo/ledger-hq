import { Injectable } from '@nestjs/common'
import { CITIZEN_CARD_WARNING_DAYS, citizenCardStatus, isCitizenCardAlertVisible } from '@ledger-hq/domain'
// eslint-disable-next-line @typescript-eslint/consistent-type-imports -- constructor-injected: `emitDecoratorMetadata` needs the real class reference, not a type-only one.
import { PrismaService } from '../common/prisma.service.js'

export type CitizenCardAlert = {
  type: 'CITIZEN_CARD'
  clientId: string
  clientName: string
  email: string | null
  phone: string | null
  expiresOn: string
  status: 'EXPIRING' | 'EXPIRED'
}

/** A union of one for now: `type` is what lets the next kind of alert join it. */
export type Alert = CitizenCardAlert

const isoDate = (date: Date): string => date.toISOString().slice(0, 10)

/** Alerts are computed on every read and never stored, so they cannot drift from the client's data. */
@Injectable()
export class AlertsService {
  constructor(private readonly prisma: PrismaService) {}

  /** `today` is `YYYY-MM-DD`. */
  async list(today: string): Promise<Alert[]> {
    const lastWarningDay = new Date(`${today}T00:00:00Z`)
    lastWarningDay.setUTCDate(lastWarningDay.getUTCDate() + CITIZEN_CARD_WARNING_DAYS)

    const clients = await this.prisma.client.findMany({
      where: { archivedAt: null, citizenCardExpiresOn: { lte: lastWarningDay } },
      // The card number is deliberately not read: an alert has no use for it.
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        citizenCardExpiresOn: true,
        citizenCardNotifiedOn: true,
      },
      orderBy: [{ citizenCardExpiresOn: 'asc' }, { name: 'asc' }],
    })

    return clients.flatMap((client): Alert[] => {
      if (client.citizenCardExpiresOn === null) return []

      const expiresOn = isoDate(client.citizenCardExpiresOn)
      const notifiedOn = client.citizenCardNotifiedOn === null ? null : isoDate(client.citizenCardNotifiedOn)
      const status = citizenCardStatus(expiresOn, today)
      if (status === 'VALID' || !isCitizenCardAlertVisible({ expiresOn, notifiedOn }, today)) return []

      return [
        {
          type: 'CITIZEN_CARD',
          clientId: client.id,
          clientName: client.name,
          email: client.email,
          phone: client.phone,
          expiresOn,
          status,
        },
      ]
    })
  }
}
