import { flushSync } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dispatchDatabaseChangedEvent } from '#lib/db/events.ts'
import { createQuery } from '#lib/db/query/query.ts'

const REFETCH_INTERVAL_MS = 100

const changeTrack = (key: number) =>
	dispatchDatabaseChangedEvent({ storeName: 'tracks', operation: 'add', key })

describe('query refetch on database changes', () => {
	const fetcher = vi.fn<() => Promise<number>>()
	let rows: number
	let query: ReturnType<typeof createQuery<string, number>>
	let cleanup: () => void

	beforeEach(async () => {
		vi.useFakeTimers()

		rows = 0
		fetcher.mockImplementation(() => Promise.resolve(rows))

		cleanup = $effect.root(() => {
			query = createQuery({
				key: 'key',
				fetcher,
				onDatabaseChange: (_, { refetch }) => refetch(),
			})
		})
		await vi.advanceTimersByTimeAsync(0)
		flushSync()
		fetcher.mockClear()
	})

	afterEach(() => {
		cleanup()
		vi.useRealTimers()
		vi.resetAllMocks()
	})

	it('refetches immediately after a single change', async () => {
		rows = 1
		changeTrack(1)
		await vi.advanceTimersByTimeAsync(0)

		expect(fetcher).toHaveBeenCalledTimes(1)
		expect(query.value).toBe(1)
	})

	it('merges a burst of changes and ends up with the latest data', async () => {
		for (let i = 1; i <= 100; i += 1) {
			rows = i
			changeTrack(i)
		}
		await vi.advanceTimersByTimeAsync(REFETCH_INTERVAL_MS * 5)

		expect(fetcher).toHaveBeenCalledTimes(2)
		expect(query.value).toBe(100)
	})

	it('does not start a refetch while a slow one is running', async () => {
		const slow = Promise.withResolvers<number>()
		fetcher.mockReturnValueOnce(slow.promise)

		changeTrack(1)
		rows = 2
		changeTrack(2)
		await vi.advanceTimersByTimeAsync(REFETCH_INTERVAL_MS * 5)
		expect(fetcher).toHaveBeenCalledTimes(1)

		slow.resolve(1)
		await vi.advanceTimersByTimeAsync(0)
		expect(fetcher).toHaveBeenCalledTimes(2)
		expect(query.value).toBe(2)
	})

	it('drops the pending refetch once the query is destroyed', async () => {
		changeTrack(1)
		changeTrack(2)
		cleanup()
		await vi.advanceTimersByTimeAsync(REFETCH_INTERVAL_MS * 5)

		expect(fetcher).toHaveBeenCalledTimes(1)
	})
})
