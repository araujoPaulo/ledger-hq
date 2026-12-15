import { afterEach, describe, expect, it, vi } from 'vitest'
import { MutationObserver, onlineManager } from '@tanstack/react-query'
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

  // A write made offline must fail where the user can see it. With the
  // default networkMode, 'online', it is paused without calling fetch and
  // then sent by resumePausedMutations() whenever the network comes back —
  // possibly long after the user gave up, re-did it elsewhere, or closed
  // the form, which is exactly what vite.config.ts's NetworkOnly write
  // routes exist to prevent ("Writes fail loudly rather than pretending to
  // succeed").
  it('fails a write made offline instead of queueing it for later', async () => {
    const queryClient = createQueryClient()
    queryClient.mount()
    const mutationFn = vi.fn().mockRejectedValue(new Error('Failed to fetch'))
    const observer = new MutationObserver(queryClient, { mutationFn })

    onlineManager.setOnline(false)
    const outcome = await Promise.race([
      observer.mutate(undefined).then(
        () => 'succeeded',
        () => 'failed',
      ),
      new Promise((resolve) => setTimeout(() => resolve('paused'), 200)),
    ])

    expect(outcome).toBe('failed')
    expect(mutationFn).toHaveBeenCalledTimes(1)

    // Coming back online must not replay it.
    onlineManager.setOnline(true)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(mutationFn).toHaveBeenCalledTimes(1)

    queryClient.unmount()
  })
})
