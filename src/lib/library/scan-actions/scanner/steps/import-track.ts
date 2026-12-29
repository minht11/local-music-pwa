import { getDatabase } from '#lib/db/database.ts'
import {
	type Album,
	type Artist,
	type ImageRecord,
	type Track,
	UNKNOWN_ITEM,
	type UnknownTrack,
} from '#lib/db/entities.ts'
import { type DatabaseChangeDetails, dispatchDatabaseChangedEvent } from '#lib/db/events.ts'
import { dbDeleteOrphanedImagesWithTx } from '#lib/library/artwork/images.ts'
import { isMetadataOnlyTrack } from '#lib/library/discovery-tracks.ts'
import {
	dbRemoveUnusedAlbumsWithTx,
	dbRemoveUnusedArtistsWithTx,
	type TrackOperationsTransaction,
} from '#lib/library/remove.ts'

/** Keeps the cover of an album until none of its tracks has it anymore. */
const getAlbumImageHash = async (
	tx: TrackOperationsTransaction,
	album: Album | undefined,
	track: Track,
): Promise<string | undefined> => {
	if (!album?.imageHash || album.imageHash === track.imageHash || !track.imageHash) {
		return album?.imageHash ?? track.imageHash
	}

	const albumTracks = await tx.objectStore('tracks').index('album').getAll(album.name)

	return albumTracks.some(({ imageHash }) => imageHash === album.imageHash)
		? album.imageHash
		: track.imageHash
}

const dbImportAlbum = async (tx: TrackOperationsTransaction, track: Track) => {
	const albumName = track.album

	const store = tx.objectStore('albums')

	const existingAlbum = await store.index('name').get(albumName)
	const imageHash = await getAlbumImageHash(tx, existingAlbum, track)
	const updatedAlbum: Omit<Album, 'id'> = existingAlbum
		? {
				...existingAlbum,
				artists: [...new Set([...existingAlbum.artists, ...track.artists])].filter(
					(artist) => artist !== UNKNOWN_ITEM,
				),
				year: existingAlbum.year ?? track.year,
				imageHash,
				// Drop any legacy inline blob once the album points at the images store.
				image: imageHash ? undefined : existingAlbum.image,
			}
		: {
				uuid: crypto.randomUUID(),
				name: albumName,
				artists: track.artists,
				year: track.year,
				imageHash,
			}

	const albumId = await store.put(updatedAlbum as Album)

	const change: DatabaseChangeDetails = {
		storeName: 'albums',
		key: albumId,
		operation: existingAlbum ? 'update' : 'add',
	}

	return change
}

const dbImportArtist = async (tx: TrackOperationsTransaction, artistName: string) => {
	const store = tx.objectStore('artists')

	const existingArtistId = await store.index('name').getKey(artistName)
	if (existingArtistId) {
		return
	}

	const newArtist: Omit<Artist, 'id'> = {
		name: artistName,
		uuid: crypto.randomUUID(),
	}

	const artistId = await store.put(newArtist as Artist)

	const change: DatabaseChangeDetails = {
		storeName: 'artists',
		key: artistId,
		operation: 'add',
	}

	return change
}

const dbImportArtists = (tx: TrackOperationsTransaction, artistNames: string[]) =>
	Promise.all(artistNames.map(async (artist) => dbImportArtist(tx, artist)))

const dbPutImageIfAbsentWithTx = async (
	tx: TrackOperationsTransaction,
	imageRecord: ImageRecord,
): Promise<DatabaseChangeDetails | undefined> => {
	const store = tx.objectStore('images')

	// If the image already exists, we can skip writing it again.
	if (await store.getKey(imageRecord.hash)) {
		return undefined
	}

	await store.put(imageRecord)

	return {
		storeName: 'images',
		key: imageRecord.hash,
		operation: 'add',
	}
}

/** @public */
export const dbImportTrack = async (
	metadata: UnknownTrack,
	existingTrackId: number | undefined,
	imageRecord?: ImageRecord,
): Promise<number> => {
	const db = await getDatabase()
	const tx = db.transaction(
		['tracks', 'albums', 'artists', 'playlistEntries', 'playHistory', 'images'],
		'readwrite',
	)

	const tracksStore = tx.objectStore('tracks')

	// Captured before overwriting, so that whatever only the old tags referred to
	// can be removed.
	const previousTrack =
		existingTrackId === undefined ? undefined : await tracksStore.get(existingTrackId)

	const record =
		existingTrackId === undefined
			? metadata
			: ({ ...metadata, id: existingTrackId } satisfies Track)

	const imageChange = imageRecord ? await dbPutImageIfAbsentWithTx(tx, imageRecord) : undefined

	const trackId = await tracksStore.put(record as Track)
	const track: Track = {
		...metadata,
		id: trackId,
	}

	let albumChange: DatabaseChangeDetails | undefined
	let artistsChanges: (DatabaseChangeDetails | undefined)[] = []

	// Metadata-only Discovery entries belong to their playlist, not the Library.
	// Create artist and album entities only when the track has real offline audio.
	if (!isMetadataOnlyTrack(metadata)) {
		const [nextAlbumChange, nextArtistsChanges] = await Promise.all([
			dbImportAlbum(tx, track),
			dbImportArtists(tx, track.artists),
		])
		albumChange = nextAlbumChange
		artistsChanges = nextArtistsChanges
	}

	// Index counts now reflect the new track, so rows nothing else points at are orphaned.
	const orphanChanges: DatabaseChangeDetails[] = []
	if (previousTrack) {
		const removedAlbums = await dbRemoveUnusedAlbumsWithTx(tx, [previousTrack.album])
		const removedArtists = await dbRemoveUnusedArtistsWithTx(tx, previousTrack.artists)
		const removedImages = await dbDeleteOrphanedImagesWithTx(
			{
				tracksByImage: tx.objectStore('tracks').index('imageHash'),
				albumsByImage: tx.objectStore('albums').index('imageHash'),
				imagesStore: tx.objectStore('images'),
			},
			[previousTrack.imageHash, ...removedAlbums.imageHashes],
		)
		orphanChanges.push(...removedAlbums.changes, ...removedArtists, ...removedImages)
	}

	await tx.done

	dispatchDatabaseChangedEvent([
		{
			storeName: 'tracks',
			key: trackId,
			operation: existingTrackId === undefined ? 'add' : 'update',
		},
		albumChange,
		...artistsChanges,
		imageChange,
		...orphanChanges,
	])

	return trackId
}
