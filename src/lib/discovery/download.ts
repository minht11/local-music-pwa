import { hasStoredAudio } from '#lib/library/discovery-tracks.ts'
import type { AudioDownload } from './audio-download.ts'
import { downloadInnerTubeTrack, downloadWithYtdlp, getYtdlpStatus } from './innertube.ts'
import { resolveSongMetadata } from './resolve-metadata.ts'
import { getSavedDiscoveryTrack, saveDiscoverySong } from './save-track.ts'
import { type DiscoverySong, hasIncompleteMetadata, UNKNOWN_ALBUM } from './song.ts'

export interface DownloadSongResult {
	trackId: number
	alreadyDownloaded: boolean
	/** Why the song is in the library but not in the Music folder. */
	saveError?: string
}

const inFlight = new Map<string, Promise<DownloadSongResult>>()
let ytdlpAvailable: Promise<boolean> | undefined

const isYtdlpAvailable = (): Promise<boolean> => {
	ytdlpAvailable ??= getYtdlpStatus()
		.then((status) => status.available)
		.catch(() => false)
		.then((available) => {
			if (!available) {
				// It can be installed while the app runs, so ask again next time.
				ytdlpAvailable = undefined
			}

			return available
		})

	return ytdlpAvailable
}

const completeMetadata = async (song: DiscoverySong): Promise<DiscoverySong> => {
	if (!hasIncompleteMetadata(song)) {
		return song
	}

	try {
		return (await resolveSongMetadata(song)).song
	} catch {
		// Partial metadata must not prevent the download.
		return song
	}
}

/** Native commands reject with plain strings. */
export const getErrorReason = (error: unknown): string => {
	if (typeof error === 'string' && error) {
		return error
	}

	return error instanceof Error && error.message ? error.message : m.discoveryErrorDownload()
}

const fetchAudio = async (song: DiscoverySong): Promise<AudioDownload> => {
	const album = song.album === UNKNOWN_ALBUM ? undefined : song.album
	if (!(await isYtdlpAvailable())) {
		return downloadInnerTubeTrack({ ...song, album })
	}

	try {
		return await downloadWithYtdlp({
			videoId: song.videoId,
			title: song.title,
			artist: song.artist,
			album,
			year: song.year,
			genre: song.genre,
			artworkUrl: song.artwork,
			format: 'm4a',
			saveToMusicDir: true,
		})
	} catch (ytdlpError) {
		// An installed yt-dlp can be outdated or blocked, which must not make it
		// a hard dependency.
		try {
			return await downloadInnerTubeTrack({ ...song, album })
		} catch (error) {
			throw new AggregateError([ytdlpError, error], getErrorReason(ytdlpError))
		}
	}
}

const downloadAndSave = async (song: DiscoverySong): Promise<DownloadSongResult> => {
	const existing = await getSavedDiscoveryTrack(song.videoId)
	if (existing && hasStoredAudio(existing)) {
		return { trackId: await saveDiscoverySong(song), alreadyDownloaded: true }
	}

	if (!navigator.onLine) {
		throw new Error(m.discoveryErrorOfflineDownload())
	}

	const complete = await completeMetadata(song)
	const download = await fetchAudio(complete)
	const duration =
		download.durationSeconds > 0 ? download.durationSeconds * 1000 : complete.duration
	const trackId = await saveDiscoverySong({ ...complete, duration }, download)

	return { trackId, alreadyDownloaded: false, saveError: download.saveError }
}

/** Stores the audio of a song for offline playback. Concurrent calls share one download. */
export const downloadSong = (song: DiscoverySong): Promise<DownloadSongResult> => {
	const pending = inFlight.get(song.videoId)
	if (pending) {
		return pending
	}

	const download = downloadAndSave(song).finally(() => {
		inFlight.delete(song.videoId)
	})
	inFlight.set(song.videoId, download)

	return download
}
