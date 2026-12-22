import { z } from 'zod'
import { createClientSchema } from './client'
import { fiscalProfileInputSchema } from './fiscal-profile'

/** One imported row: a new client and, when the row has one, its fiscal profile. */
export const importClientSchema = z
  .object({
    client: createClientSchema,
    fiscalProfile: fiscalProfileInputSchema.nullable(),
  })
  .strict()

export type ImportClientInput = z.infer<typeof importClientSchema>
