import { Body, Controller, Post, UseGuards } from '@nestjs/common'
import { importClientSchema } from '@ledger-hq/domain'
import type { ImportClientInput } from '@ledger-hq/domain'
import { ZodValidationPipe } from '../common/zod-validation.pipe.js'
import { SessionGuard } from '../auth/session.guard.js'
import { toClientResponse } from '../clients/client.mapper.js'
import type { ClientResponse } from '../clients/client.mapper.js'
// eslint-disable-next-line @typescript-eslint/consistent-type-imports -- constructor-injected: `emitDecoratorMetadata` needs the real class reference, not a type-only one.
import { ClientImportService } from './client-import.service.js'

@Controller('clients/import')
@UseGuards(SessionGuard)
export class ClientImportController {
  constructor(private readonly imports: ClientImportService) {}

  @Post()
  async import(
    @Body(new ZodValidationPipe(importClientSchema)) body: ImportClientInput,
  ): Promise<ClientResponse> {
    return toClientResponse(await this.imports.import(body))
  }
}
