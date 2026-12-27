import { getDatabase } from '#lib/db/database.ts'
import { sha256Hex } from '#lib/helpers/hash.ts'
import { createImageRecord } from '#lib/library/scan-actions/scanner/steps/create-image-record.ts'
import { dbImportTrack } from '#lib/library/scan-actions/scanner/steps/import-track.ts'
import {
	CURRENT_METADATA_VERSION,
	FAVORITE_PLAYLIST_ID,
	type ImageRecord,
	LEGACY_NO_NATIVE_DIRECTORY,
	UNKNOWN_ITEM,
	type UnknownTrack,
} from '#lib/library/types.ts'

const INVALID_FILE_CHARACTERS = /[<>:"/\\|?*\u0000-\u001f]/g
const WHITESPACE = /\s+/g
const ARTIST_SEPARATOR = /\s*[,&;]\s*/

export interface DiscoveryDownload {
	id: string
	source: 'audius' | 'apple' | 'youtube'
	name: string
	artist: string
	album?: string
	year?: string
	genre?: string
	duration: number
	artwork?: string
	audioData: string
	mimeType: string
	extension: 'mp3' | 'm4a' | 'webm' | 'opus' | 'ogg' | 'flac' | 'aac'
	previewOnly?: boolean
}

export interface DiscoveryTrackLibraryState {
	trackId: number
	isDownloaded: boolean
	isFavorite: boolean
	playlistCount: number
}

const hasNonEmptyAudioBlob = (value: unknown): value is Blob =>
	typeof value === 'object' &&
	value !== null &&
	'size' in value &&
	typeof value.size === 'number' &&
	value.size > 0

const safeFilePart = (value: string): string =>
	value.replace(INVALID_FILE_CHARACTERS, ' ').replace(WHITESPACE, ' ').trim().slice(0, 72) ||
	'Unknown'

export const discoveryTrackUuid = (item: Pick<DiscoveryDownload, 'id' | 'source'>): string =>
	`discovery:${item.source}:${item.id}`

const decodeAudio = (encoded: string, mimeType: string): Blob => {
	const binary = atob(encoded)
	const bytes = new Uint8Array(binary.length)
	for (let offset = 0; offset < binary.length; offset += 32_768) {
		const end = Math.min(offset + 32_768, binary.length)
		for (let index = offset; index < end; index += 1) {
			bytes[index] = binary.charCodeAt(index)
		}
	}
	return new Blob([bytes], { type: mimeType })
}

export const saveDiscoveryTrack = async (item: DiscoveryDownload): Promise<number> => {
	const db = await getDatabase()
	const uuid = discoveryTrackUuid(item)
	const existing = await db.getFromIndex('tracks', 'uuid', uuid)

	const loadArtwork = async (): Promise<ImageRecord | undefined> => {
		if (!item.artwork) {
			return undefined
		}
		try {
			const imageResponse = await fetch(item.artwork)
			if (!imageResponse.ok) {
				return undefined
			}
			const imageBlob = await imageResponse.blob()
			if (imageBlob.size === 0 || imageBlob.size > 12 * 1024 * 1024) {
				return undefined
			}
			const hash = await sha256Hex(imageBlob)
			return createImageRecord(imageBlob, hash)
		} catch {
			return undefined
		}
	}

	const artists = item.artist
		.split(ARTIST_SEPARATOR)
		.map((artist) => artist.trim())
		.filter(Boolean)
	const imageRecord = await loadArtwork()
	const artworkUrl = item.artwork?.startsWith('https://') ? item.artwork : undefined

	if (existing) {
		let nextFile = existing.file
		let nextFileName = existing.fileName
		let nextFormat = existing.format
		if (item.audioData && (!(existing.file instanceof Blob) || existing.file.size === 0)) {
			const audio = decodeAudio(item.audioData, item.mimeType)
			if (audio.size === 0) {
			throw new Error('The downloaded audio data is empty.')
			}
			if (audio.size > 300 * 1024 * 1024) {
			throw new Error('This track is too large to store in the offline library.')
			}
			const file = new File(
				[audio],
				`${safeFilePart(item.artist)} - ${safeFilePart(item.name)} [${safeFilePart(item.id)}].${item.extension}`,
				{ type: item.mimeType, lastModified: Date.now() },
			)
			nextFile = file
			nextFileName = file.name
			nextFormat = { codec: item.extension.toUpperCase() }
		}

		const updated: UnknownTrack = {
			...existing,
			name: item.name || existing.name,
			album: item.album && item.album !== 'Single' ? item.album : existing.album,
			artists:
				artists.length > 0 && item.artist !== 'Unknown artist' ? artists : existing.artists,
			year: item.year || existing.year,
			duration: item.previewOnly ? 30 : item.duration || existing.duration,
			genre: item.genre ? [item.genre] : existing.genre,
			imageHash: imageRecord?.hash ?? existing.imageHash,
			artworkUrl: artworkUrl ?? existing.artworkUrl,
			primaryColor: imageRecord?.primaryColor ?? existing.primaryColor,
			metadataVersion: CURRENT_METADATA_VERSION,
			format: nextFormat ?? { codec: item.extension.toUpperCase() },
			file: nextFile,
			fileName: nextFileName,
		}
		await dbImportTrack(updated, existing.id, imageRecord)
		return existing.id
	}

	const audio = item.audioData ? decodeAudio(item.audioData, item.mimeType) : new Blob([], { type: item.mimeType })
	if (audio.size > 300 * 1024 * 1024) {
		throw new Error('This track is too large to store in the offline library.')
	}

	const file = new File(
		[audio],
		`${safeFilePart(item.artist)} - ${safeFilePart(item.name)} [${safeFilePart(item.id)}].${item.extension}`,
		{ type: item.mimeType, lastModified: Date.now() },
	)

	// The audio remains useful even when artwork cannot be fetched.
	const metadata: UnknownTrack = {
		name: item.name,
		album: item.album || UNKNOWN_ITEM,
		artists: artists.length > 0 ? artists : [UNKNOWN_ITEM],
		year: item.year || UNKNOWN_ITEM,
		duration: item.previewOnly ? 30 : item.duration || 0,
		genre: item.genre ? [item.genre] : [],
		trackNo: 0,
		trackOf: 0,
		discNo: 0,
		discOf: 0,
		imageHash: imageRecord?.hash,
		artworkUrl: item.artwork?.startsWith('https://') ? item.artwork : undefined,
		primaryColor: imageRecord?.primaryColor,
		metadataVersion: CURRENT_METADATA_VERSION,
		format: { codec: item.extension.toUpperCase() },
		uuid,
		file,
		scannedAt: Date.now(),
		fileName: file.name,
		directory: LEGACY_NO_NATIVE_DIRECTORY,
	}

	return dbImportTrack(metadata, undefined, imageRecord)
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
			const saved = await db.getFromIndex(
				'tracks',
				'uuid',
				discoveryTrackUuid({ source: 'youtube', id: videoId }),
			)
			if (!saved) {
				return
			}
			const entries = await db.getAllFromIndex('playlistEntries', 'trackId', saved.id)
			const isFavorite = entries.some((e) => e.playlistId === FAVORITE_PLAYLIST_ID)
			const playlistCount = entries.filter(
				(e) => e.playlistId !== FAVORITE_PLAYLIST_ID,
			).length
			// A missing file is metadata-only, not an offline download.
			const isDownloaded = hasNonEmptyAudioBlob(saved.file)
			states.set(videoId, {
				trackId: saved.id,
				isDownloaded,
				isFavorite,
				playlistCount,
			})
		}),
	)

	return states
}
