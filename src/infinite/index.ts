// We have to several type castings here because `useSWRInfinite` is a special
// hook where `key` and return type are not like the normal `useSWR` types.

import { useRef, useCallback } from 'react'
import type { SWRConfig } from '../index'
import useSWR from '../index'
import {
  isUndefined,
  isFunction,
  UNDEFINED,
  createCacheHelper,
  useIsomorphicLayoutEffect,
  serialize,
  withMiddleware,
  INFINITE_PREFIX,
  SWRGlobalState,
  cache as defaultCache
} from '../_internal'
import type {
  BareFetcher,
  SWRHook,
  MutatorCallback,
  Middleware,
  GlobalState
} from '../_internal'
import type {
  SWRInfiniteConfiguration,
  SWRInfiniteResponse,
  SWRInfiniteHook,
  SWRInfiniteKeyLoader,
  SWRInfiniteFetcher,
  SWRInfiniteCacheValue,
  SWRInfiniteCompareFn,
  SWRInfiniteKeyedMutator,
  SWRInfiniteMutatorOptions
} from './types'
import { useSyncExternalStore } from 'use-sync-external-store/shim'
import { getFirstPageKey } from './serialize'

const EMPTY_PROMISE = Promise.resolve() as Promise<undefined>

export { unstable_serialize } from './serialize'

export const infinite = (<Data, Error>(useSWRNext: SWRHook) =>
  (
    getKey: SWRInfiniteKeyLoader,
    fn: BareFetcher<Data> | null,
    config: Omit<typeof SWRConfig.defaultValue, 'fetcher'> &
      Omit<SWRInfiniteConfiguration<Data, Error>, 'fetcher'>
  ) => {
    const didMountRef = useRef<boolean>(false)
    const {
      cache,
      initialSize = 1,
      revalidateAll = false,
      persistSize = false,
      revalidateFirstPage = true,
      revalidateOnMount = false,
      parallel = false
    } = config
    const [, , , PRELOAD] = SWRGlobalState.get(defaultCache) as GlobalState

    // The serialized key of the first page. This key will be used to store
    // metadata of this SWR infinite hook.
    let infiniteKey: string | undefined
    try {
      infiniteKey = getFirstPageKey(getKey)
      if (infiniteKey) infiniteKey = INFINITE_PREFIX + infiniteKey
    } catch (err) {
      // Not ready yet.
    }

    const [get, set, subscribeCache] = createCacheHelper<
      Data,
      SWRInfiniteCacheValue<Data, any>
    >(cache, infiniteKey)

    const getSnapshot = useCallback(() => {
      const size = isUndefined(get()._l) ? initialSize : get()._l
      return size
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cache, infiniteKey, initialSize])
    useSyncExternalStore(
      useCallback(
        (callback: () => void) => {
          if (infiniteKey)
            return subscribeCache(infiniteKey, () => {
              callback()
            })
          return () => {}
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [cache, infiniteKey]
      ),
      getSnapshot,
      getSnapshot
    )

    const resolvePageSize = useCallback((): number => {
      const cachedPageSize = get()._l
      return isUndefined(cachedPageSize) ? initialSize : cachedPageSize

      // `cache` isn't allowed to change during the lifecycle
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [infiniteKey, initialSize])
    // keep the last page size to restore it with the persistSize option
    const lastPageSizeRef = useRef<number>(resolvePageSize())

    // When the page key changes, we reset the page size if it's not persisted
    useIsomorphicLayoutEffect(() => {
      if (!didMountRef.current) {
        didMountRef.current = true
        return
      }

      if (infiniteKey) {
        // If the key has been changed, we keep the current page size if persistSize is enabled
        // Otherwise, we reset the page size to cached pageSize
        set({ _l: persistSize ? lastPageSizeRef.current : resolvePageSize() })
      }

      // `initialSize` isn't allowed to change during the lifecycle
    }, [infiniteKey, cache])

    // Needs to check didMountRef during mounting, not in the fetcher
    const shouldRevalidateOnMount = revalidateOnMount && !didMountRef.current

    // Actual SWR hook to load all pages in one fetcher.
    const swr = useSWRNext(
      infiniteKey,
      async key => {
        // get the revalidate context
        const cleared = get()._cleared
        const forceRevalidateAll = get()._i
        const shouldRevalidatePage = get()._r
        // Capture the cache's unload generation (bumped by every `unload()`
        // call) so page responses that resolve after an unload are not
        // written back to the cleared cache.
        const state = SWRGlobalState.get(cache) as GlobalState
        const unloadGeneration = state[8]
        const unloadedDuringRequest = () => state[8] !== unloadGeneration
        set({ _r: UNDEFINED })

        // return an array of page data
        const data: Data[] = []

        const pageSize = resolvePageSize()
        const [getCache] = createCacheHelper<
          Data,
          SWRInfiniteCacheValue<Data[], any>
        >(cache, key)
        const cacheData = getCache().data

        const revalidators = []

        let previousPageData = null
        for (let i = 0; i < pageSize; ++i) {
          const [pageKey, pageArg] = serialize(
            getKey(i, parallel ? null : previousPageData)
          )

          if (!pageKey) {
            // `pageKey` is falsy, stop fetching new pages.
            break
          }

          const [getSWRCache, setSWRCache] = createCacheHelper<
            Data,
            SWRInfiniteCacheValue<Data, any>
          >(cache, pageKey)

          // Get the cached page data.
          let pageData = getSWRCache().data as Data
          // should fetch (or revalidate) if:
          // - `revalidateAll` is enabled
          // - `mutate()` called
          // - the cache is missing
          // - it's the first page and it's not the initial render
          // - `revalidateOnMount` is enabled and it's on mount
          // - cache for that page has changed
          const shouldFetchPage =
            revalidateAll ||
            forceRevalidateAll ||
            (cleared &&
              !isUndefined(cleared.from) &&
              i >= cleared.from &&
              i < cleared.size) ||
            isUndefined(pageData) ||
            (revalidateFirstPage && !i && !isUndefined(cacheData)) ||
            shouldRevalidateOnMount ||
            (cacheData &&
              !isUndefined(cacheData[i]) &&
              !config.compare(cacheData[i], pageData))
          if (
            fn &&
            (typeof shouldRevalidatePage === 'function'
              ? shouldRevalidatePage(pageData, pageArg)
              : shouldFetchPage)
          ) {
            const revalidate = async () => {
              const hasPreloadedRequest = pageKey in PRELOAD
              if (!hasPreloadedRequest) {
                pageData = await fn(pageArg)
              } else {
                const req = PRELOAD[pageKey]
                // delete the preload cache key before resolving it
                // in case there's an error
                delete PRELOAD[pageKey]
                // get the page data from the preload cache
                pageData = await req
              }
              if (!unloadedDuringRequest()) {
                setSWRCache({ data: pageData, _k: pageArg })
              }
              data[i] = pageData
            }
            if (parallel) {
              revalidators.push(revalidate)
            } else {
              await revalidate()
            }
          } else {
            data[i] = pageData
          }
          if (!parallel) {
            previousPageData = pageData
          }
        }

        // flush all revalidateions in parallel
        if (parallel) {
          await Promise.all(revalidators.map(r => r()))
        }

        // once we executed the data fetching based on the context, clear the
        // context. Skipped after an unload so the cleared meta entry isn't
        // re-created.
        if (!unloadedDuringRequest()) {
          // A refresh at size zero has no visible pages to fetch. Revalidate
          // those pages once as they return, without clearing shared page data.
          if (cleared && get()._cleared === cleared) {
            if (!pageSize && forceRevalidateAll) {
              set({ _cleared: { size: cleared.size, from: 0 } })
            } else if (pageSize) {
              const from = Math.max(cleared.from ?? cleared.size, data.length)
              set({
                _cleared:
                  from < cleared.size ? { size: cleared.size, from } : UNDEFINED
              })
            }
          }
          set({ _i: UNDEFINED })
        }

        // return the data
        return data
      },
      config
    )

    const mutate = useCallback(
      // eslint-disable-next-line func-names
      function <T = Data[]>(
        data?:
          | undefined
          | Data[]
          | Promise<Data[] | undefined>
          | MutatorCallback<Data[]>,
        opts?: undefined | boolean | SWRInfiniteMutatorOptions<Data[], T>
      ) {
        // When passing as a boolean, it's explicitly used to disable/enable
        // revalidation.
        const options =
          typeof opts === 'boolean' ? { revalidate: opts } : opts || {}

        // Default to true.
        const shouldRevalidate = options.revalidate !== false

        // It is possible that the key is still falsy.
        if (!infiniteKey) return EMPTY_PROMISE
        if (shouldRevalidate) {
          if (!isUndefined(data)) {
            // We only revalidate the pages that are changed
            set({ _i: false, _r: options.revalidate })
          } else {
            // Calling `mutate()`, we revalidate all pages
            set({ _i: true, _r: options.revalidate })
          }
        }

        return arguments.length
          ? swr.mutate(data, { ...options, revalidate: shouldRevalidate })
          : swr.mutate()
      },
      // swr.mutate is always the same reference
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [infiniteKey, cache]
    )
    // Extend the SWR API

    const setSize = useCallback(
      (arg: number | ((size: number) => number)) => {
        // It is possible that the key is still falsy.
        if (!infiniteKey) return EMPTY_PROMISE
        const [getSizeCache, changeSize] = createCacheHelper<
          Data,
          SWRInfiniteCacheValue<Data, any>
        >(cache, infiniteKey)
        let size
        if (isFunction(arg)) {
          size = arg(resolvePageSize())
        } else if (typeof arg == 'number') {
          size = arg
        }
        if (typeof size != 'number') return EMPTY_PROMISE

        // A second clear during a partial reload must keep the remaining pages.
        const previousSize = resolvePageSize()
        if (size === 0 && previousSize > 0 && !getSizeCache()._cleared) {
          changeSize({ _l: size, _cleared: { size: previousSize } })
        } else {
          changeSize({ _l: size })
        }
        lastPageSizeRef.current = size

        // Calculate the page data after the size change.
        const data: Data[] = []
        const [getInfiniteCache] = createCacheHelper<
          Data,
          SWRInfiniteCacheValue<Data[], any>
        >(cache, infiniteKey)
        let previousPageData = null
        for (let i = 0; i < size; ++i) {
          const [pageKey] = serialize(getKey(i, previousPageData))
          const [getCache] = createCacheHelper<
            Data,
            SWRInfiniteCacheValue<Data, any>
          >(cache, pageKey)
          // Get the cached page data.
          const pageData = pageKey ? getCache().data : UNDEFINED

          // Call `mutate` with infinte cache data if we can't get it from the page cache.
          if (isUndefined(pageData)) {
            return mutate(getInfiniteCache().data)
          }

          data.push(pageData)
          previousPageData = pageData
        }
        return mutate(data)
      },
      // exclude getKey from the dependencies, which isn't allowed to change during the lifecycle
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [infiniteKey, cache, mutate, resolvePageSize]
    )

    // Use getter functions to avoid unnecessary re-renders caused by triggering
    // all the getters of the returned swr object.
    return {
      size: resolvePageSize(),
      setSize,
      mutate,
      get data() {
        return swr.data
      },
      get error() {
        return swr.error
      },
      get isValidating() {
        return swr.isValidating
      },
      get isLoading() {
        return swr.isLoading
      }
    }
  }) as unknown as Middleware

const useSWRInfinite = withMiddleware(useSWR, infinite) as SWRInfiniteHook

export default useSWRInfinite

export {
  SWRInfiniteConfiguration,
  SWRInfiniteResponse,
  SWRInfiniteHook,
  SWRInfiniteKeyLoader,
  SWRInfiniteFetcher,
  SWRInfiniteCompareFn,
  SWRInfiniteKeyedMutator,
  SWRInfiniteMutatorOptions
}
