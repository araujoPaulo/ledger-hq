import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Injectable } from '@nestjs/common'
// eslint-disable-next-line @typescript-eslint/consistent-type-imports -- constructor-injected: `emitDecoratorMetadata` needs the real class reference, not a type-only one.
import { ConfigService } from '@nestjs/config'

/** Lowercase hex uuid with dashes — the shape `uuidv7()` produces. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * File bytes, and only the bytes. It knows nothing about rows, owners or
 * content types.
 *
 * Every path it produces is `<root>/<ownerId>/<fileId>`, built
 * from two values it has itself checked are uuids. The filename the operator
 * uploaded is never involved: it is an arbitrary string that can traverse
 * (`../../etc/passwd`), collide under case-insensitive or
 * Unicode-normalising filesystems, or exceed `NAME_MAX`.
 */
@Injectable()
export class FileStorageService {
  private readonly root: string

  constructor(config: ConfigService) {
    this.root = config.getOrThrow<string>('ATTACHMENTS_DIR')
    // Synchronous, in the constructor, on purpose: a directory that cannot
    // be created is a misconfigured deployment, and the process should
    // refuse to come up rather than accept an upload it cannot store.
    //
    // Owner-only (0o700): the files stored under here are kept in
    // plaintext, so this directory's permissions are the only barrier left.
    mkdirSync(this.root, { recursive: true, mode: 0o700 })
  }

  pathFor(ownerId: string, fileId: string): string {
    if (!UUID.test(ownerId)) throw new Error(`owner id is not a uuid: ${JSON.stringify(ownerId)}`)
    if (!UUID.test(fileId)) throw new Error(`file id is not a uuid: ${JSON.stringify(fileId)}`)

    return join(this.root, ownerId, fileId)
  }

  /**
   * Atomic against a crash mid-stream: the bytes land on a per-call temporary
   * file and are renamed into place, so a half-written file is never visible
   * under the real name. `rename` within one directory is atomic on every
   * filesystem this runs on.
   *
   * The temporary name carries a random suffix, not just the file id:
   * two concurrent writes for the same id (a doubled submit, a retry) would
   * otherwise share one `.tmp` path and could interleave their bytes before
   * either `rename` fires.
   */
  async write(ownerId: string, fileId: string, bytes: Buffer): Promise<void> {
    const path = this.pathFor(ownerId, fileId)
    // Owner-only (0o700) — see the constructor's note on why.
    await mkdir(join(this.root, ownerId), { recursive: true, mode: 0o700 })

    const temporary = `${path}.${randomUUID()}.tmp`
    // Owner-only (0o600): these files are stored in plaintext.
    await writeFile(temporary, bytes, { mode: 0o600 })
    await rename(temporary, path)
  }

  async read(ownerId: string, fileId: string): Promise<Buffer> {
    return readFile(this.pathFor(ownerId, fileId))
  }

  async exists(ownerId: string, fileId: string): Promise<boolean> {
    try {
      await stat(this.pathFor(ownerId, fileId))
      return true
    } catch {
      return false
    }
  }

  /** Idempotent: the row is deleted first, so the file may already be gone. */
  async remove(ownerId: string, fileId: string): Promise<void> {
    await rm(this.pathFor(ownerId, fileId), { force: true })
  }
}
