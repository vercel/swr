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
  getTimestamp,
  noop,
  cache as defaultCache
} from '../_internal'
import type {
  BareFetcher,
  SWRHook,
  MutatorCallback,
  MutatorOptions,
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
    const compareRef = useRef(config.compare)
    useIsomorphicLayoutEffect(() => {
      compareRef.current = config.compare
    })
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
        const {
          _i: forceRevalidateAll,
          _r: shouldRevalidatePage,
          _s: stalePages
        } = get()
        const invalidatedAt = stalePages?.invalidatedAt
        const startedAt = getTimestamp()
        let nextStalePage = stalePages?.start ?? -1
        // Capture the cache's unload generation (bumped by every `unload()`
        // call) so page responses that resolve after an unload are not
        // written back to the cleared cache.
        const state = SWRGlobalState.get(cache) as GlobalState
        const unloadGeneration = state[8]
        const canWritePages = () => {
          const current = get()
          return (
            state[8] === unloadGeneration &&
            current._q === startedAt &&
            current._s?.invalidatedAt === invalidatedAt
          )
        }
        set({ _r: UNDEFINED, _q: startedAt })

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
          const isStalePage =
            stalePages && i >= stalePages.start && i < stalePages.end
          // should fetch (or revalidate) if:
          // - `revalidateAll` is enabled
          // - `mutate()` called
          // - the cache is missing or was invalidated by a local mutation
          // - it's the first page and it's not the initial render
          // - `revalidateOnMount` is enabled and it's on mount
          // - cache for that page has changed
          const shouldFetchPage =
            revalidateAll ||
            forceRevalidateAll ||
            isUndefined(pageData) ||
            isStalePage ||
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
            if (isStalePage && i === nextStalePage) nextStalePage++
            const revalidate = async () => {
              const preload = PRELOAD[pageKey]
              if (preload) delete PRELOAD[pageKey]
              if (
                preload &&
                (!isStalePage || preload[1] >= stalePages.invalidatedAt)
              ) {
                pageData = await preload[0]
              } else {
                if (preload) void Promise.resolve(preload[0]).catch(noop)
                pageData = await fn(pageArg)
              }
              if (canWritePages()) {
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
            if (isStalePage) pageData = cacheData?.[i] as Data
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
        if (canWritePages()) {
          const context: SWRInfiniteCacheValue<Data> = {
            _i: UNDEFINED,
            _m: Math.max(get()._m ?? 0, data.length)
          }
          if (stalePages && nextStalePage > stalePages.start) {
            context._s = { ...stalePages, start: nextStalePage }
          }
          set(context)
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

        if (!arguments.length) return swr.mutate()

        const mutationOptions: MutatorOptions<Data[], T> = {
          ...options,
          revalidate: shouldRevalidate
        }
        const populateCache =
          'populateCache' in options ? options.populateCache : true
        if (!shouldRevalidate) {
          const invalidatePages = (
            current: Data[] | undefined,
            updated: Data[]
          ) => {
            if (!Array.isArray(current)) return updated

            const updatedLength = updated?.length ?? 0
            const firstDifference = current.findIndex(
              (page, index) => !compareRef.current(page, updated?.[index])
            )
            const firstChangedPage =
              firstDifference >= 0
                ? firstDifference
                : Math.min(current.length, updatedLength)
            if (firstDifference < 0 && current.length === updatedLength) {
              return updated
            }

            const { _m: loadedPages, _s: stalePages } = get()
            const pending = stalePages && stalePages.start < stalePages.end
            // Include hidden pages because a local edit can shift their contents.
            set({
              _s: {
                start: pending
                  ? Math.min(firstChangedPage, stalePages.start)
                  : firstChangedPage,
                end: Math.max(
                  current.length,
                  updatedLength,
                  loadedPages ?? 0,
                  pending ? stalePages.end : 0
                ),
                invalidatedAt: getTimestamp()
              }
            })
            return updated
          }
          const { optimisticData } = options
          if (!isUndefined(optimisticData)) {
            mutationOptions.optimisticData = (committed, displayed) =>
              invalidatePages(
                displayed,
                isFunction(optimisticData)
                  ? optimisticData(committed, displayed)
                  : optimisticData
              )
          }
          if (populateCache) {
            mutationOptions.populateCache = (result, current) =>
              invalidatePages(
                current,
                isFunction(populateCache)
                  ? populateCache(result, current)
                  : (result as Data[])
              )
          }
        }
        return swr.mutate(data, mutationOptions)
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
        const [, changeSize] = createCacheHelper<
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

        changeSize({ _l: size })
        lastPageSizeRef.current = size

        // Calculate the page data after the size change.
        const data: Data[] = []
        const [getInfiniteCache] = createCacheHelper<
          Data,
          SWRInfiniteCacheValue<Data[], any>
        >(cache, infiniteKey)
        const { data: cachedPages, _s: stalePages } = getInfiniteCache()
        let previousPageData = null
        for (let i = 0; i < size; ++i) {
          const [pageKey] = serialize(getKey(i, previousPageData))
          const [getCache] = createCacheHelper<
            Data,
            SWRInfiniteCacheValue<Data, any>
          >(cache, pageKey)
          // Keep the latest aggregate data in view until stale pages are fetched.
          const pageData =
            stalePages && i >= stalePages.start && i < stalePages.end
              ? cachedPages?.[i]
              : pageKey
                ? getCache().data
                : UNDEFINED

          if (isUndefined(pageData)) {
            return mutate(cachedPages)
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
