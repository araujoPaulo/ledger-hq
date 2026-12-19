import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module.js'
import { FilesModule } from '../files/files.module.js'
import { ObligationsModule } from '../obligations/obligations.module.js'
import { PrismaService } from '../common/prisma.service.js'
import { AttachmentsController } from './attachments.controller.js'
import { AttachmentsService } from './attachments.service.js'

@Module({
  imports: [AuthModule, FilesModule, ObligationsModule],
  controllers: [AttachmentsController],
  providers: [AttachmentsService, PrismaService],
})
export class AttachmentsModule {}
