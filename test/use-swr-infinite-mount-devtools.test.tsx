import { act, useLayoutEffect, useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import type { Middleware } from 'swr'

let forwarding: Promise<void> | undefined
const middleware: Middleware = useSWRNext => (key, fetcher, config) =>
  useSWRNext(
    key,
    fetcher &&
      ((...args: any[]) => {
        return forwarding
          ? forwarding.then(() => fetcher(...args))
          : fetcher(...args)
      }),
    config
  )

beforeEach(() => {
  jest.useFakeTimers()
  Reflect.set(window, '__SWR_DEVTOOLS_USE__', [middleware])
})

afterEach(() => {
  forwarding = undefined
  Reflect.deleteProperty(window, '__SWR_DEVTOOLS_USE__')
  jest.useRealTimers()
})

function delayForwarding() {
  let release!: () => void
  forwarding = new Promise<void>(resolve => {
    release = resolve
  })
  return release
}

it('keeps mount policy with a request the mount frame joins before middleware forwards it', async () => {
  const { default: useSWRInfinite } = await import('swr/infinite')
  const { SWRConfig } = await import('swr')
  const key = 'infinite-devtools-mount'
  const fetcher = jest
    .fn(async (_key: string) => 'fresh page')
    .mockResolvedValueOnce('cached page')
  const onSuccess = jest.fn()

  function Pages({ refresh = false }) {
    const { data, mutate } = useSWRInfinite(() => key, fetcher, {
      revalidateOnMount: true,
      revalidateFirstPage: false,
      dedupingInterval: 100,
      onSuccess
    })
    useLayoutEffect(() => {
      if (refresh) void mutate(['cached page'])
    }, [mutate, refresh])
    return <div>{data?.[0]}</div>
  }

  const { rerender } = render(<Pages />, {
    wrapper: ({ children }) => (
      <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>
    )
  })
  await act(async () => {})
  screen.getByText('cached page')
  await act(() => jest.advanceTimersByTimeAsync(100))

  const release = delayForwarding()
  rerender(<Pages key="remount" refresh />)
  await act(() => jest.advanceTimersByTimeAsync(32))
  expect(fetcher.mock.calls).toEqual([[key]])
  expect(onSuccess).toHaveBeenCalledTimes(1)

  await act(async () => release())
  expect(fetcher.mock.calls).toEqual([[key], [key]])
  expect(onSuccess).toHaveBeenCalledTimes(2)
  screen.getByText('fresh page')
})

it('does not force cached pages for a superseded mount that forwards late', async () => {
  const { default: useSWRInfinite } = await import('swr/infinite')
  const { SWRConfig } = await import('swr')
  const key = 'infinite-devtools-superseded-mount'
  const cache = new Map()
  const fetcher = jest.fn(async (_key: string, version: string) => version)

  function Pages({ version }: { version: string }) {
    const [ready, setReady] = useState(false)
    useLayoutEffect(() => setReady(true), [])
    const { data, mutate } = useSWRInfinite(
      () => key,
      arg => fetcher(arg, version),
      {
        revalidateOnMount: true,
        revalidateFirstPage: false,
        dedupingInterval: 100
      }
    )
    return <button onClick={() => mutate()}>{ready && data?.[0]}</button>
  }

  const { rerender } = render(<Pages version="warm" />, {
    wrapper: ({ children }) => (
      <SWRConfig value={{ provider: () => cache }}>{children}</SWRConfig>
    )
  })
  await act(async () => {})
  screen.getByText('warm')
  await act(() => jest.advanceTimersByTimeAsync(100))

  rerender(<Pages key="remount" version="old" />)
  const release = delayForwarding()
  await act(() => jest.advanceTimersByTimeAsync(32))
  expect(fetcher.mock.calls).toEqual([[key, 'warm']])

  forwarding = undefined
  rerender(<Pages key="remount" version="new" />)
  fireEvent.click(screen.getByText('warm'))
  await act(async () => {})
  screen.getByText('new')
  await act(async () => release())
  expect(cache.get(key).data).toBe('new')
  expect(fetcher.mock.calls).toEqual([
    [key, 'warm'],
    [key, 'new']
  ])
})
