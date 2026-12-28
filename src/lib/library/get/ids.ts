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

const hasNonEmptyAudioFile = (file: unknown): boolean =>
	typeof file === 'object' &&
	file !== null &&
	'size' in file &&
	typeof file.size === 'number' &&
	file.size > 0

const isMetadataOnlyDiscoveryTrack = (track: AppDB['tracks']['value']): boolean =>
	track.uuid.startsWith('discovery:') && !hasNonEmptyAudioFile(track.file)

const filterVisibleTrackIds = async (trackIds: number[]): Promise<number[]> => {
	const db = await getDatabase()
	const tracks = await Promise.all(trackIds.map((id) => db.get('tracks', id)))
	return trackIds.filter((_, index) => {
		const track = tracks[index]
		return Boolean(track && !isMetadataOnlyDiscoveryTrack(track))
	})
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
	const visibleNames = new Set<string>()
	if (store === 'albums' || store === 'artists') {
		// Finish this read before opening the entity index transaction below.
		const tracksTransaction = db.transaction('tracks', 'readonly')
		for await (const cursor of tracksTransaction.store) {
			const track = cursor.value
			if (isMetadataOnlyDiscoveryTrack(track)) continue
			if (store === 'albums') {
				visibleNames.add(track.album)
			} else {
				for (const artist of track.artists) visibleNames.add(artist)
			}
		}
	}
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
			if (isMetadataOnlyDiscoveryTrack(track)) continue
			if (searchTerm && searchFn && !searchFn(cursor.value, searchTerm)) continue
			data.push(trackId)
		}
	} else if (store === 'albums' || store === 'artists') {
		// Hide legacy artist/album rows created by older metadata-only imports.
		data = []
		for await (const cursor of storeIndex.iterate()) {
			if (options.signal?.aborted) break
			const entity = cursor.value as AppDB['albums']['value'] | AppDB['artists']['value']
			if (!visibleNames.has(entity.name)) continue
			if (searchTerm && searchFn && !searchFn(cursor.value, searchTerm)) continue
			data.push(cursor.primaryKey)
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

	return filterVisibleTrackIds(tracksIds)
}

export const dbGetArtistTracksIdsByName = async (artistName: string): Promise<number[]> => {
	const db = await getDatabase()
	const tracksIds = await db.getAllKeysFromIndex(
		'tracks',
		'artists',
		keyRangeOnly<'tracks', 'artists'>(artistName),
	)

	return filterVisibleTrackIds(tracksIds)
}
