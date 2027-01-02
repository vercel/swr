import { StrictMode, Suspense, act, useLayoutEffect, useState } from 'react'
import { fireEvent, screen } from '@testing-library/react'
import useSWR from 'swr'
import useSWRInfinite, { unstable_serialize } from 'swr/infinite'
import { createKey, renderWithConfig } from './utils'

const mountOptions = {
  revalidateOnMount: true,
  revalidateFirstPage: false,
  dedupingInterval: 0
}

function WarmPage({ pageKey }: { pageKey: string }) {
  const { data } = useSWR(pageKey, async () => 'cached page')
  return <div>{data}</div>
}

describe('useSWRInfinite mount revalidation', () => {
  beforeEach(() => jest.useFakeTimers({ now: 0 }))
  afterEach(() => jest.useRealTimers())

  it('refreshes both cached pages with the latest fetcher after a layout rerender', async () => {
    const key = createKey()
    const getKey = (index: number) => [key, index] as const
    const fetcher = jest.fn(
      async ([, index]: ReturnType<typeof getKey>, ready: boolean) =>
        `${index}:${ready}`
    )

    function Pages() {
      const [ready, setReady] = useState(false)
      useLayoutEffect(() => setReady(true), [])
      const { data } = useSWRInfinite(getKey, arg => fetcher(arg, ready), {
        ...mountOptions,
        initialSize: 2
      })
      return <div>{data?.join(', ')}</div>
    }

    const { rerender } = renderWithConfig(<Pages />)
    await act(async () => {})
    screen.getByText('0:false, 1:false')
    await act(() => jest.advanceTimersByTimeAsync(1))
    fetcher.mockClear()

    rerender(<Pages key="remount" />)
    screen.getByText('0:false, 1:false')
    expect(fetcher).not.toHaveBeenCalled()

    await act(() => jest.advanceTimersByTimeAsync(32))
    expect(fetcher.mock.calls).toEqual([
      [getKey(0), true],
      [getKey(1), true]
    ])
    screen.getByText('0:true, 1:true')
  })

  it('uses the regular page policy on reconnect after refreshing equal data', async () => {
    const key = createKey()
    const fetcher = jest.fn(async () => 'page')
    const onSuccess = jest.fn()

    function Pages() {
      const { data } = useSWRInfinite(() => key, fetcher, {
        ...mountOptions,
        onSuccess
      })
      return <div>{data?.[0]}</div>
    }

    const { rerender } = renderWithConfig(<Pages />)
    await act(async () => {})
    await act(() => jest.advanceTimersByTimeAsync(1))
    rerender(<Pages key="remount" />)
    await act(() => jest.advanceTimersByTimeAsync(32))
    expect(fetcher).toHaveBeenCalledTimes(2)

    await act(async () => {
      window.dispatchEvent(new Event('online'))
      await jest.runOnlyPendingTimersAsync()
    })
    expect(onSuccess).toHaveBeenCalledTimes(3)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it.each(['resize', 'select pages', 'enable fetcher'] as const)(
    'refreshes cached pages when a layout effect runs first to %s',
    async action => {
      const key = createKey()
      const fetcher = jest
        .fn(async () => 'fresh page')
        .mockResolvedValueOnce('cached page')

      function Pages({ update = false }) {
        const [enabled, setEnabled] = useState(
          !update || action !== 'enable fetcher'
        )
        const { data, mutate, setSize } = useSWRInfinite(
          () => key,
          enabled ? fetcher : null,
          {
            ...mountOptions,
            dedupingInterval: action === 'resize' ? 100 : 0
          }
        )
        useLayoutEffect(() => {
          if (!update) return
          if (action === 'select pages') {
            void mutate(['cached page'], { revalidate: () => false })
          } else if (action === 'resize' || !enabled) {
            void setSize(1)
            if (!enabled) setEnabled(true)
          }
        }, [enabled, mutate, setSize, update])
        return <div>{data?.[0]}</div>
      }

      const { rerender } = renderWithConfig(<Pages />)
      await act(async () => {})
      await act(() => jest.advanceTimersByTimeAsync(100))
      screen.getByText('cached page')
      rerender(<Pages key="remount" update />)
      await act(() => jest.advanceTimersByTimeAsync(32))
      expect(fetcher.mock.calls).toEqual([[key], [key]])
      screen.getByText('fresh page')
    }
  )

  it.each([
    'StrictMode replay',
    'replacement before rejection',
    'replacement after rejection'
  ] as const)(
    "uses the current subscriber's page policy on retry after %s",
    async lifecycle => {
      const key = createKey()
      let rejectRequest!: (error: Error) => void
      const pendingRequest = new Promise<string>((_, reject) => {
        rejectRequest = reject
      })
      const fetcher = jest
        .fn(async (_key: string) => 'fresh page')
        .mockReturnValueOnce(pendingRequest)
      let retry: (() => void) | undefined
      const onSuccess = jest.fn()

      function Pages({ active = true }) {
        const { data } = useSWRInfinite(() => key, fetcher, {
          ...mountOptions,
          revalidateOnMount: active,
          onErrorRetry: (_error, _key, _config, revalidate, options) => {
            retry = () => revalidate(options)
          },
          onSuccess
        })
        return <div>{data?.[0]}</div>
      }

      const { rerender } = renderWithConfig(<WarmPage pageKey={key} />)
      await act(async () => {})
      screen.getByText('cached page')
      const sameSubscriber = lifecycle === 'StrictMode replay'
      rerender(
        sameSubscriber ? (
          <StrictMode>
            <Pages />
          </StrictMode>
        ) : (
          <Pages />
        )
      )
      expect(fetcher.mock.calls).toEqual([[key]])

      const replacement = <Pages key="replacement" active={false} />
      if (lifecycle === 'replacement before rejection') rerender(replacement)
      await act(async () => rejectRequest(new Error('offline')))
      if (lifecycle === 'replacement after rejection') rerender(replacement)
      expect(retry).toBeDefined()
      await act(async () => retry?.())

      expect(fetcher.mock.calls).toEqual(
        sameSubscriber ? [[key], [key]] : [[key]]
      )
      expect(onSuccess).toHaveBeenCalledTimes(1)
      screen.getByText(sameSubscriber ? 'fresh page' : 'cached page')
    }
  )

  it('keeps the queued refresh when a poll joins an earlier peer request', async () => {
    const key = createKey()
    const getKey = () => key
    let resolvePeer!: (data: string[]) => void
    const pendingPeer = new Promise<string[]>(resolve => {
      resolvePeer = resolve
    })
    const fetcher = jest
      .fn(async (_key: string) => 'fresh page')
      .mockResolvedValueOnce('cached page')
    const isPaused = jest.fn(() => false)
    let polling = true

    function Peer() {
      const { mutate } = useSWR(unstable_serialize(getKey), () => pendingPeer, {
        revalidateOnMount: false,
        dedupingInterval: 0
      })
      return <button onClick={() => mutate()}>Refresh peer</button>
    }

    function Pages({ poll }: { poll: boolean }) {
      const { data } = useSWRInfinite(getKey, fetcher, {
        ...mountOptions,
        isPaused,
        refreshWhenHidden: true,
        refreshInterval: () => (poll && polling ? 5 : 0)
      })
      return <div>{data?.[0]}</div>
    }

    const view = (remount: boolean) => (
      <>
        <Peer />
        <Pages key={String(remount)} poll={remount} />
      </>
    )
    const { rerender } = renderWithConfig(view(false))
    await act(async () => {})
    await act(() => jest.advanceTimersByTimeAsync(1))
    rerender(view(true))
    fireEvent.click(screen.getByText('Refresh peer'))
    isPaused.mockClear()
    await act(() => jest.advanceTimersByTimeAsync(5))
    expect(isPaused).toHaveBeenCalled()
    expect(fetcher.mock.calls).toEqual([[key]])

    polling = false
    await act(async () => resolvePeer(['cached page']))
    await act(() => jest.advanceTimersByTimeAsync(32))
    expect(fetcher.mock.calls).toEqual([[key], [key]])
    screen.getByText('fresh page')
  })

  it('refreshes an already cached page if the first aggregate request starts in Suspense', async () => {
    const key = createKey()
    const fetcher = jest.fn(async (_key: string) => 'fresh page')

    function Pages() {
      const { data } = useSWRInfinite(() => key, fetcher, {
        ...mountOptions,
        suspense: true
      })
      return <div>{data?.[0]}</div>
    }

    const { rerender } = renderWithConfig(<WarmPage pageKey={key} />)
    await act(async () => {})
    screen.getByText('cached page')
    await act(async () => {
      rerender(
        <Suspense fallback="loading">
          <Pages />
        </Suspense>
      )
    })
    screen.getByText('fresh page')
    expect(fetcher.mock.calls).toEqual([[key]])
  })
})
