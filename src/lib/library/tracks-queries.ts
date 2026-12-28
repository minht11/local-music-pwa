import { getDatabase } from '#lib/db/database.ts'
import { createPageQuery, type PageQueryResult } from '#lib/db/query/page-query.svelte.ts'

export const createTracksCountPageQuery = (): Promise<PageQueryResult<number>> =>
	createPageQuery({
		key: [],
		fetcher: async () => {
			const db = await getDatabase()
			const tx = db.transaction('tracks', 'readonly')
			let count = 0

			for await (const cursor of tx.store) {
				const track = cursor.value
				const metadataOnlyDiscovery =
					track.uuid.startsWith('discovery:') &&
					!(track.file instanceof Blob && track.file.size > 0)
				if (!metadataOnlyDiscovery) count += 1
			}

			return count
		},
		onDatabaseChange: (changes, { refetch }) => {
			if (changes.some((change) => change.storeName === 'tracks')) {
				void refetch()
			}
		},
	})
