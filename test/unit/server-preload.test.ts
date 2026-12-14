import { preload } from '../../src/_internal/utils/server-preload'

describe('server preload', () => {
  it('should return the fetcher response under the serialized key', () => {
    const fetcher = jest.fn(() => 'data')

    expect(preload('/api/user', fetcher)).toEqual({ '/api/user': 'data' })
    expect(fetcher).toHaveBeenCalledWith('/api/user')
  })

  it('should not call the fetcher when the key is falsy', () => {
    const fetcher = jest.fn(() => 'data')

    expect(preload(null as any, fetcher)).toEqual({})
    expect(preload(false as any, fetcher)).toEqual({})
    expect(preload([] as any, fetcher)).toEqual({})
    expect(
      preload(
        (() => {
          throw new Error('dependency not ready')
        }) as any,
        fetcher
      )
    ).toEqual({})
    expect(fetcher).not.toHaveBeenCalled()
  })
})
