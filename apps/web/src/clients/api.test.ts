import { beforeEach, describe, expect, it, vi } from 'vitest'

const apiFetch = vi.hoisted(() => vi.fn())
vi.mock('../api/client', () => ({ apiFetch }))

const { getClient } = await import('./api')

describe('getClient', () => {
  beforeEach(() => {
    apiFetch.mockReset()
  })

  // The service worker can answer with a response cached by the version before
  // the citizen card existed.
  it('reads a response without the citizen card fields as a client without a card', async () => {
    apiFetch.mockResolvedValue({ id: 'c1', name: 'Maria Silva' })

    expect(await getClient('c1')).toEqual({
      id: 'c1',
      name: 'Maria Silva',
      citizenCardNo: null,
      citizenCardExpiresOn: null,
      citizenCardNotifiedOn: null,
    })
    expect(apiFetch).toHaveBeenCalledWith('/clients/c1')
  })

  it('keeps the citizen card the server sent', async () => {
    const card = {
      citizenCardNo: '000000000ZZ4',
      citizenCardExpiresOn: '2026-12-24',
      citizenCardNotifiedOn: '2026-12-16',
    }
    apiFetch.mockResolvedValue({ id: 'c1', ...card })

    expect(await getClient('c1')).toEqual({ id: 'c1', ...card })
  })
})
