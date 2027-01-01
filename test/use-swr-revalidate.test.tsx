import { fireEvent, screen } from '@testing-library/react'
import { useState, act } from 'react'
import { flushSync } from 'react-dom'
import useSWR, { useSWRConfig } from 'swr'
import {
  createResponse,
  sleep,
  nextTick as waitForNextTick,
  createKey,
  renderWithConfig,
  nextTick
} from './utils'

describe('useSWR - revalidate', () => {
  it('should rerender after triggering revalidation', async () => {
    let value = 0

    const key = createKey()
    function Page() {
      const { data, mutate } = useSWR(key, () => value++)
      return <button onClick={() => mutate()}>data: {data}</button>
    }

    renderWithConfig(<Page />)

    // hydration
    screen.getByText('data:')

    // mount
    await screen.findByText('data: 0')

    fireEvent.click(screen.getByText('data: 0'))
    await waitForNextTick()
    screen.getByText('data: 1')
  })

  it('should revalidate all the hooks with the same key', async () => {
    let value = 0

    const key = createKey()
    function Page() {
      const { data: v1, mutate } = useSWR(key, () => value++)
      const { data: v2 } = useSWR(key, () => value++)
      return (
        <button onClick={() => mutate()}>
          {v1}, {v2}
        </button>
      )
    }

    renderWithConfig(<Page />)

    // hydration
    screen.getByText(',')

    // mount
    await screen.findByText('0, 0')

    fireEvent.click(screen.getByText('0, 0'))

    await waitForNextTick()
    screen.getByText('1, 1')
  })

  it('should respect sequences of revalidation calls (cope with race condition)', async () => {
    let faster = false

    const key = createKey()
    function Page() {
      const { data, mutate } = useSWR(key, () =>
        createResponse(faster ? 1 : 0, { delay: faster ? 50 : 100 })
      )

      return <button onClick={() => mutate()}>data: {data}</button>
    }

    renderWithConfig(<Page />)

    // hydration
    screen.getByText('data:')

    // trigger the slower revalidation
    faster = false
    fireEvent.click(screen.getByText('data:'))

    await waitForNextTick()
    // trigger the faster revalidation
    faster = true
    fireEvent.click(screen.getByText('data:'))

    await act(() => sleep(150))
    screen.getByText('data: 1')
  })

  it('should call the original onSuccess when publishing the result changes the key', async () => {
    const first = createKey()
    const second = first + '-next'
    const onFirst = jest.fn()
    const onSecond = jest.fn()
    const provider = new Map()
    const set = provider.set.bind(provider)
    let switchKey: () => void
    provider.set = (key, value) => {
      set(key, value)
      if (key === first && value.data === 'done') flushSync(switchKey)
      return provider
    }

    function Page() {
      const [key, setKey] = useState(first)
      switchKey = () => setKey(second)
      useSWR(key, key === first ? () => 'done' : null, {
        onSuccess: key === first ? onFirst : onSecond
      })
      return <div>{key}</div>
    }

    renderWithConfig(<Page />, { provider: () => provider })
    await screen.findByText(second)
    expect(onFirst).toHaveBeenCalledTimes(1)
    expect(onFirst).toHaveBeenCalledWith('done', first, expect.anything())
    expect(onSecond).not.toHaveBeenCalled()
  })

  it('should keep the result of a mutation started by onSuccess', async () => {
    const key = createKey()

    function Page() {
      const { mutate } = useSWRConfig()
      const { data } = useSWR(key, () => 'server', {
        onSuccess: () => {
          void mutate(key, current => current + ' + local', false)
        }
      })
      return <div>data:{data}</div>
    }

    renderWithConfig(<Page />)
    await screen.findByText('data:server + local')
  })

  it('should keep the next request validating when onSuccess revalidates a tag', async () => {
    const key = createKey()
    let resolve!: (data: string) => void
    const next = new Promise<string>(done => {
      resolve = done
    })
    const fetcher = jest.fn(() => next).mockResolvedValueOnce('first')

    function Page() {
      const { revalidateTag } = useSWRConfig()
      const { data, isValidating, isLoading } = useSWR(key, fetcher, {
        tags: ['items'],
        onSuccess: value => {
          if (value === 'first') void revalidateTag('items')
        }
      })
      return (
        <div>
          {data}:{isValidating ? 'validating' : 'idle'}:
          {isLoading ? 'loading' : 'ready'}
        </div>
      )
    }

    renderWithConfig(<Page />)
    await screen.findByText('first:validating:ready')
    expect(fetcher).toHaveBeenCalledTimes(2)

    await act(async () => resolve('second'))
    screen.getByText('second:idle:ready')
  })

  it('should leave the cache empty when onSuccess unloads it', async () => {
    const key = createKey()
    const provider = new Map()
    const onSuccess = jest.fn()

    function Page() {
      const { unload } = useSWRConfig()
      const { data } = useSWR(key, () => 'server', {
        onSuccess: () => {
          unload({ revalidate: false })
          onSuccess()
        }
      })
      return <div>data:{data}</div>
    }

    renderWithConfig(<Page />, { provider: () => provider })
    await nextTick()
    expect(onSuccess).toHaveBeenCalledTimes(1)
    expect(provider.size).toBe(0)
    screen.getByText('data:')
  })

  it('should not retry a successful request when the cache write fails', async () => {
    const key = createKey()
    const error = new Error('cache write failed')
    const provider = new Map()
    const set = provider.set.bind(provider)
    provider.set = (k, value) => {
      if (value.data === 'fresh') throw error
      return set(k, value)
    }
    const onError = jest.fn()
    const onErrorRetry = jest.fn()
    let revalidate: () => Promise<unknown>

    function Page() {
      const { mutate } = useSWR(key, () => 'fresh', {
        revalidateOnMount: false,
        onError,
        onErrorRetry
      })
      revalidate = mutate
      return null
    }

    renderWithConfig(<Page />, { provider: () => provider })
    await act(async () => {
      await expect(revalidate()).rejects.toBe(error)
    })
    expect(onError).not.toHaveBeenCalled()
    expect(onErrorRetry).not.toHaveBeenCalled()
  })

  it('should keep isValidating be true when there are two concurrent requests', async () => {
    const key = createKey()
    function Page() {
      const { isValidating, mutate } = useSWR(
        key,
        () => createResponse(null, { delay: 100 }),
        { revalidateOnMount: false }
      )

      return (
        <button onClick={() => mutate()}>
          {isValidating ? 'true' : 'false'}
        </button>
      )
    }

    renderWithConfig(<Page />)
    screen.getByText('false')

    // trigger the first revalidation
    fireEvent.click(screen.getByText('false'))
    await act(() => sleep(50))
    screen.getByText('true')

    fireEvent.click(screen.getByText('true'))
    await act(() => sleep(70))
    // the first revalidation is over, the second revalidation is still in progress
    screen.getByText('true')

    await act(() => sleep(70))
    screen.getByText('false')
  })

  it('should respect sequences of revalidation calls although in dedupingInterval', async () => {
    let count = 0
    const key = createKey()
    function Page() {
      const { data, mutate } = useSWR(
        key,
        () => {
          const currCount = ++count
          return createResponse(currCount, { delay: currCount === 1 ? 50 : 0 })
        },
        {
          dedupingInterval: 30
        }
      )
      return <div onClick={() => mutate()}>count: {data}</div>
    }

    renderWithConfig(<Page />)

    await waitForNextTick()
    fireEvent.click(screen.getByText('count:'))
    await act(() => sleep(70))
    screen.getByText('count: 2')
  })

  it('should set initial isValidating be false when config.isPaused returns true', async () => {
    function Page() {
      const { isValidating } = useSWR(
        'set isValidating for config.isPaused',
        () => '123',
        { isPaused: () => true }
      )

      return <div>{isValidating ? 'true' : 'false'}</div>
    }

    renderWithConfig(<Page />)
    screen.getByText('false')
  })

  it('should mark the key as invalidated and clear deduping with `mutate`, even if there is no mounted hook', async () => {
    const key = createKey()
    let cnt = 0

    function Foo() {
      const { data } = useSWR(key, () => 'data: ' + cnt++, {
        dedupingInterval: 1000
      })
      return <>{data}</>
    }

    function Page() {
      const [showFoo, setShowFoo] = useState(true)
      const { mutate } = useSWRConfig()
      return (
        <>
          {showFoo ? <Foo /> : null}
          <button onClick={() => setShowFoo(!showFoo)}>toggle</button>
          <button onClick={() => mutate(key)}>mutate</button>
        </>
      )
    }

    renderWithConfig(<Page />)
    await nextTick()
    screen.getByText('data: 0')
    fireEvent.click(screen.getByText('toggle'))
    await nextTick()
    fireEvent.click(screen.getByText('mutate'))
    await nextTick()
    fireEvent.click(screen.getByText('toggle'))
    await act(() => sleep(20))
    screen.getByText('data: 1')
  })
})
