import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { getDatabase } from '#lib/db/database.ts'

const deleteDatabase = (name: string): Promise<void> =>
	new Promise((resolve, reject) => {
		const request = indexedDB.deleteDatabase(name)
		request.onsuccess = () => resolve()
		request.onerror = () => reject(request.error ?? new Error('Deletion failed'))
	})

describe('getDatabase', () => {
	it('shares one connection', async () => {
		expect(await getDatabase()).toBe(await getDatabase())
	})

	it('gives way to other tabs and reconnects afterwards', async () => {
		const original = await getDatabase()

		await deleteDatabase(original.name)
		const reopened = await getDatabase()

		expect(reopened).not.toBe(original)
		expect(await reopened.count('tracks')).toBe(0)
	})
})
