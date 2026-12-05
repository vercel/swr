import type { Middleware } from '../index'
import useSWR from '../index'
import { withMiddleware } from '../_internal'
import { IMMUTABLE_FALLBACK_REVALIDATION } from '../_internal/constants'

export const immutable: Middleware = useSWRNext => (key, fetcher, config) => {
  // Fallback data isn't stored in the cache. Let SWR revalidate once when it
  // has no cached or preloaded value, so immutable hooks can persist the result.
  const immutableConfig = config as typeof config & {
    [IMMUTABLE_FALLBACK_REVALIDATION]?: boolean
  }
  immutableConfig[IMMUTABLE_FALLBACK_REVALIDATION] = true

  // Always override all revalidate options.
  config.revalidateOnFocus = false
  config.revalidateIfStale = false
  config.revalidateOnReconnect = false
  config.refreshInterval = 0
  return useSWRNext(key, fetcher, config)
}

const useSWRImmutable = withMiddleware(useSWR, immutable)

export default useSWRImmutable
