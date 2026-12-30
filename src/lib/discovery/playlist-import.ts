import { getDatabase } from '#lib/db/database.ts'
import type { Playlist } from '#lib/db/entities.ts'
import {
	dbBatchModifyPlaylistsSelection,
	dbCreatePlaylist,
	dbRemovePlaylist,
} from '#lib/library/playlists-actions.ts'
import { dbRemoveTracks } from '#lib/library/remove.ts'
import { downloadSong, getErrorReason } from './download.ts'
import { getInnerTubePlaylist } from './innertube.ts'
import { cacheSongMetadata, getCachedSongMetadata, mapInnerTubeSong } from './metadata-cache.ts'
import { getSavedDiscoveryTrack, saveDiscoverySong } from './save-track.ts'
import { type DiscoverySong, songFromSavedTrack } from './song.ts'

const YOUTUBE_HOSTS = ['music.youtube.com', 'youtube.com', 'www.youtube.com', 'm.youtube.com']
const PLAYLIST_ID = /^[\w-]{10,100}$/
const SAVE_BATCH_SIZE = 8
const CONCURRENT_DOWNLOADS = 2
const NETWORK_OR_BLOCKING_ERROR =
	/\b(network|fetch failed|failed to fetch|connection (?:refused|reset|closed|error|timed out)|failed to connect|connect(?:ion)? (?:error|failed|timed out)|error sending request|dns|name resolution|timed? out|timeout|http(?: error)?\s*(?:403|429|5\d\d)|forbidden|rate.?limit|too many requests|not a bot|block(?:ed|ing))\b/i

/** Playlists imported before `source` was stored can only be recognised by their description. */
const LEGACY_IMPORT_MARKER = 'Imported from YouTube Music'

export const parseYouTubeMusicPlaylistId = (input: string): string => {
	const value = input.trim()
	const url = URL.canParse(value) ? new URL(value) : undefined
	if (url && !YOUTUBE_HOSTS.includes(url.hostname.toLowerCase())) {
		throw new Error(m.youtubeImportErrorNotYouTube())
	}

	// A playlist id copied without its URL is accepted as well.
	const playlistId = url ? (url.searchParams.get('list') ?? '') : value
	if (!PLAYLIST_ID.test(playlistId)) {
		throw new Error(m.youtubeImportErrorInvalidId())
	}

	return playlistId
}

export const isYouTubeMusicPlaylist = (playlist: Playlist): boolean =>
	playlist.source?.type === 'youtube' || playlist.description.includes(LEGACY_IMPORT_MARKER)

export interface ImportedYouTubePlaylist {
	playlistId: number
	name: string
	importedCount: number
}

const findImportedPlaylist = async (sourceId: string): Promise<Playlist | undefined> => {
	const db = await getDatabase()
	const playlists = await db.getAll('playlists')

	return playlists.find(
		(playlist) => playlist.source?.type === 'youtube' && playlist.source.id === sourceId,
	)
}

interface SavedSongs {
	trackIds: number[]
	createdTrackIds: number[]
}

/** Records every created track in `saved`, so a failed import can be rolled back. */
const saveSongs = async (songs: readonly DiscoverySong[], saved: SavedSongs): Promise<void> => {
	const saveSong = async (song: DiscoverySong): Promise<number> => {
		const existing = await getSavedDiscoveryTrack(song.videoId)
		const trackId = await saveDiscoverySong(song)
		if (!existing) {
			saved.createdTrackIds.push(trackId)
		}

		return trackId
	}

	for (let offset = 0; offset < songs.length; offset += SAVE_BATCH_SIZE) {
		// Every save of the batch has to settle before a rollback can know what to remove.
		const results = await Promise.allSettled(
			songs.slice(offset, offset + SAVE_BATCH_SIZE).map(saveSong),
		)
		for (const result of results) {
			if (result.status === 'rejected') {
				throw result.reason
			}
			saved.trackIds.push(result.value)
		}
	}
}

const rollback = async (
	createdTrackIds: readonly number[],
	createdPlaylistId: number | undefined,
): Promise<void> => {
	try {
		if (createdPlaylistId !== undefined) {
			await dbRemovePlaylist(createdPlaylistId)
		}
		await dbRemoveTracks(createdTrackIds)
	} catch (error) {
		console.error('Failed to roll back playlist import', error)
	}
}

/**
 * Imports playlist metadata only, no audio is requested. Importing the same playlist
 * again adds its new tracks to the existing local playlist.
 */
export const importYouTubeMusicPlaylist = async (
	input: string,
): Promise<ImportedYouTubePlaylist> => {
	const sourceId = parseYouTubeMusicPlaylistId(input)
	const source = await getInnerTubePlaylist(sourceId)
	const uniqueTracks = new Map(source.tracks.map((track) => [track.videoId, track]))
	if (uniqueTracks.size === 0) {
		throw new Error(m.youtubeImportErrorEmpty())
	}

	const songs = [...uniqueTracks.values()].map(mapInnerTubeSong)
	cacheSongMetadata(songs)

	const saved: SavedSongs = { trackIds: [], createdTrackIds: [] }
	let createdPlaylistId: number | undefined
	try {
		await saveSongs(songs, saved)

		const existing = await findImportedPlaylist(sourceId)
		const name = existing?.name ?? (source.title || m.youtubePlaylistDefaultName())
		if (!existing) {
			const description = [m.youtubePlaylistImportedDescription(), source.description]
				.filter(Boolean)
				.join('\n\n')
			createdPlaylistId = await dbCreatePlaylist(name, description, {
				type: 'youtube',
				id: sourceId,
			})
		}

		const playlistId = existing?.id ?? createdPlaylistId
		invariant(playlistId !== undefined)
		await dbBatchModifyPlaylistsSelection({
			trackIds: saved.trackIds,
			playlistsIdsAddTo: [playlistId],
			playlistsIdsRemoveFrom: [],
		})

		return { playlistId, name, importedCount: saved.trackIds.length }
	} catch (error) {
		await rollback(saved.createdTrackIds, createdPlaylistId)
		throw error
	}
}

export interface PlaylistOfflineDownloadResult {
	total: number
	downloaded: number
	alreadyDownloaded: number
	failed: number
	skipped: number
	failures: { title: string; reason: string }[]
	stopReason?: string
}

const getPlaylistSongs = async (playlistId: number): Promise<DiscoverySong[]> => {
	const db = await getDatabase()
	const entries = await db.getAllFromIndex('playlistEntries', 'playlistId', playlistId)
	const tracks = await Promise.all(entries.map((entry) => db.get('tracks', entry.trackId)))

	return tracks
		.map((track) => track && songFromSavedTrack(track))
		.filter((song) => song !== undefined)
		.map((song) => getCachedSongMetadata(song.videoId) ?? song)
}

export const playlistContainsYouTubeTracks = async (playlistId: number): Promise<boolean> => {
	const db = await getDatabase()
	const entries = await db.getAllFromIndex('playlistEntries', 'playlistId', playlistId)
	const tracks = await Promise.all(entries.map((entry) => db.get('tracks', entry.trackId)))

	return tracks.some((track) => track !== undefined && songFromSavedTrack(track) !== undefined)
}

const isNetworkOrBlockingError = (error: unknown, reason: string): boolean => {
	const messages = [
		reason,
		...(error instanceof AggregateError ? [...error.errors].map(getErrorReason) : []),
	]
	return messages.some((message) => NETWORK_OR_BLOCKING_ERROR.test(message))
}

/** Downloads the audio of every YouTube track in a playlist. */
export const downloadYouTubeMusicPlaylistOffline = async (
	playlistId: number,
	onProgress?: (completed: number, total: number) => void,
): Promise<PlaylistOfflineDownloadResult> => {
	const songs = await getPlaylistSongs(playlistId)
	if (songs.length === 0) {
		throw new Error(m.youtubePlaylistNothingToDownload())
	}

	const total = songs.length
	const result: PlaylistOfflineDownloadResult = {
		total,
		downloaded: 0,
		alreadyDownloaded: 0,
		failed: 0,
		skipped: 0,
		failures: [],
	}
	let completed = 0
	let stopRequested = false
	let stopReason: string | undefined
	onProgress?.(completed, total)

	const pending = songs.values()
	const worker = async () => {
		while (!stopRequested) {
			const next = pending.next()
			if (next.done) {
				return
			}

			try {
				const { alreadyDownloaded, saveError } = await downloadSong(next.value)
				if (saveError) {
					console.warn(`"${next.value.title}" is only in the library`, saveError)
				}
				result[alreadyDownloaded ? 'alreadyDownloaded' : 'downloaded'] += 1
			} catch (error) {
				const reason = getErrorReason(error)
				console.error(`Failed to download "${next.value.title}"`, error)
				result.failed += 1
				result.failures.push({ title: next.value.title, reason })
				if (isNetworkOrBlockingError(error, reason)) {
					stopRequested = true
					stopReason = reason
				}
			}
			completed += 1
			onProgress?.(completed, total)
		}
	}

	// Bounded to avoid saturating the network and the disk.
	await Promise.all(Array.from({ length: CONCURRENT_DOWNLOADS }, worker))
	result.skipped = total - completed
	if (stopReason) {
		result.stopReason = stopReason
	}

	return result
}
