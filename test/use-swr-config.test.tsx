import { screen, fireEvent } from '@testing-library/react'
import { Suspense, useEffect, useState, act } from 'react'
import type { Middleware } from 'swr'
import useSWR, { SWRConfig, useSWRConfig } from 'swr'
import {
  renderWithConfig,
  createKey,
  createResponse,
  itShouldSkipForReactCanary,
  hydrateWithConfig,
  mockConsoleForHydrationErrors,
  renderWithGlobalCache,
  sleep
} from './utils'

function renderSuspenseCacheData({
  key,
  fetcher,
  revalidateIfStale,
  revalidateOnMount
}: {
  key: string
  fetcher: () => Promise<string>
  revalidateIfStale?: boolean
  revalidateOnMount?: boolean
}) {
  function Page() {
    const { data } = useSWR(key, fetcher, {
      suspense: true,
      ...(revalidateIfStale === undefined ? {} : { revalidateIfStale }),
      ...(revalidateOnMount === undefined ? {} : { revalidateOnMount })
    })
    return <div>data:{data}</div>
  }

  return renderWithGlobalCache(
    <SWRConfig value={{ cacheData: { [key]: 'server data' } }}>
      <Suspense fallback={<div>loading</div>}>
        <Page />
      </Suspense>
    </SWRConfig>
  )
}

describe('useSWR - configs', () => {
  it('should read the config fallback from the context', async () => {
    let value = 0
    const INTERVAL = 100
    const fetcher = () => value++
    const key = createKey()

    function Page() {
      const { data } = useSWR(key)
      return <div>data: {data}</div>
    }
    renderWithConfig(<Page />, {
      fetcher,
      refreshInterval: INTERVAL,
      dedupingInterval: 0
    })
    // hydration
    screen.getByText('data:')
    // mount
    await screen.findByText('data: 0')

    // wait for the refresh interval
    await screen.findByText('data: 1')
  })

  it('should stop revalidations when config.isPaused returns true', async () => {
    const key = createKey()
    let value = 0
    const fetcher = () => {
      if (value === 2) throw new Error()
      return value++
    }
    let mutate

    function Page() {
      const [paused, setPaused] = useState(false)
      const {
        data,
        error,
        mutate: _mutate
      } = useSWR(key, fetcher, {
        revalidateOnMount: true,
        refreshInterval: 1,
        isPaused() {
          return paused
        }
      })
      mutate = _mutate

      useEffect(() => {
        // revalidate on the mount and turn to idle
        setPaused(true)
      }, [])

      return (
        <div onClick={() => setPaused(!paused)}>
          {error ? error : `data: ${data}`}
        </div>
      )
    }

    renderWithConfig(<Page />)
    await screen.findByText('data: 0')

    // should not be revalidated
    await act(() => mutate())
    screen.getByText('data: 0')
    await act(() => mutate())
    screen.getByText('data: 0')

    // enable isPaused
    fireEvent.click(screen.getByText('data: 0'))
    // should be revalidated
    await act(() => mutate())
    screen.getByText('data: 1')

    // disable isPaused
    fireEvent.click(screen.getByText('data: 1'))
    // should not be revalidated
    await act(() => mutate())
    screen.getByText('data: 1')
    await act(() => mutate())
    screen.getByText('data: 1')
  })

  it('should skip initial revalidation when isPaused is true and revalidateOnMount is true', async () => {
    const key = createKey()
    let value = 0
    const fetcher = async () => {
      await sleep(50)
      return value++
    }
    function Page() {
      const [paused, setPaused] = useState(false)
      const { data, isLoading, isValidating } = useSWR(key, fetcher, {
        revalidateOnMount: true,
        refreshInterval: 1,
        isPaused() {
          return true
        }
      })
      return (
        <div onClick={() => setPaused(!paused)}>
          {`data: ${data} | isLoading: ${
            isLoading ? 'yes' : 'no'
          } | isValidating: ${isValidating ? 'yes' : 'no'}`}
        </div>
      )
    }
    renderWithConfig(<Page />)
    // should not revalidate on mount
    screen.getByText('data: undefined | isLoading: no | isValidating: no')
  })

  it('should expose default config as static property on SWRConfig', () => {
    expect(SWRConfig.defaultValue).toBeDefined()
  })

  itShouldSkipForReactCanary(
    'should not revalidate on mount when suspense consumes cacheData',
    async () => {
      const key = createKey()
      const cacheData = { [key]: 'server data' }
      const clientFetcher = jest.fn(() => createResponse('client data'))

      function Page() {
        const { data } = useSWR(key, clientFetcher, { suspense: true })
        return <div>data:{data}</div>
      }

      renderWithGlobalCache(
        <SWRConfig value={{ cacheData }}>
          <Suspense fallback={<div>loading</div>}>
            <Page />
          </Suspense>
        </SWRConfig>
      )

      screen.getByText('data:server data')
      await act(() => sleep(50))
      expect(clientFetcher).toHaveBeenCalledTimes(0)
    }
  )

  itShouldSkipForReactCanary(
    'should revalidate on remount after suspense consumes cacheData',
    async () => {
      const key = createKey()
      const clientFetcher = jest.fn(() => createResponse('client data'))

      const firstRender = renderSuspenseCacheData({
        key,
        fetcher: clientFetcher
      })

      screen.getByText('data:server data')
      await act(() => sleep(50))
      expect(clientFetcher).not.toHaveBeenCalled()

      firstRender.unmount()
      renderSuspenseCacheData({ key, fetcher: clientFetcher })

      await screen.findByText('data:client data')
      expect(clientFetcher).toHaveBeenCalledTimes(1)
    }
  )

  itShouldSkipForReactCanary(
    'should respect revalidateIfStale after suspense consumes cacheData',
    async () => {
      const key = createKey()
      const clientFetcher = jest.fn(() => createResponse('client data'))

      const firstRender = renderSuspenseCacheData({
        key,
        fetcher: clientFetcher,
        revalidateIfStale: false
      })

      screen.getByText('data:server data')
      firstRender.unmount()
      renderSuspenseCacheData({
        key,
        fetcher: clientFetcher,
        revalidateIfStale: false
      })

      await act(() => sleep(50))
      screen.getByText('data:server data')
      expect(clientFetcher).not.toHaveBeenCalled()
    }
  )

  itShouldSkipForReactCanary(
    'should respect revalidateOnMount false after suspense consumes cacheData',
    async () => {
      const key = createKey()
      const clientFetcher = jest.fn(() => createResponse('client data'))

      const firstRender = renderSuspenseCacheData({
        key,
        fetcher: clientFetcher,
        revalidateOnMount: false
      })

      screen.getByText('data:server data')
      firstRender.unmount()
      renderSuspenseCacheData({
        key,
        fetcher: clientFetcher,
        revalidateOnMount: false
      })

      await act(() => sleep(50))
      screen.getByText('data:server data')
      expect(clientFetcher).not.toHaveBeenCalled()
    }
  )

  itShouldSkipForReactCanary(
    'should respect revalidateOnMount true when suspense consumes cacheData',
    async () => {
      const key = createKey()
      const clientFetcher = jest.fn(() => createResponse('client data'))

      renderSuspenseCacheData({
        key,
        fetcher: clientFetcher,
        revalidateOnMount: true
      })

      screen.getByText('data:server data')
      await screen.findByText('data:client data')
      expect(clientFetcher).toHaveBeenCalledTimes(1)
    }
  )

  itShouldSkipForReactCanary(
    'should not expose the cacheData record on later revalidation',
    async () => {
      const key = createKey()
      const cacheData = { [key]: 'server data' }
      const clientFetcher = jest.fn(() => createResponse('client data'))
      let revalidate = () => Promise.resolve<string | undefined>(undefined)

      function Page() {
        const { data, mutate } = useSWR(key, clientFetcher, {
          suspense: true
        })
        revalidate = mutate
        return <div>data:{data}</div>
      }

      renderWithGlobalCache(
        <SWRConfig value={{ cacheData }}>
          <Suspense fallback={<div>loading</div>}>
            <Page />
          </Suspense>
        </SWRConfig>
      )

      screen.getByText('data:server data')
      await act(() => sleep(10))
      await act(() => revalidate())

      await screen.findByText('data:client data')
      expect(clientFetcher).toHaveBeenCalledTimes(1)
    }
  )

  it('should use cacheData in default mode without calling the client fetcher', async () => {
    const key = createKey()
    const cacheData = { [key]: createResponse('server data') }
    const clientFetcher = jest.fn(() => createResponse('client data'))

    function Page() {
      const { data, isLoading } = useSWR(key, clientFetcher)
      return <div>data:{`${data}:${isLoading}`}</div>
    }

    renderWithGlobalCache(
      <SWRConfig value={{ cacheData }}>
        <Page />
      </SWRConfig>
    )

    screen.getByText('data:undefined:true')
    await screen.findByText('data:server data:false')
    expect(clientFetcher).toHaveBeenCalledTimes(0)
  })

  it('should provide cacheData to hooks without a fetcher', async () => {
    const key = createKey()
    const cacheData = { [key]: 'server data' }
    const onSuccess = jest.fn()

    function Page() {
      const { data, isValidating } = useSWR<string>(key, null)
      return (
        <div>
          data:{data}:{String(isValidating)}
        </div>
      )
    }

    renderWithGlobalCache(
      <SWRConfig value={{ cacheData, onSuccess }}>
        <Page />
      </SWRConfig>
    )

    await screen.findByText('data:server data:false')
    expect(onSuccess).not.toHaveBeenCalled()
  })

  it('should provide promised cacheData to hooks without a fetcher', async () => {
    const key = createKey()
    const cacheData = { [key]: createResponse('server data') }

    function Page() {
      const { data } = useSWR<string>(key, null)
      return <div>data:{data}</div>
    }

    renderWithGlobalCache(
      <SWRConfig value={{ cacheData }}>
        <Page />
      </SWRConfig>
    )

    await screen.findByText('data:server data')
  })

  it('should write rejected cacheData to the error state for hooks without a fetcher', async () => {
    const key = createKey()
    const cacheData = { [key]: Promise.reject(new Error('server error')) }

    function Page() {
      const { error } = useSWR<string>(key, null)
      return <div>error:{error?.message}</div>
    }

    renderWithGlobalCache(
      <SWRConfig value={{ cacheData }}>
        <Page />
      </SWRConfig>
    )

    await screen.findByText('error:server error')
  })

  it('should consume cacheData after switching to a new key for hooks without a fetcher', async () => {
    const keyA = createKey()
    const keyB = createKey()
    const cacheData = { [keyA]: 'a data', [keyB]: 'b data' }

    function Page() {
      const [useB, setUseB] = useState(false)
      const { data } = useSWR<string>(useB ? keyB : keyA, null)
      return <button onClick={() => setUseB(true)}>data:{data}</button>
    }

    renderWithGlobalCache(
      <SWRConfig value={{ cacheData }}>
        <Page />
      </SWRConfig>
    )

    await screen.findByText('data:a data')
    fireEvent.click(screen.getByRole('button'))
    await screen.findByText('data:b data')
  })

  it('should not reseed cacheData after the cache entry is cleared', async () => {
    const key = createKey()
    const cacheData = { [key]: 'server data' }

    function Page() {
      const { data, mutate } = useSWR<string>(key, null)
      return (
        <button onClick={() => mutate(undefined, { revalidate: false })}>
          data:{String(data)}
        </button>
      )
    }

    renderWithGlobalCache(
      <SWRConfig value={{ cacheData }}>
        <Page />
      </SWRConfig>
    )

    await screen.findByText('data:server data')
    fireEvent.click(screen.getByRole('button'))
    await screen.findByText('data:undefined')
    await act(() => sleep(50))
    screen.getByText('data:undefined')
  })

  it('should not reseed cacheData into a hook that mounts after the cache is cleared', async () => {
    const key = createKey()
    const cacheData = { [key]: 'server data' }
    const clientFetcher = jest.fn(() => createResponse('client data'))

    function Data() {
      const { data } = useSWR(key, clientFetcher)
      return <div>data:{String(data)}</div>
    }
    function Page() {
      const [show, setShow] = useState(true)
      const { unload } = useSWRConfig()
      return (
        <>
          {show ? <Data /> : null}
          <button
            onClick={() => {
              unload({ revalidate: false })
              setShow(false)
            }}
          >
            logout
          </button>
          <button onClick={() => setShow(true)}>show</button>
        </>
      )
    }

    renderWithGlobalCache(
      <SWRConfig value={{ cacheData }}>
        <Page />
      </SWRConfig>
    )

    await screen.findByText('data:server data')
    expect(clientFetcher).toHaveBeenCalledTimes(0)
    fireEvent.click(screen.getByText('logout'))
    fireEvent.click(screen.getByText('show'))

    await screen.findByText('data:client data')
    expect(clientFetcher).toHaveBeenCalledTimes(1)
  })

  it('should not reseed cacheData into a hook without a fetcher that mounts after the entry is cleared', async () => {
    const key = createKey()
    const cacheData = { [key]: 'server data' }

    function Data() {
      const { data } = useSWR<string>(key, null)
      return <div>data:{String(data)}</div>
    }
    function Page() {
      const [show, setShow] = useState(true)
      const { mutate } = useSWRConfig()
      return (
        <>
          {show ? <Data /> : null}
          <button
            onClick={() => {
              mutate(key, undefined, { revalidate: false })
              setShow(false)
            }}
          >
            clear
          </button>
          <button onClick={() => setShow(true)}>show</button>
        </>
      )
    }

    renderWithGlobalCache(
      <SWRConfig value={{ cacheData }}>
        <Page />
      </SWRConfig>
    )

    await screen.findByText('data:server data')
    fireEvent.click(screen.getByText('clear'))
    fireEvent.click(screen.getByText('show'))

    await screen.findByText('data:undefined')
    await act(() => sleep(50))
    screen.getByText('data:undefined')
  })

  it('should not reseed cacheData into a suspense hook that mounts after the cache is cleared', async () => {
    const key = createKey()
    const cacheData = { [key]: 'server data' }
    const clientFetcher = jest.fn(() => createResponse('client data'))

    function Data() {
      const { data } = useSWR(key, clientFetcher, { suspense: true })
      return <div>data:{data}</div>
    }
    function Page() {
      const [show, setShow] = useState(true)
      const { unload } = useSWRConfig()
      return (
        <>
          <Suspense fallback={<div>loading</div>}>
            {show ? <Data /> : null}
          </Suspense>
          <button
            onClick={() => {
              unload({ revalidate: false })
              setShow(false)
            }}
          >
            logout
          </button>
          <button onClick={() => setShow(true)}>show</button>
        </>
      )
    }

    renderWithGlobalCache(
      <SWRConfig value={{ cacheData }}>
        <Page />
      </SWRConfig>
    )

    await screen.findByText('data:server data')
    expect(clientFetcher).toHaveBeenCalledTimes(0)
    fireEvent.click(screen.getByText('logout'))
    fireEvent.click(screen.getByText('show'))

    await screen.findByText('data:client data')
    expect(clientFetcher).toHaveBeenCalledTimes(1)
  })

  it('should provide promised cacheData to a hook without a fetcher that remounts before it resolves', async () => {
    const key = createKey()
    const cacheData = { [key]: createResponse('server data', { delay: 30 }) }

    function Data() {
      const { data } = useSWR<string>(key, null)
      return <div>data:{String(data)}</div>
    }
    function Page() {
      const [show, setShow] = useState(true)
      return (
        <>
          {show ? <Data /> : null}
          <button onClick={() => setShow(!show)}>toggle</button>
        </>
      )
    }

    renderWithGlobalCache(
      <SWRConfig value={{ cacheData }}>
        <Page />
      </SWRConfig>
    )

    // Unmount before the promised value resolves, then mount again.
    fireEvent.click(screen.getByText('toggle'))
    await act(() => sleep(50))
    fireEvent.click(screen.getByText('toggle'))

    await screen.findByText('data:server data')
  })

  it('should not commit promised cacheData after unload', async () => {
    const key = createKey()
    const cacheData = { [key]: createResponse('server data', { delay: 30 }) }

    function Data() {
      const { data } = useSWR<string>(key, null)
      return <div>data:{String(data)}</div>
    }
    function Page() {
      const { unload } = useSWRConfig()
      return (
        <>
          <Data />
          <button onClick={() => unload({ revalidate: false })}>logout</button>
        </>
      )
    }

    renderWithGlobalCache(
      <SWRConfig value={{ cacheData }}>
        <Page />
      </SWRConfig>
    )

    fireEvent.click(screen.getByText('logout'))
    await act(() => sleep(50))
    screen.getByText('data:undefined')
  })

  it('should use cacheData when hydrating a suspense boundary after the key was consumed', async () => {
    const ensureAndUnmock = mockConsoleForHydrationErrors()
    const key = createKey()
    const cacheData = { [key]: 'server data' }
    const clientFetcher = jest.fn(() => createResponse('client data'))

    function Data({ id }: { id: string }) {
      const { data } = useSWR(key, clientFetcher, { suspense: true })
      return <div>{`${id}:${data}`}</div>
    }

    // Keeps the second boundary dehydrated until the first one has committed
    // and written cacheData into the cache.
    let ready = false
    const gate = sleep(30).then(() => {
      ready = true
    })
    function Gate() {
      if (!ready) throw gate
      return null
    }

    const container = document.createElement('div')
    container.innerHTML =
      '<!--$--><div>a:server data</div><!--/$--><!--$--><div>b:server data</div><!--/$-->'
    await hydrateWithConfig(
      <>
        <Suspense fallback={null}>
          <Data id="a" />
        </Suspense>
        <Suspense fallback={null}>
          <Gate />
          <Data id="b" />
        </Suspense>
      </>,
      container,
      { cacheData }
    )

    await act(() => sleep(100))
    expect(container.textContent).toBe('a:server datab:server data')
    expect(clientFetcher).toHaveBeenCalledTimes(0)
    ensureAndUnmock()
  })

  it('should not reuse cacheData after adding a fetcher', async () => {
    const key = createKey()
    const cacheData = { [key]: 'server data' }
    const clientFetcher = jest.fn(() => createResponse('client data'))

    function Page() {
      const [hasFetcher, setHasFetcher] = useState(false)
      const { data, mutate } = useSWR<string>(
        key,
        hasFetcher ? clientFetcher : null
      )
      return (
        <>
          <div>data:{String(data)}</div>
          <button onClick={() => mutate(undefined, { revalidate: false })}>
            clear
          </button>
          <button onClick={() => setHasFetcher(true)}>
            fetcher:{hasFetcher ? 'on' : 'off'}
          </button>
          <button onClick={() => mutate()}>revalidate</button>
        </>
      )
    }

    renderWithGlobalCache(
      <SWRConfig value={{ cacheData }}>
        <Page />
      </SWRConfig>
    )

    await screen.findByText('data:server data')
    fireEvent.click(screen.getByText('clear'))
    await screen.findByText('data:undefined')
    fireEvent.click(screen.getByText('fetcher:off'))
    await screen.findByText('fetcher:on')
    fireEvent.click(screen.getByText('revalidate'))

    await screen.findByText('data:client data')
    expect(clientFetcher).toHaveBeenCalledTimes(1)
  })

  it('should not reuse cacheData after removing a fetcher', async () => {
    const key = createKey()
    const cacheData = { [key]: createResponse('server data') }
    const clientFetcher = jest.fn(() => createResponse('client data'))

    function Page() {
      const [hasFetcher, setHasFetcher] = useState(true)
      const { data, mutate } = useSWR<string>(
        key,
        hasFetcher ? clientFetcher : null
      )
      return (
        <>
          <div>data:{String(data)}</div>
          <button onClick={() => mutate(undefined, { revalidate: false })}>
            clear
          </button>
          <button onClick={() => setHasFetcher(false)}>
            fetcher:{hasFetcher ? 'on' : 'off'}
          </button>
        </>
      )
    }

    renderWithGlobalCache(
      <SWRConfig value={{ cacheData }}>
        <Page />
      </SWRConfig>
    )

    await screen.findByText('data:server data')
    expect(clientFetcher).toHaveBeenCalledTimes(0)
    fireEvent.click(screen.getByText('fetcher:on'))
    await screen.findByText('fetcher:off')
    fireEvent.click(screen.getByText('clear'))

    await screen.findByText('data:undefined')
    await act(() => sleep(50))
    screen.getByText('data:undefined')
    expect(clientFetcher).toHaveBeenCalledTimes(0)
  })

  it('should not commit promised cacheData after a newer mutation', async () => {
    const key = createKey()
    let resolveCacheData = (_value: string) => {}
    const cacheDataPromise = new Promise<string>(resolve => {
      resolveCacheData = resolve
    })
    const cacheData = { [key]: cacheDataPromise }

    function Page() {
      const { data, mutate } = useSWR<string>(key, null)
      return (
        <>
          <div>data:{String(data)}</div>
          <button onClick={() => mutate(undefined, { revalidate: false })}>
            clear
          </button>
        </>
      )
    }

    renderWithGlobalCache(
      <SWRConfig value={{ cacheData }}>
        <Page />
      </SWRConfig>
    )

    screen.getByText('data:undefined')
    fireEvent.click(screen.getByText('clear'))
    await act(async () => {
      resolveCacheData('server data')
      await cacheDataPromise
    })

    screen.getByText('data:undefined')
  })

  it('should consume fresh cacheData for the same key', async () => {
    const key = createKey()

    function Root() {
      const [cacheData, setCacheData] = useState({ [key]: 'first data' })
      return (
        <SWRConfig value={{ cacheData }}>
          <Page setCacheData={setCacheData} />
        </SWRConfig>
      )
    }

    function Page({
      setCacheData
    }: {
      setCacheData: (cacheData: Record<string, string>) => void
    }) {
      const { data, mutate } = useSWR<string>(key, null)
      return (
        <>
          <div>data:{String(data)}</div>
          <button onClick={() => mutate(undefined, { revalidate: false })}>
            clear
          </button>
          <button onClick={() => setCacheData({ [key]: 'second data' })}>
            refresh
          </button>
        </>
      )
    }

    renderWithGlobalCache(<Root />)

    await screen.findByText('data:first data')
    fireEvent.click(screen.getByText('clear'))
    await screen.findByText('data:undefined')
    fireEvent.click(screen.getByText('refresh'))

    await screen.findByText('data:second data')
  })

  it('should expose the default config from useSWRConfig', () => {
    let config

    function Page() {
      config = useSWRConfig()
      return null
    }

    renderWithGlobalCache(<Page />)
    expect(SWRConfig.defaultValue).toEqual(config)
  })

  it('should expose the correctly extended config from useSWRConfig', () => {
    let config

    function Page() {
      config = useSWRConfig()
      return null
    }

    const middleware1: Middleware = useSWRNext => (k, f, c) =>
      useSWRNext(k, f, c)
    const middleware2: Middleware = useSWRNext => (k, f, c) =>
      useSWRNext(k, f, c)

    renderWithConfig(
      <SWRConfig
        value={{
          dedupingInterval: 1,
          refreshInterval: 1,
          fallback: { a: 1, b: 1 },
          use: [middleware1]
        }}
      >
        <SWRConfig
          value={{
            dedupingInterval: 2,
            fallback: { a: 2, c: 2 },
            use: [middleware2]
          }}
        >
          <Page />
        </SWRConfig>
      </SWRConfig>
    )

    expect(config.dedupingInterval).toEqual(2)
    expect(config.refreshInterval).toEqual(1)
    expect(config.fallback).toEqual({ a: 2, b: 1, c: 2 })
    expect(config.use).toEqual([middleware1, middleware2])
  })

  it('should ignore parent config when value is functional', async () => {
    let config

    function Page() {
      config = useSWRConfig()
      return null
    }

    const middleware1: Middleware = useSWRNext => (k, f, c) =>
      useSWRNext(k, f, c)
    const middleware2: Middleware = useSWRNext => (k, f, c) =>
      useSWRNext(k, f, c)

    renderWithConfig(
      <SWRConfig
        value={{
          dedupingInterval: 1,
          refreshInterval: 1,
          fallback: { a: 1, b: 1 },
          use: [middleware1]
        }}
      >
        <SWRConfig
          value={parentConfig => ({
            dedupingInterval: 2 + parentConfig.dedupingInterval,
            fallback: { a: 2, c: 2 },
            use: [middleware2]
          })}
        >
          <Page />
        </SWRConfig>
      </SWRConfig>
    )

    expect(config.dedupingInterval).toEqual(3)
    expect(config.refreshInterval).toEqual(undefined)
    expect(config.fallback).toEqual({ a: 2, c: 2 })
    expect(config.use).toEqual([middleware2])
  })

  it('should not occur error when fallback is undefined', async () => {
    const key = createKey()
    const fetcher = () => 'data'

    function Page() {
      const { data } = useSWR(key)
      return <div>data: {data}</div>
    }

    renderWithConfig(<Page />, {
      fetcher,
      fallback: undefined
    })
    // hydration
    screen.getByText('data:')
    // mount
    await screen.findByText('data: data')
  })
})
