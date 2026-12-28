import { getDatabase } from '#lib/db/database.ts'
import { discoveryDownloads } from '#lib/discovery/download-manager.svelte.ts'
import { getCachedSongMetadata, cacheSongMetadata, mapInnerTubeSong, type DiscoverySong } from '#lib/discovery/metadata-cache.ts'
import { getInnerTubePlaylist } from '#lib/discovery/innertube.ts'
import { saveDiscoveryTrack } from '#lib/discovery/save-track.ts'
import { UNKNOWN_ITEM } from '#lib/library/types.ts'
import {
	dbBatchModifyPlaylistsSelection,
	dbCreatePlaylist,
	dbRemovePlaylist,
} from '#lib/library/playlists-actions.ts'

export const parseYouTubeMusicPlaylistId = (input: string): string => {
	const value = input.trim()
	let playlistId = value

	try {
		const url = new URL(value)
		const host = url.hostname.toLowerCase()
		if (!['music.youtube.com', 'youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(host)) {
			throw new Error('Paste a YouTube Music playlist link.')
		}
		playlistId = url.searchParams.get('list') ?? ''
	} catch (error) {
		if (error instanceof Error && error.message === 'Paste a YouTube Music playlist link.') {
			throw error
		}
		// Also accept a playlist ID copied without its URL.
		playlistId = value
	}

	if (
		playlistId.length < 10 ||
		playlistId.length > 100 ||
		!/^[A-Za-z0-9_-]+$/.test(playlistId)
	) {
		throw new Error('That link does not contain a valid YouTube Music playlist ID.')
	}

	return playlistId
}

const durationInSeconds = (duration: string): number => {
	const parts = duration.split(':').map((part) => Number(part))
	if (
		parts.length < 2 ||
		parts.length > 3 ||
		parts.some((part) => !Number.isInteger(part) || part < 0)
	) {
		return 0
	}

	return parts.reduce((total, part) => total * 60 + part, 0)
}

export interface ImportedYouTubePlaylist {
	playlistId: number
	name: string
	importedCount: number
}

/**
 * Imports playlist metadata only. Empty audioData is intentional: no YouTube
 * audio endpoint is called and no song bytes are downloaded or cached.
 */
export const importYouTubeMusicPlaylist = async (
	input: string,
): Promise<ImportedYouTubePlaylist> => {
	const sourcePlaylistId = parseYouTubeMusicPlaylistId(input)
	const source = await getInnerTubePlaylist(sourcePlaylistId)
	const uniqueTracks = [...new Map(source.tracks.map((track) => [track.videoId, track] as const)).values()]

	if (uniqueTracks.length === 0) {
		throw new Error('No tracks were found in that YouTube Music playlist.')
	}

	// Keep the richer Discovery metadata (release date, genre, artwork and
	// matching IDs) alongside the normal library fields for later offline saves.
	cacheSongMetadata(uniqueTracks.map(mapInnerTubeSong))

	const trackIds: number[] = []
	const batchSize = 8

	for (let offset = 0; offset < uniqueTracks.length; offset += batchSize) {
		const batch = uniqueTracks.slice(offset, offset + batchSize)
		const saved = await Promise.all(
			batch.map((track) =>
				saveDiscoveryTrack({
					id: track.videoId,
					source: 'youtube',
					name: track.title,
					artist: track.artist,
					album: track.album,
					year: track.year,
					genre: track.genre,
					duration: durationInSeconds(track.duration),
					artwork: track.thumbnail.startsWith('https://') ? track.thumbnail : undefined,
					audioData: '',
					mimeType: 'audio/mp4',
					extension: 'm4a',
				}),
			),
		)
		trackIds.push(...saved)
	}

	const playlistId = await dbCreatePlaylist(
		source.title || 'YouTube Music Playlist',
		[
			'Imported from YouTube Music',
			source.description,
		].filter(Boolean).join('\n\n'),
	)
	try {
		await dbBatchModifyPlaylistsSelection({
			trackIds,
			playlistsIdsAddTo: [playlistId],
			playlistsIdsRemoveFrom: [],
		})
	} catch (error) {
		// Do not leave an empty playlist behind if IndexedDB rejects the entries.
		await dbRemovePlaylist(playlistId).catch(() => {})
		throw error
	}

	return {
		playlistId,
		name: source.title || 'YouTube Music Playlist',
		importedCount: trackIds.length,
	}
}

export interface PlaylistOfflineDownloadResult {
	total: number
	downloaded: number
	alreadyDownloaded: number
	failed: number
}

const toDiscoverySong = (track: {
	uuid: string
	name: string
	artists: string[]
	album: string
	duration: number
	year: string
	genre: string[]
	artworkUrl?: string
}): DiscoverySong | undefined => {
	const prefix = 'discovery:youtube:'
	if (!track.uuid.startsWith(prefix)) return undefined
	const videoId = track.uuid.slice(prefix.length)
	const cached = getCachedSongMetadata(videoId)
	if (cached) return cached

	return {
		trackId: videoId,
		videoId,
		title: track.name,
		artist: track.artists.filter(Boolean).join(', ') || 'Unknown artist',
		album: track.album === UNKNOWN_ITEM ? 'Single' : track.album,
		artwork: track.artworkUrl || '',
		duration: track.duration,
		year: track.year === UNKNOWN_ITEM ? undefined : track.year,
		genre: track.genre.filter(Boolean).join(', ') || undefined,
		isExplicit: false,
	}
}

/**
 * Explicitly downloads the audio for the YouTube tracks in one imported
 * playlist. The import itself remains metadata-only.
 */
export const downloadYouTubeMusicPlaylistOffline = async (
	playlistId: number,
	onProgress?: (completed: number, total: number) => void,
): Promise<PlaylistOfflineDownloadResult> => {
	const db = await getDatabase()
	const entries = await db.getAllFromIndex('playlistEntries', 'playlistId', playlistId)
	const tracks = await Promise.all(entries.map((entry) => db.get('tracks', entry.trackId)))
	const songs = tracks
		.filter((track): track is NonNullable<typeof track> => Boolean(track))
		.map(toDiscoverySong)
		.filter((song): song is DiscoverySong => Boolean(song))

	if (songs.length === 0) {
		throw new Error('This playlist has no downloadable YouTube Music tracks.')
	}

	let nextIndex = 0
	let completed = 0
	let downloaded = 0
	let alreadyDownloaded = 0
	let failed = 0
	onProgress?.(0, songs.length)

	const worker = async () => {
		while (true) {
			const index = nextIndex++
			if (index >= songs.length) return
			const song = songs[index]
			if (!song) continue
			try {
				const result = await discoveryDownloads.ensureTrackInLibrary(song)
				if (result.alreadyDownloaded) alreadyDownloaded += 1
				else downloaded += 1
			} catch {
				failed += 1
			} finally {
				completed += 1
				onProgress?.(completed, songs.length)
			}
		}
	}

	// Keep downloads deliberately bounded to avoid saturating the app/network.
	await Promise.all(Array.from({ length: Math.min(2, songs.length) }, () => worker()))

	return { total: songs.length, downloaded, alreadyDownloaded, failed }
}
