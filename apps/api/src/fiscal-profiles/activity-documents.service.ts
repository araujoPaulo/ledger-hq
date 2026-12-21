import { createHash } from 'node:crypto'
import { Injectable, Logger } from '@nestjs/common'
import { AppError } from '@ledger-hq/domain'
import type { ActivityDocumentKind, AddActivityDocumentInput } from '@ledger-hq/domain'
import { uuidv7 } from 'uuidv7'
// eslint-disable-next-line @typescript-eslint/consistent-type-imports -- constructor-injected: `emitDecoratorMetadata` needs the real class reference, not a type-only one.
import { PrismaService } from '../common/prisma.service.js'
// eslint-disable-next-line @typescript-eslint/consistent-type-imports -- constructor-injected: `emitDecoratorMetadata` needs the real class reference, not a type-only one.
import { FileStorageService } from '../files/file-storage.service.js'
import { assertAcceptable } from '../files/accepted-file.js'
// eslint-disable-next-line @typescript-eslint/consistent-type-imports -- constructor-injected: `emitDecoratorMetadata` needs the real class reference, not a type-only one.
import { AuditService } from '../audit/audit.service.js'
import type { ActivityDocument, FiscalProfile, Prisma } from '../generated/prisma/client.js'

export type UploadedBytes = {
  originalname: string
  mimetype: string
  buffer: Buffer
}

export type ActivityDocumentResponse = {
  id: string
  kind: ActivityDocumentKind
  changedOn: string | null
  filename: string
  contentType: string
  sizeBytes: number
  uploadedAt: string
}

/** `sha256` stays off the wire: it exists for restore reconciliation. */
function toResponse(row: ActivityDocument): ActivityDocumentResponse {
  return {
    id: row.id,
    kind: row.kind,
    changedOn: row.changedOn ? row.changedOn.toISOString().slice(0, 10) : null,
    filename: row.filename,
    contentType: row.contentType,
    sizeBytes: row.sizeBytes,
    uploadedAt: row.uploadedAt.toISOString(),
  }
}

@Injectable()
export class ActivityDocumentsService {
  private readonly logger = new Logger(ActivityDocumentsService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: FileStorageService,
    private readonly audit: AuditService,
  ) {}

  async list(clientId: string): Promise<ActivityDocumentResponse[]> {
    const profile = await this.findProfile(clientId)
    const rows = await this.prisma.activityDocument.findMany({
      where: { clientId: profile.clientId },
      orderBy: { uploadedAt: 'asc' },
    })

    return rows.map(toResponse)
  }

  async add(
    clientId: string,
    input: AddActivityDocumentInput,
    file: UploadedBytes,
  ): Promise<ActivityDocumentResponse> {
    const profile = await this.findProfile(clientId)
    const ownerId = profile.clientId

    const contentType = assertAcceptable(file.mimetype, file.buffer)
    const today = new Date().toISOString().slice(0, 10)
    if (input.kind === 'CHANGE' && input.changedOn > today) {
      throw new AppError('activity_documents.date_in_future', {}, 422)
    }

    const id = uuidv7()
    await this.storage.write(ownerId, id, file.buffer)

    let row: ActivityDocument
    try {
      row = await this.prisma.$transaction(async (tx) => {
        await this.lockProfile(tx, ownerId)

        if (input.kind === 'START') {
          const existing = await tx.activityDocument.findFirst({
            where: { clientId: ownerId, kind: 'START' },
          })
          if (existing) {
            throw new AppError('activity_documents.start_exists', {}, 409)
          }
        }

        return tx.activityDocument.create({
          data: {
            id,
            clientId: ownerId,
            kind: input.kind,
            changedOn: input.kind === 'CHANGE' ? new Date(`${input.changedOn}T00:00:00Z`) : null,
            filename: file.originalname,
            contentType,
            sizeBytes: file.buffer.length,
            sha256: createHash('sha256').update(file.buffer).digest('hex'),
          },
        })
      })
    } catch (error) {
      await this.removeQuietly(ownerId, id, 'failed add cleanup')
      throw error
    }

    await this.audit.record({
      entityType: 'FiscalProfile',
      entityId: ownerId,
      action: 'activity_document.added',
      metadata: { kind: row.kind, filename: row.filename },
    })

    return toResponse(row)
  }

  async replaceCurrent(clientId: string, file: UploadedBytes): Promise<ActivityDocumentResponse> {
    const profile = await this.findProfile(clientId)
    const ownerId = profile.clientId

    const contentType = assertAcceptable(file.mimetype, file.buffer)
    const id = uuidv7()
    await this.storage.write(ownerId, id, file.buffer)

    let swapped: { previous: ActivityDocument | null; created: ActivityDocument }
    try {
      swapped = await this.prisma.$transaction(async (tx) => {
        await this.lockProfile(tx, ownerId)

        const existing = await tx.activityDocument.findFirst({
          where: { clientId: ownerId, kind: 'CURRENT' },
        })
        if (existing) {
          await tx.activityDocument.delete({ where: { id: existing.id } })
        }

        const created = await tx.activityDocument.create({
          data: {
            id,
            clientId: ownerId,
            kind: 'CURRENT',
            changedOn: null,
            filename: file.originalname,
            contentType,
            sizeBytes: file.buffer.length,
            sha256: createHash('sha256').update(file.buffer).digest('hex'),
          },
        })

        return { previous: existing, created }
      })
    } catch (error) {
      // The old row and file are untouched; only the new file is ours to drop.
      await this.removeQuietly(ownerId, id, 'failed replacement cleanup')
      throw error
    }
    const { previous, created: row } = swapped

    if (previous) {
      await this.removeQuietly(ownerId, previous.id, 'replaced current situation cleanup')
    }

    await this.audit.record({
      entityType: 'FiscalProfile',
      entityId: ownerId,
      action: 'activity_document.replaced',
      metadata: { kind: 'CURRENT', filename: row.filename, previousFilename: previous?.filename ?? null },
    })

    return toResponse(row)
  }

  async download(
    clientId: string,
    id: string,
  ): Promise<{ bytes: Buffer; filename: string; contentType: string }> {
    const profile = await this.findProfile(clientId)
    const ownerId = profile.clientId
    const row = await this.findRow(ownerId, id)

    if (!(await this.storage.exists(ownerId, row.id))) {
      throw new AppError('attachments.file_missing', { attachmentId: row.id }, 410)
    }

    return {
      bytes: await this.storage.read(ownerId, row.id),
      filename: row.filename,
      contentType: row.contentType,
    }
  }

  async remove(clientId: string, id: string): Promise<void> {
    const profile = await this.findProfile(clientId)
    const ownerId = profile.clientId

    // Under the profile lock, a second delete or a replacement running at the
    // same time sees the row already gone and answers 404, never a 500.
    const row = await this.prisma.$transaction(async (tx) => {
      await this.lockProfile(tx, ownerId)
      const found = await tx.activityDocument.findFirst({ where: { id, clientId: ownerId } })
      if (!found) throw new AppError('common.not_found', {}, 404)
      await tx.activityDocument.deleteMany({ where: { id: found.id, clientId: ownerId } })

      return found
    })
    await this.removeQuietly(ownerId, row.id, 'deleted document cleanup')

    await this.audit.record({
      entityType: 'FiscalProfile',
      entityId: ownerId,
      action: 'activity_document.deleted',
      metadata: { kind: row.kind, filename: row.filename },
    })
  }

  /** Serialises every write to one profile's documents. */
  private async lockProfile(tx: Prisma.TransactionClient, ownerId: string): Promise<void> {
    await tx.$queryRaw`SELECT 1 FROM "FiscalProfile" WHERE "clientId" = ${ownerId}::uuid FOR UPDATE`
  }

  private async findProfile(clientId: string): Promise<FiscalProfile> {
    const profile = await this.prisma.fiscalProfile.findUnique({ where: { clientId } })
    if (!profile) throw new AppError('common.not_found', {}, 404)

    return profile
  }

  private async findRow(clientId: string, id: string): Promise<ActivityDocument> {
    const row = await this.prisma.activityDocument.findFirst({ where: { id, clientId } })
    if (!row) throw new AppError('common.not_found', {}, 404)

    return row
  }

  private async removeQuietly(ownerId: string, fileId: string, context: string): Promise<void> {
    try {
      await this.storage.remove(ownerId, fileId)
    } catch (error) {
      this.logger.error(
        `Failed to remove activity document file ${ownerId}/${fileId} (${context}): ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
}
