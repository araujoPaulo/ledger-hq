import { afterEach, describe, expect, it, vi } from 'vitest'
import { onlineManager } from '@tanstack/react-query'
import { createQueryClient } from './queryClient'

describe('createQueryClient', () => {
  afterEach(() => {
    onlineManager.setOnline(true)
  })

  // Offline reads are served by the service worker's `api-reads` cache
  // (vite.config.ts), which only answers requests that are actually made.
  // A query that pauses itself because the browser reported `offline` never
  // reaches the service worker, so a page first opened after the network
  // dropped showed nothing, even with its data sitting in the cache.
  it('still runs a query after the browser has gone offline', async () => {
    const queryClient = createQueryClient()
    const queryFn = vi.fn().mockResolvedValue('from the service worker cache')

    onlineManager.setOnline(false)
    const result = await Promise.race([
      queryClient.fetchQuery({ queryKey: ['offline-read'], queryFn }),
      new Promise((resolve) => setTimeout(() => resolve('paused'), 200)),
    ])

    expect(queryFn).toHaveBeenCalledTimes(1)
    expect(result).toBe('from the service worker cache')
  })
})
