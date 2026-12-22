import { Injectable } from '@nestjs/common'
import { checkFiscalProfileConsistency } from '@ledger-hq/domain'
import type { ImportClientInput } from '@ledger-hq/domain'
// eslint-disable-next-line @typescript-eslint/consistent-type-imports -- constructor-injected: `emitDecoratorMetadata` needs the real class reference, not a type-only one.
import { PrismaService } from '../common/prisma.service.js'
// eslint-disable-next-line @typescript-eslint/consistent-type-imports -- constructor-injected: `emitDecoratorMetadata` needs the real class reference, not a type-only one.
import { ClientsService } from '../clients/clients.service.js'
// eslint-disable-next-line @typescript-eslint/consistent-type-imports -- constructor-injected: `emitDecoratorMetadata` needs the real class reference, not a type-only one.
import { FiscalProfilesService, validationError } from '../fiscal-profiles/fiscal-profiles.service.js'
import type { Client } from '../generated/prisma/client.js'

@Injectable()
export class ClientImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clients: ClientsService,
    private readonly profiles: FiscalProfilesService,
  ) {}

  /** Creates the client, its profile and the audit event together, or none of them. */
  async import({ client, fiscalProfile }: ImportClientInput): Promise<Client> {
    if (fiscalProfile) {
      const today = new Date().toISOString().slice(0, 10)
      const violations = checkFiscalProfileConsistency(client.kind, fiscalProfile, today)
      if (violations.length > 0) throw validationError(violations, 'fiscalProfile.')
    }

    return this.prisma.$transaction(async (tx) => {
      const created = await this.clients.create(client, tx)
      if (fiscalProfile) await this.profiles.upsert(created.id, fiscalProfile, tx)

      return created
    })
  }
}
