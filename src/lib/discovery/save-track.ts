import { getDatabase } from '#lib/db/database.ts'
import {
	CURRENT_METADATA_VERSION,
	FAVORITE_PLAYLIST_ID,
	type ImageRecord,
	LEGACY_NO_NATIVE_DIRECTORY,
	type Track,
	UNKNOWN_ITEM,
	type UnknownTrack,
} from '#lib/db/entities.ts'
import { sha256Hex } from '#lib/helpers/hash.ts'
import { discoveryTrackUuid, hasStoredAudio } from '#lib/library/discovery-tracks.ts'
import { createImageRecord } from '#lib/library/scan-actions/scanner/steps/create-image-record.ts'
import { dbImportTrack } from '#lib/library/scan-actions/scanner/steps/import-track.ts'
import type { AudioExtension } from './audio-download.ts'
import { type DiscoverySong, getSongArtists, UNKNOWN_ALBUM, UNKNOWN_ARTIST } from './song.ts'

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are invalid in file names
const INVALID_FILE_CHARACTERS = /[<>:"/\\|?*\u0000-\u001f]/g
const WHITESPACE = /\s+/g
const MAX_FILE_PART_LENGTH = 72
const MAX_ARTWORK_BYTES = 12 * 1024 * 1024
const MAX_AUDIO_BYTES = 300 * 1024 * 1024
const DEFAULT_AUDIO_TYPE = 'audio/mp4'

export interface SongAudio {
	audio: Blob
	extension: AudioExtension
}

export interface DiscoveryTrackLibraryState {
	trackId: number
	isDownloaded: boolean
	isFavorite: boolean
}

const safeFilePart = (value: string): string =>
	value
		.replace(INVALID_FILE_CHARACTERS, ' ')
		.replace(WHITESPACE, ' ')
		.trim()
		.slice(0, MAX_FILE_PART_LENGTH) || 'Unknown'

const songUuid = (videoId: string): string => discoveryTrackUuid({ source: 'youtube', id: videoId })

const createAudioFile = (song: DiscoverySong, stored: SongAudio | undefined): File => {
	const extension = stored?.extension ?? 'm4a'
	const parts = [song.artist, song.title, song.videoId].map(safeFilePart)

	return new File(
		stored ? [stored.audio] : [],
		`${parts[0]} - ${parts[1]} [${parts[2]}].${extension}`,
		{ type: stored?.audio.type || DEFAULT_AUDIO_TYPE, lastModified: Date.now() },
	)
}

const assertAudioIsStorable = ({ audio }: SongAudio): void => {
	if (audio.size === 0) {
		throw new Error(m.discoveryErrorEmptyAudio())
	}

	if (audio.size > MAX_AUDIO_BYTES) {
		throw new Error(m.discoveryErrorTrackTooLarge())
	}
}

/** A track stays useful without its cover, so a failed fetch is not an error. */
const loadArtwork = async (url: string): Promise<ImageRecord | undefined> => {
	if (!url) {
		return undefined
	}

	try {
		const response = await fetch(url)
		if (!response.ok) {
			return undefined
		}

		const image = await response.blob()
		if (image.size === 0 || image.size > MAX_ARTWORK_BYTES) {
			return undefined
		}

		return await createImageRecord(image, await sha256Hex(image))
	} catch {
		return undefined
	}
}

const publicUrl = (url: string): string | undefined =>
	url.startsWith('https://') ? url : undefined

const createTrack = (
	song: DiscoverySong,
	stored: SongAudio | undefined,
	image: ImageRecord | undefined,
): UnknownTrack => {
	const file = createAudioFile(song, stored)
	const artists = getSongArtists(song)

	return {
		name: song.title,
		album: song.album || UNKNOWN_ITEM,
		artists: artists.length > 0 ? artists : [UNKNOWN_ITEM],
		year: song.year || UNKNOWN_ITEM,
		duration: song.duration / 1000,
		genre: song.genre ? [song.genre] : [],
		trackNo: 0,
		trackOf: 0,
		discNo: 0,
		discOf: 0,
		imageHash: image?.hash,
		artworkUrl: publicUrl(song.artwork),
		primaryColor: image?.primaryColor,
		metadataVersion: CURRENT_METADATA_VERSION,
		format: { codec: (stored?.extension ?? 'm4a').toUpperCase() },
		uuid: songUuid(song.videoId),
		file,
		scannedAt: Date.now(),
		fileName: file.name,
		directory: LEGACY_NO_NATIVE_DIRECTORY,
	}
}

const updateTrack = (
	existing: Track,
	song: DiscoverySong,
	stored: SongAudio | undefined,
	image: ImageRecord | undefined,
): UnknownTrack => {
	const artists = getSongArtists(song)
	const hasArtists = artists.length > 0 && song.artist !== UNKNOWN_ARTIST
	const updated: UnknownTrack = {
		...existing,
		name: song.title || existing.name,
		album: song.album && song.album !== UNKNOWN_ALBUM ? song.album : existing.album,
		artists: hasArtists ? artists : existing.artists,
		year: song.year || existing.year,
		duration: song.duration > 0 ? song.duration / 1000 : existing.duration,
		genre: song.genre ? [song.genre] : existing.genre,
		imageHash: image?.hash ?? existing.imageHash,
		artworkUrl: publicUrl(song.artwork) ?? existing.artworkUrl,
		primaryColor: image?.primaryColor ?? existing.primaryColor,
		metadataVersion: CURRENT_METADATA_VERSION,
	}

	if (!stored || hasStoredAudio(existing)) {
		return updated
	}

	const file = createAudioFile(song, stored)

	return {
		...updated,
		file,
		fileName: file.name,
		format: { codec: stored.extension.toUpperCase() },
	}
}

/**
 * Creates or refreshes the library record of a Discovery song. Without `stored` only
 * metadata is saved and playback keeps streaming; audio already on disk is never replaced.
 */
export const saveDiscoverySong = async (
	song: DiscoverySong,
	stored?: SongAudio,
): Promise<number> => {
	if (stored) {
		assertAudioIsStorable(stored)
	}

	const image = await loadArtwork(song.artwork)
	const db = await getDatabase()
	const existing = await db.getFromIndex('tracks', 'uuid', songUuid(song.videoId))
	const track = existing
		? updateTrack(existing, song, stored, image)
		: createTrack(song, stored, image)

	return dbImportTrack(track, existing?.id, image)
}

export const getSavedDiscoveryTrack = async (videoId: string): Promise<Track | undefined> => {
	const db = await getDatabase()

	return db.getFromIndex('tracks', 'uuid', songUuid(videoId))
}

export const getSavedDiscoveryTracks = async (): Promise<Track[]> => {
	const db = await getDatabase()
	const prefix = songUuid('')
	const tracks: Track[] = []
	for await (const cursor of db.transaction('tracks').store) {
		if (cursor.value.uuid.startsWith(prefix)) {
			tracks.push(cursor.value)
		}
	}

	return tracks.sort((a, b) => b.scannedAt - a.scannedAt)
}

export const getDiscoveryTrackStates = async (
	videoIds: readonly string[],
): Promise<Map<string, DiscoveryTrackLibraryState>> => {
	const states = new Map<string, DiscoveryTrackLibraryState>()
	if (videoIds.length === 0) {
		return states
	}

	const db = await getDatabase()
	await Promise.all(
		videoIds.map(async (videoId) => {
			const saved = await getSavedDiscoveryTrack(videoId)
			if (!saved) {
				return
			}

			const favorite = await db.getKeyFromIndex('playlistEntries', 'playlistTrack', [
				FAVORITE_PLAYLIST_ID,
				saved.id,
			])
			states.set(videoId, {
				trackId: saved.id,
				isDownloaded: hasStoredAudio(saved),
				isFavorite: favorite !== undefined,
			})
		}),
	)

	return states
}
