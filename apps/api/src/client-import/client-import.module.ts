import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module.js'
import { ClientsModule } from '../clients/clients.module.js'
import { FiscalProfilesModule } from '../fiscal-profiles/fiscal-profiles.module.js'
import { PrismaService } from '../common/prisma.service.js'
import { ClientImportController } from './client-import.controller.js'
import { ClientImportService } from './client-import.service.js'

@Module({
  imports: [AuthModule, ClientsModule, FiscalProfilesModule],
  controllers: [ClientImportController],
  providers: [ClientImportService, PrismaService],
})
export class ClientImportModule {}
