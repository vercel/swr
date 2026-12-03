import useSWR from 'swr'
import { expectType } from '../utils'

declare module 'swr' {
  interface SWRGlobalConfig {
    suspense: true
  }
}

export function useTestSuspense() {
  const { data } = useSWR('/api', (k: string) => Promise.resolve(k))
  expectType<string>(data)
}

export function useConditionalSuspense(key: string | undefined) {
  const { data } = useSWR(key, (k: string) => Promise.resolve(k))
  // @ts-expect-error Global Suspense does not start a request for an undefined key.
  expectType<string>(data)
  const active = useSWR<string>(['/api'] as const, () => 'value')
  expectType<string>(active.data)
}
