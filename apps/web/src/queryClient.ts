import { QueryClient } from '@tanstack/react-query'

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: 1,
        staleTime: 30_000,
        // Offline reads come from the service worker's `api-reads` cache
        // (vite.config.ts), so a query must still make its request when the
        // browser says it is offline. The default, 'online', pauses every
        // query started after an `offline` event without calling fetch at
        // all: a page opened after the network dropped showed nothing even
        // with its data cached. 'offlineFirst' always makes the first
        // attempt and only pauses the retries.
        networkMode: 'offlineFirst',
      },
      mutations: {
        // Writes fail loudly rather than pretending to succeed (the same
        // rule as the NetworkOnly write routes in vite.config.ts). The
        // default, 'online', pauses a write made offline without calling
        // fetch and replays it whenever the network returns, possibly long
        // after the user gave up or re-did it elsewhere. 'always' runs it at
        // once, so it fails with common.offline where the user can see it.
        networkMode: 'always',
      },
    },
  })
}
