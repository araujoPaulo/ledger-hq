import type { Response } from 'express'
import { contentDisposition } from './content-disposition.js'

/**
 * Always `attachment`, never `inline`: the page never renders the bytes.
 * `X-Content-Type-Options: nosniff` already rides on every response via
 * helmet() in main.ts, and downloads depend on it.
 */
export function sendDownload(
  response: Response,
  file: { bytes: Buffer; filename: string; contentType: string },
): void {
  response
    .status(200)
    .setHeader('Content-Type', file.contentType)
    .setHeader('Content-Disposition', contentDisposition(file.filename))
    .setHeader('Content-Length', String(file.bytes.length))
    .end(file.bytes)
}
