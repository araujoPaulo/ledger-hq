import type { FileInterceptor } from '@nestjs/platform-express'
import { memoryStorage } from 'multer'
import { MAX_ATTACHMENT_BYTES } from '@ledger-hq/domain'

export const SINGLE_FILE_UPLOAD: NonNullable<Parameters<typeof FileInterceptor>[1]> = {
  // In memory, not on disk: 10 MiB is small, and holding the bytes lets
  // the service sniff and hash them before anything is written.
  storage: memoryStorage(),
  // Busboy's default (latin1) mangles a non-ASCII filename such as
  // "Declaração periódica.pdf" into mojibake before it ever reaches the
  // service; the part header itself carries no charset to detect this
  // from, so it has to be declared here.
  defParamCharset: 'utf8',
  // Multer aborts the stream here; MulterErrorFilter turns that into
  // attachments.too_large rather than a 500.
  limits: { fileSize: MAX_ATTACHMENT_BYTES, files: 1 },
}
