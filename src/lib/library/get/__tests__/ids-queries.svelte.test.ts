import { flushSync } from 'svelte'
import { afterEach, expect, it, vi } from 'vitest'
import { dispatchDatabaseChangedEvent } from '#lib/db/events.ts'
import { initPageQueries } from '#lib/db/query/page-query.svelte.ts'
import { createLibraryItemKeysPageQuery } from '#lib/library/get/ids-queries.ts'

vi.mock('#lib/library/get/value.ts', () => ({
	preloadLibraryValue: vi.fn(),
}))

let cleanup: (() => void) | undefined

afterEach(() => {
	cleanup?.()
	vi.clearAllMocks()
})

it('updates the list when items are deleted', async () => {
	const fetcher = vi.fn(() => Promise.resolve([1, 2, 3, 4]))
	const query = await createLibraryItemKeysPageQuery('tracks', { key: 'tracks', fetcher })

	const seen: number[][] = []
	cleanup = $effect.root(() => {
		initPageQueries(() => ({ query }))
		$effect(() => {
			seen.push([...query.value])
		})
	})
	flushSync()

	dispatchDatabaseChangedEvent([
		{ storeName: 'tracks', operation: 'delete', key: 2 },
		{ storeName: 'tracks', operation: 'delete', key: 4 },
	])
	flushSync()

	expect(seen).toEqual([
		[1, 2, 3, 4],
		[1, 3],
	])
	expect(fetcher).toHaveBeenCalledTimes(1)
})
