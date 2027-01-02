import { act } from 'react'
import { fireEvent, screen } from '@testing-library/react'
import useSWR, { preload } from 'swr'
import useSWRInfinite, { type SWRInfiniteResponse } from 'swr/infinite'
import {
  createKey,
  createResponse,
  renderWithConfig,
  renderWithGlobalCache
} from './utils'

it('refreshes a previously loaded offset page after a deletion while collapsed', async () => {
  const key = createKey()
  const pageSize = 2
  let notifications = ['welcome', 'deleted', 'reminder', 'summary']
  let setSize!: SWRInfiniteResponse<string[]>['setSize']
  let mutate!: SWRInfiniteResponse<string[]>['mutate']

  function Page() {
    const result = useSWRInfinite(
      index => [key, index * pageSize] as [string, number],
      ([, offset]) =>
        createResponse(notifications.slice(offset, offset + pageSize)),
      { initialSize: 2 }
    )
    setSize = result.setSize
    mutate = result.mutate

    return (
      <>
        <div data-testid="notifications">{result.data?.flat().join(',')}</div>
        <div>{result.isValidating ? 'validating' : 'idle'}</div>
      </>
    )
  }

  renderWithConfig(<Page />)
  await screen.findByText('welcome,deleted,reminder,summary')

  await act(async () => {
    await setSize(1)
  })
  await screen.findByText('welcome,deleted')
  await screen.findByText('idle')

  notifications = notifications.filter(item => item !== 'deleted')
  await act(async () => {
    await mutate(
      pages => pages?.map(page => page.filter(item => item !== 'deleted')),
      { revalidate: false }
    )
  })
  await screen.findByText('welcome')

  await act(async () => {
    await setSize(2)
  })
  await screen.findByText('idle')

  // The deletion shifts "reminder" onto page zero, leaving only "summary" on page one.
  const got = screen.getByTestId('notifications').textContent
  expect(got).toBe('welcome,reminder,summary')
})

it('should keep a locally appended replacement page when growing back to two pages', async () => {
  const key = createKey()
  const pages = ['first notification', 'deleted notification']
  let setSize: SWRInfiniteResponse<string>['setSize']
  let mutate: SWRInfiniteResponse<string>['mutate']

  function Page() {
    const result = useSWRInfinite(
      index => [key, index] as [string, number],
      ([, index]) => createResponse(pages[index]),
      { initialSize: 2, revalidateFirstPage: false }
    )
    setSize = result.setSize
    mutate = result.mutate
    return <div data-testid="notifications">{result.data?.join(', ')}</div>
  }

  renderWithConfig(<Page />)
  await screen.findByText('first notification, deleted notification')

  await act(() => setSize(1))
  await screen.findByText('first notification')

  pages[1] = 'replacement notification'
  await act(() =>
    mutate(current => current?.concat(pages[1]), { revalidate: false })
  )
  await screen.findByText('first notification, replacement notification')

  await act(() => setSize(2))
  const got = screen.getByTestId('notifications').textContent
  expect(got).toBe('first notification, replacement notification')
})

it('should not restore an optimistically deleted notification when shrinking the page count', async () => {
  const key = createKey()
  const pages = [['keep-1', 'delete-me'], ['keep-2']]
  const deleteNotification = async () => {
    pages[0] = ['keep-1']
    return createResponse(undefined)
  }
  let actions: Pick<SWRInfiniteResponse<string[]>, 'mutate' | 'setSize'>

  function Page() {
    const { data, mutate, setSize } = useSWRInfinite(
      index => [key, index] as [string, number],
      ([, index]: [string, number]) => createResponse(pages[index]),
      { initialSize: 2, revalidateFirstPage: false }
    )
    actions = { mutate, setSize }
    return <div>items:{data?.flat().join(',')}</div>
  }

  renderWithConfig(<Page />)
  await screen.findByText('items:keep-1,delete-me,keep-2')

  const { mutate, setSize } = actions
  await act(() =>
    mutate(deleteNotification, {
      optimisticData: [['keep-1'], ['keep-2']],
      populateCache: false,
      revalidate: false
    })
  )
  await screen.findByText('items:keep-1,keep-2')

  const resized = await act(() => setSize(1))
  const got = resized?.flat().join(',')
  expect(got).toBe('keep-1')
})

it('does not repopulate an invalidated infinite page from a preload started before deletion', async () => {
  const key = createKey()
  const getKey = (index: number): [string, number] => [key, index]
  const pages = [['keep', 'deleted'], ['older']]
  const fetcher = jest.fn(([, index]: [string, number]) =>
    createResponse(pages[index])
  )
  const firstPageKey = getKey(0)
  let mutate!: SWRInfiniteResponse<string[]>['mutate']
  let setSize!: SWRInfiniteResponse<string[]>['setSize']

  function Page() {
    const swr = useSWRInfinite(getKey, fetcher)
    const { data: firstPage } = useSWR<string[]>(firstPageKey, null)
    mutate = swr.mutate
    setSize = swr.setSize
    return (
      <>
        <div>loaded pages:{swr.data?.length ?? 0}</div>
        <div data-testid="cached-first-page">{firstPage?.join(',')}</div>
      </>
    )
  }

  renderWithGlobalCache(<Page />)
  await screen.findByText('loaded pages:1')

  // The preload snapshots the server response before the deletion, but it
  // does not finish until the list starts loading another page.
  pages[0] = ['keep', 'deleted', 'new']
  let finishPreload!: () => void
  fetcher.mockImplementationOnce(([, index]) => {
    const snapshot = pages[index]
    return new Promise(resolve => {
      finishPreload = () => resolve(snapshot)
    })
  })
  const pendingPreload = preload(firstPageKey, fetcher)

  pages[0] = ['keep', 'new']
  await act(async () => {
    await mutate(
      current => current?.map(page => page.filter(item => item !== 'deleted')),
      { revalidate: false }
    )
  })

  await act(async () => {
    const resize = setSize(2)
    finishPreload()
    await pendingPreload
    await resize
  })
  await screen.findByText('loaded pages:2')

  const got = screen.getByTestId('cached-first-page').textContent
  expect(got).toBe('keep,new')
})

it('keeps the newer first page when shrinking again after overlapping resizes', async () => {
  const key = createKey()
  let finishShrink!: (page: string) => void
  let finishExpand!: (page: string) => void
  const shrinkResponse = new Promise<string>(resolve => {
    finishShrink = resolve
  })
  const expandResponse = new Promise<string>(resolve => {
    finishExpand = resolve
  })
  const fetchFirstPage = jest
    .fn(() => createResponse('newer first'))
    .mockResolvedValueOnce('original first')
    .mockReturnValueOnce(shrinkResponse)
    .mockReturnValueOnce(expandResponse)

  function Page() {
    const { data, isValidating, mutate, setSize } = useSWRInfinite(
      index => [key, index] as [string, number],
      ([, index]) =>
        index === 0 ? fetchFirstPage() : createResponse('second'),
      { initialSize: 2 }
    )
    return (
      <>
        <div data-testid="pages">{data?.join(', ')}</div>
        <div>{isValidating ? 'refreshing' : 'idle'}</div>
        <button
          onClick={() =>
            mutate(['edited first', 'second'], { revalidate: false })
          }
        >
          edit first page
        </button>
        <button onClick={() => setSize(1)}>show one page</button>
        <button onClick={() => setSize(2)}>show two pages</button>
      </>
    )
  }

  renderWithConfig(<Page />)
  await screen.findByText('original first, second')
  fireEvent.click(screen.getByText('edit first page'))
  await screen.findByText('edited first, second')

  fireEvent.click(screen.getByText('show one page'))
  fireEvent.click(screen.getByText('show two pages'))
  await act(async () => {
    finishShrink('older first')
  })
  await act(async () => {
    finishExpand('newer first')
  })
  await screen.findByText('newer first, second')

  fireEvent.click(screen.getByText('show one page'))
  // Read what the resize displays before its first-page revalidation settles.
  const got = screen.getByTestId('pages').textContent
  await screen.findByText('idle')
  expect(got).toBe('newer first')
})
