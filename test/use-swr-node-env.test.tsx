/**
 * @jest-environment node
 */

// Do not lint the return value destruction for `renderToString`
/* eslint-disable testing-library/render-result-naming-convention */

import { Suspense } from 'react'
import { renderToString, renderToPipeableStream } from 'react-dom/server'
import { Writable } from 'stream'
import useSWR, { SWRConfig } from 'swr'
import useSWRImmutable from 'swr/immutable'
import { IS_SERVER } from 'swr/_internal'
import { createKey, sleep } from './utils'

function renderToStringAsync(
  element: React.ReactElement,
  onError?: (error: unknown) => void
) {
  return new Promise<string>((resolve, reject) => {
    let html = ''
    const stream = renderToPipeableStream(element, {
      onError,
      onAllReady() {
        stream.pipe(
          new Writable({
            write(chunk, _encoding, callback) {
              html += chunk
              callback()
            },
            final(callback) {
              resolve(html)
              callback()
            }
          })
        )
      },
      onShellError: reject
    })
  })
}

describe('useSWR', () => {
  it('env IS_SERVER is true in node env', () => {
    expect(IS_SERVER).toBe(true)
  })

  it('should render fallback if provided on server side', async () => {
    const key = createKey()
    const useData = () => useSWR(key, k => k, { fallbackData: 'fallback' })

    function Page() {
      const { data } = useData()
      return <p>{data}</p>
    }

    const html = renderToString(<Page />)
    expect(html).toContain('fallback')
  })

  it('should suspend on server side when allowSuspenseOnServer is enabled', async () => {
    const key = createKey()
    const fetcher = jest.fn(async () => {
      await sleep(10)
      return 'data'
    })
    let renders = 0

    function Page() {
      // Fail fast instead of re-suspending forever.
      if (++renders > 10) throw new Error('too many renders')
      const { data } = useSWR(key, fetcher, {
        suspense: true,
        allowSuspenseOnServer: true
      })
      return <p>{data}</p>
    }

    const html = await renderToStringAsync(
      <Suspense fallback={<p>loading</p>}>
        <Page />
      </Suspense>
    )
    expect(html).toContain('<p>data</p>')
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('should read allowSuspenseOnServer from SWRConfig', async () => {
    const key = createKey()
    let renders = 0

    function Page() {
      if (++renders > 10) throw new Error('too many renders')
      const { data } = useSWR(key, () => 'data', { suspense: true })
      return <p>{data}</p>
    }

    const html = await renderToStringAsync(
      <SWRConfig value={{ allowSuspenseOnServer: true }}>
        <Suspense fallback={<p>loading</p>}>
          <Page />
        </Suspense>
      </SWRConfig>
    )
    expect(html).toContain('<p>data</p>')
  })

  it('should report fetcher errors when allowSuspenseOnServer is enabled', async () => {
    const key = createKey()
    const fetcher = jest.fn(async () => {
      throw new Error('fetch failed')
    })
    const errors: string[] = []

    function Page() {
      const { data } = useSWR(key, fetcher, {
        suspense: true,
        allowSuspenseOnServer: true,
        shouldRetryOnError: false
      })
      return <p>{data}</p>
    }

    const html = await renderToStringAsync(
      <Suspense fallback={<p>loading</p>}>
        <Page />
      </Suspense>,
      error => {
        errors.push((error as Error).message)
      }
    )
    // React renders the fallback and leaves the boundary to the client.
    expect(html).toContain('<p>loading</p>')
    expect(errors).toEqual(['fetch failed'])
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('should not revalidate useSWRImmutable on server side', async () => {
    const key = createKey()
    const useData = () => useSWRImmutable(key, k => k)

    function Page() {
      const { data } = useData()
      return <p>{data || 'empty'}</p>
    }

    const html = renderToString(<Page />)
    expect(html).toContain('empty')
  })
})
