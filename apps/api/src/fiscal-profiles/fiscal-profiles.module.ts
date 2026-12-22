import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module.js'
import { AuditModule } from '../audit/audit.module.js'
import { ClientsModule } from '../clients/clients.module.js'
import { FilesModule } from '../files/files.module.js'
import { PrismaService } from '../common/prisma.service.js'
import { FiscalProfilesController } from './fiscal-profiles.controller.js'
import { FiscalProfilesService } from './fiscal-profiles.service.js'
import { ActivityDocumentsController } from './activity-documents.controller.js'
import { ActivityDocumentsService } from './activity-documents.service.js'

@Module({
  imports: [AuthModule, AuditModule, ClientsModule, FilesModule],
  controllers: [FiscalProfilesController, ActivityDocumentsController],
  providers: [FiscalProfilesService, ActivityDocumentsService, PrismaService],
  exports: [FiscalProfilesService],
})
export class FiscalProfilesModule {}
