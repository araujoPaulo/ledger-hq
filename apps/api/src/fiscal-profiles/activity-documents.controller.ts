import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Res,
  UploadedFile,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common'
import { FileInterceptor } from '@nestjs/platform-express'
import type { Response } from 'express'
import {
  AppError,
  activityDocumentParamsSchema,
  addActivityDocumentSchema,
  clientParamsSchema,
} from '@ledger-hq/domain'
import type {
  ActivityDocumentParams,
  AddActivityDocumentInput,
  ClientParams,
} from '@ledger-hq/domain'
import { ZodValidationPipe } from '../common/zod-validation.pipe.js'
import { SessionGuard } from '../auth/session.guard.js'
import { MulterErrorFilter } from '../files/multer-error.filter.js'
import { sendDownload } from '../files/send-download.js'
import { SINGLE_FILE_UPLOAD } from '../files/single-file-upload.js'
// eslint-disable-next-line @typescript-eslint/consistent-type-imports -- constructor-injected: `emitDecoratorMetadata` needs the real class reference, not a type-only one.
import { ActivityDocumentsService } from './activity-documents.service.js'
import type { ActivityDocumentResponse } from './activity-documents.service.js'

@Controller('clients/:clientId/fiscal-profile/activity-documents')
@UseGuards(SessionGuard)
@UseFilters(MulterErrorFilter)
export class ActivityDocumentsController {
  constructor(private readonly documents: ActivityDocumentsService) {}

  @Get()
  async list(
    @Param(new ZodValidationPipe(clientParamsSchema)) params: ClientParams,
  ): Promise<ActivityDocumentResponse[]> {
    return this.documents.list(params.clientId)
  }

  @Post()
  @UseInterceptors(FileInterceptor('file', SINGLE_FILE_UPLOAD))
  async add(
    @Param(new ZodValidationPipe(clientParamsSchema)) params: ClientParams,
    @Body(new ZodValidationPipe(addActivityDocumentSchema)) body: AddActivityDocumentInput,
    @UploadedFile() file: Express.Multer.File,
  ): Promise<ActivityDocumentResponse> {
    if (!file) throw new AppError('common.validation_failed', {}, 422)

    return this.documents.add(params.clientId, body, file)
  }

  @Put('current')
  @UseInterceptors(FileInterceptor('file', SINGLE_FILE_UPLOAD))
  async replaceCurrent(
    @Param(new ZodValidationPipe(clientParamsSchema)) params: ClientParams,
    @UploadedFile() file: Express.Multer.File,
  ): Promise<ActivityDocumentResponse> {
    if (!file) throw new AppError('common.validation_failed', {}, 422)

    return this.documents.replaceCurrent(params.clientId, file)
  }

  @Get(':id')
  async download(
    @Param(new ZodValidationPipe(activityDocumentParamsSchema)) params: ActivityDocumentParams,
    @Res() response: Response,
  ): Promise<void> {
    const file = await this.documents.download(params.clientId, params.id)

    sendDownload(response, file)
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(
    @Param(new ZodValidationPipe(activityDocumentParamsSchema)) params: ActivityDocumentParams,
  ): Promise<void> {
    await this.documents.remove(params.clientId, params.id)
  }
}
