import type { IDBPIndex } from 'idb'
import { type AppDB, type AppIndexNames, getDatabase } from '#lib/db/database.ts'
import { keyRangeOnly, keyRangePrefix } from '#lib/db/key-range.ts'
import type { LibraryStoreName } from '../types.ts'

export type SortOrder = 'asc' | 'desc'
export type LibraryItemSortKey<Store extends LibraryStoreName> = Exclude<
	AppIndexNames<Store>,
	symbol
>

export interface GetLibraryItemIdsOptions<Store extends LibraryStoreName> {
	sort: LibraryItemSortKey<Store>
	order?: SortOrder
	searchTerm?: string
	searchFn?: (value: AppDB[Store]['value'], term: string) => boolean
	signal?: AbortSignal
}

type GetLibraryItemIdsIndex<Store extends LibraryStoreName> = IDBPIndex<
	AppDB,
	[Store],
	Store,
	keyof AppDB[Store]['indexes'] & string
>

const getLibraryItemIdsWithSearchSlow = async <Store extends LibraryStoreName>(
	storeIndex: GetLibraryItemIdsIndex<Store>,
	searchTerm: string,
	searchFn: (value: AppDB[Store]['value'], term: string) => boolean,
	signal: AbortSignal | undefined,
) => {
	const data: number[] = []

	for await (const cursor of storeIndex.iterate()) {
		if (signal?.aborted) {
			break
		}

		if (searchFn(cursor.value, searchTerm)) {
			data.push(cursor.primaryKey)
		}
	}

	return data
}

export const getLibraryItemIds = async <Store extends LibraryStoreName>(
	store: Store,
	options: GetLibraryItemIdsOptions<Store>,
): Promise<number[]> => {
	const db = await getDatabase()
	const storeIndex = db.transaction(store).store.index(options.sort)

	const { searchTerm, searchFn } = options

	let data: number[]
	if (store === 'tracks') {
		// Discovery playlist imports are metadata-only until explicitly downloaded.
		// Keep those records available to playlist queries without exposing them in
		// ordinary Library track lists.
		data = []
		const seenTrackIds = new Set<number>()
		for await (const cursor of storeIndex.iterate()) {
			if (options.signal?.aborted) break
			const trackId = cursor.primaryKey
			if (seenTrackIds.has(trackId)) continue
			seenTrackIds.add(trackId)
			const track = cursor.value as AppDB['tracks']['value']
			const metadataOnlyDiscovery =
				track.uuid.startsWith('discovery:') &&
				!(track.file instanceof Blob && track.file.size > 0)
			if (metadataOnlyDiscovery) continue
			if (searchTerm && searchFn && !searchFn(cursor.value, searchTerm)) continue
			data.push(trackId)
		}
	} else if (searchTerm && searchFn) {
		data = await getLibraryItemIdsWithSearchSlow(
			storeIndex,
			searchTerm,
			searchFn,
			options.signal,
		)
	} else {
		// Fast path
		data = await db.getAllKeysFromIndex(store, options.sort)
	}

	if (options.order === 'desc') {
		data.reverse()
	}

	return data
}

export const dbGetAlbumTracksIdsByName = async (albumName: string): Promise<number[]> => {
	const db = await getDatabase()
	const tracksIds = await db.getAllKeysFromIndex(
		'tracks',
		'byAlbumSorted',
		keyRangePrefix<'tracks', 'byAlbumSorted'>([albumName]),
	)

	return tracksIds
}

export const dbGetArtistTracksIdsByName = async (artistName: string): Promise<number[]> => {
	const db = await getDatabase()
	const tracksIds = await db.getAllKeysFromIndex(
		'tracks',
		'artists',
		keyRangeOnly<'tracks', 'artists'>(artistName),
	)

	return tracksIds
}
