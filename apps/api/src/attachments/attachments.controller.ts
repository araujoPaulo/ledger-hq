import { Controller, Delete, Get, HttpCode, Param, Post, Res, UploadedFile, UseFilters, UseGuards, UseInterceptors } from '@nestjs/common'
import { FileInterceptor } from '@nestjs/platform-express'
import type { Response } from 'express'
import { AppError, attachmentParamsSchema, obligationParamsSchema } from '@ledger-hq/domain'
import type { AttachmentParams, ObligationParams } from '@ledger-hq/domain'
import { ZodValidationPipe } from '../common/zod-validation.pipe.js'
import { SessionGuard } from '../auth/session.guard.js'
import { MulterErrorFilter } from '../files/multer-error.filter.js'
import { sendDownload } from '../files/send-download.js'
import { SINGLE_FILE_UPLOAD } from '../files/single-file-upload.js'
// eslint-disable-next-line @typescript-eslint/consistent-type-imports -- constructor-injected: `emitDecoratorMetadata` needs the real class reference, not a type-only one.
import { AttachmentsService } from './attachments.service.js'
import type { AttachmentResponse } from './attachments.service.js'

@Controller('obligations/:obligationId/attachments')
@UseGuards(SessionGuard)
@UseFilters(MulterErrorFilter)
export class AttachmentsController {
  constructor(private readonly attachments: AttachmentsService) {}

  @Post()
  @UseInterceptors(FileInterceptor('file', SINGLE_FILE_UPLOAD))
  async upload(
    @Param(new ZodValidationPipe(obligationParamsSchema)) params: ObligationParams,
    @UploadedFile() file: Express.Multer.File,
  ): Promise<AttachmentResponse> {
    // Multer leaves `file` undefined when the part named "file" is missing,
    // or the body isn't multipart at all — neither of which is a
    // `MulterError`, so `MulterErrorFilter` never sees it. Reject here,
    // first, rather than let `attachments.service`'s `file.mimetype` throw a
    // bare TypeError that the global filter can only render as
    // `common.internal_error` (ADR 0004 wants a code, not a 500).
    if (!file) throw new AppError('common.validation_failed', {}, 422)

    return this.attachments.upload(params.obligationId, file)
  }

  @Get()
  async list(
    @Param(new ZodValidationPipe(obligationParamsSchema)) params: ObligationParams,
  ): Promise<AttachmentResponse[]> {
    return this.attachments.list(params.obligationId)
  }

  @Get(':id')
  async download(
    @Param(new ZodValidationPipe(attachmentParamsSchema)) params: AttachmentParams,
    @Res() response: Response,
  ): Promise<void> {
    const file = await this.attachments.download(params.obligationId, params.id)

    sendDownload(response, file)
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param(new ZodValidationPipe(attachmentParamsSchema)) params: AttachmentParams): Promise<void> {
    await this.attachments.remove(params.obligationId, params.id)
  }
}
