import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { SWRConfig } from 'swr'

// Metro can resolve a subpath via the main field in its own package.json.
const require = createRequire(import.meta.url)
const useSWRImmutable = require('../immutable').default

test('the native root and legacy subpath share the same SWR context', () => {
  function Page() {
    const { data } = useSWRImmutable('item', null)
    return createElement('span', null, data)
  }

  const config = { fallback: { item: 'from provider' } }
  const app = createElement(SWRConfig, { value: config }, createElement(Page))
  assert.equal(renderToString(app), '<span>from provider</span>')
})
