import { SvelteMap } from 'svelte/reactivity'
import { getDatabase } from '#lib/db/database.ts'
import {
	downloadInnerTubeTrack,
	downloadWithYtdlp,
	getYtdlpStatus,
	isDesktopApp,
	listenDownloadProgress,
	resolveInnerTubeMetadata,
	type YtdlpAudioFormat,
	type YtdlpDownloadProgress,
	type YtdlpStatus,
} from './innertube.ts'
import {
	cacheSongMetadata,
	type DiscoverySong,
	hasIncompleteMetadata,
	mergeSongMetadata,
} from './metadata-cache.ts'
import { type DiscoveryDownload, discoveryTrackUuid, saveDiscoveryTrack } from './save-track.ts'

export type DownloadStage =
	| 'idle'
	| 'resolving'
	| 'downloading'
	| 'embedding'
	| 'saving'
	| 'completed'
	| 'error'

export interface TrackDownloadState {
	stage: DownloadStage
	progress: number
	speed?: string | null
	eta?: string | null
	error?: string
	savedPath?: string | null
}

export interface EnsureTrackSavedResult {
	trackId: number
	alreadyDownloaded: boolean
	savedPath?: string | null
}

const MAX_DOWNLOAD_STATES = 200

const VALID_EXTENSIONS = new Set<DiscoveryDownload['extension']>([
	'mp3',
	'm4a',
	'webm',
	'opus',
	'ogg',
	'flac',
	'aac',
])

const normalizeExtension = (ext: string, mimeType: string): DiscoveryDownload['extension'] => {
	const lower = ext.toLowerCase() as DiscoveryDownload['extension']
	if (VALID_EXTENSIONS.has(lower)) {
		return lower
	}
	if (mimeType.includes('webm')) {
		return 'webm'
	}
	if (mimeType.includes('mpeg')) {
		return 'mp3'
	}
	if (mimeType.includes('opus')) {
		return 'opus'
	}
	return 'm4a'
}

class DiscoveryDownloadManager {
	readonly states = new SvelteMap<string, TrackDownloadState>()
	ytdlpStatus = $state<YtdlpStatus | null>(null)
	preferredFormat = $state<YtdlpAudioFormat>('m4a')

	readonly #inFlight = new Map<string, Promise<EnsureTrackSavedResult>>()

	#setState(videoId: string, state: TrackDownloadState): void {
		if (!this.states.has(videoId) && this.states.size >= MAX_DOWNLOAD_STATES) {
			for (const [id, existing] of this.states) {
				if (!this.isDownloading(id) && existing.stage !== 'saving') {
					this.states.delete(id)
					break
				}
			}
		}
		this.states.set(videoId, state)
	}
	#listenerInitialized = false
	#statusPromise: Promise<YtdlpStatus> | null = null

	async ensureListener(): Promise<void> {
		if (this.#listenerInitialized || !isDesktopApp()) {
			return
		}
		this.#listenerInitialized = true
		try {
			await listenDownloadProgress((payload: YtdlpDownloadProgress) => {
				const current = this.states.get(payload.videoId)
				if (current?.stage === 'completed' || current?.stage === 'saving') {
					return
				}
				this.#setState(payload.videoId, {
					stage:
						payload.stage === 'resolving' ||
						payload.stage === 'downloading' ||
						payload.stage === 'embedding' ||
						payload.stage === 'completed'
							? payload.stage
							: 'downloading',
					progress: payload.progress,
					speed: payload.speed,
					eta: payload.eta,
				})
			})
		} catch {
			this.#listenerInitialized = false
		}
	}

	checkStatus(force = false): Promise<YtdlpStatus> {
		if (!isDesktopApp()) {
			const fallback: YtdlpStatus = { available: false, ffmpegAvailable: false }
			this.ytdlpStatus = fallback
			return Promise.resolve(fallback)
		}
		if (!force && this.ytdlpStatus) {
			return Promise.resolve(this.ytdlpStatus)
		}
		if (!force && this.#statusPromise !== null) {
			return this.#statusPromise
		}

		this.#statusPromise = getYtdlpStatus()
			.then((status) => {
				this.ytdlpStatus = status
				return status
			})
			.catch(() => {
				const fallback: YtdlpStatus = { available: false, ffmpegAvailable: false }
				this.ytdlpStatus = fallback
				return fallback
			})
			.finally(() => {
				this.#statusPromise = null
			})

		return this.#statusPromise
	}

	isDownloading(videoId: string): boolean {
		const state = this.states.get(videoId)
		return (
			state?.stage === 'resolving' ||
			state?.stage === 'downloading' ||
			state?.stage === 'embedding' ||
			state?.stage === 'saving'
		)
	}

	getState(videoId: string): TrackDownloadState | undefined {
		return this.states.get(videoId)
	}

	ensureTrackInLibrary(
		song: DiscoverySong,
		options: { format?: YtdlpAudioFormat; saveToMusicDir?: boolean } = {},
	): Promise<EnsureTrackSavedResult> {
		const existingPromise = this.#inFlight.get(song.videoId)
		if (existingPromise) {
			return existingPromise
		}

		const promise = this.#performDownloadAndSave(song, options).finally(() => {
			this.#inFlight.delete(song.videoId)
		})
		this.#inFlight.set(song.videoId, promise)
		return promise
	}

	async #performDownloadAndSave(
		song: DiscoverySong,
		options: { format?: YtdlpAudioFormat; saveToMusicDir?: boolean },
	): Promise<EnsureTrackSavedResult> {
		const db = await getDatabase()
		const uuid = discoveryTrackUuid({ source: 'youtube', id: song.videoId })
		const existing = await db.getFromIndex('tracks', 'uuid', uuid)
		const hasAudioFile = existing && existing.file instanceof Blob && existing.file.size > 0

		if (existing && hasAudioFile) {
			// Refresh metadata without re-downloading audio.
			const trackId = await saveDiscoveryTrack({
				id: song.videoId,
				source: 'youtube',
				name: song.title,
				artist: song.artist,
				album: song.album,
				year: song.year,
				genre: song.genre,
				duration: song.duration / 1000,
				artwork: song.artwork.startsWith('https://') ? song.artwork : undefined,
				audioData: '',
				mimeType: 'audio/mp4',
				extension: 'm4a',
			})
			return { trackId, alreadyDownloaded: true }
		}

		if (typeof navigator !== 'undefined' && !navigator.onLine) {
			throw new Error('Connect to the internet to download Discovery tracks.')
		}

		await this.ensureListener()
		this.#setState(song.videoId, { stage: 'resolving', progress: 0 })

		try {
			let resolvedSong = song
			if (hasIncompleteMetadata(song)) {
				try {
					const enriched = await resolveInnerTubeMetadata(
						song.videoId,
						song.title,
						song.artist,
					)
					resolvedSong = mergeSongMetadata(song, {
						title: enriched.title,
						artist: enriched.artist,
						album: enriched.album,
						artwork: enriched.thumbnail,
						year: enriched.year,
						releaseDate: enriched.releaseDate,
						genre: enriched.genre,
						itunesTrackId: enriched.itunesTrackId,
						metadataResolved: true,
					})
					cacheSongMetadata([resolvedSong])
				} catch {
					// Continue with existing metadata if enrichment fails
				}
			}

			const status = await this.checkStatus()
			let audioData = ''
			let mimeType = 'audio/mp4'
			let extension: DiscoveryDownload['extension'] = 'm4a'
			let durationSeconds = resolvedSong.duration / 1000
			let savedPath: string | null | undefined

			if (status.available) {
				try {
					const result = await downloadWithYtdlp({
						videoId: resolvedSong.videoId,
						title: resolvedSong.title,
						artist: resolvedSong.artist,
						album: resolvedSong.album === 'Single' ? undefined : resolvedSong.album,
						year: resolvedSong.year,
						genre: resolvedSong.genre,
						// Only the album-art URL is forwarded. The native downloader rejects
						// YouTube video thumbnails before embedding artwork in audio files.
						artworkUrl: resolvedSong.artwork,
						format: options.format ?? this.preferredFormat,
						saveToMusicDir: options.saveToMusicDir ?? true,
					})
					audioData = result.data
					mimeType = result.mimeType
					extension = normalizeExtension(result.extension, result.mimeType)
					if (result.durationSeconds > 0) {
						durationSeconds = result.durationSeconds
					}
					savedPath = result.savedPath
				} catch (ytdlpError) {
					// A detected yt-dlp binary can still be outdated or blocked by the
					// current YouTube response. Try the native InnerTube downloader before
					// giving up, rather than making the presence of yt-dlp a hard dependency.
					this.#setState(song.videoId, { stage: 'downloading', progress: 35 })
					try {
						const fallback = await downloadInnerTubeTrack(resolvedSong.videoId)
						audioData = fallback.data
						mimeType = fallback.mimeType
						extension = normalizeExtension('', fallback.mimeType)
						if (fallback.durationSeconds > 0) {
							durationSeconds = fallback.durationSeconds
						}
					} catch (fallbackError) {
						const primaryMessage =
							ytdlpError instanceof Error ? ytdlpError.message : 'yt-dlp download failed.'
						const fallbackMessage =
							fallbackError instanceof Error
								? fallbackError.message
								: 'InnerTube download failed.'
						throw new Error(`yt-dlp: ${primaryMessage} InnerTube: ${fallbackMessage}`)
					}
				}
			} else {
				this.#setState(song.videoId, { stage: 'downloading', progress: 35 })
				const fallback = await downloadInnerTubeTrack(resolvedSong.videoId)
				audioData = fallback.data
				mimeType = fallback.mimeType
				extension = normalizeExtension('', fallback.mimeType)
				if (fallback.durationSeconds > 0) {
					durationSeconds = fallback.durationSeconds
				}
			}

			this.#setState(song.videoId, { stage: 'saving', progress: 98 })

			const trackId = await saveDiscoveryTrack({
				id: resolvedSong.videoId,
				source: 'youtube',
				name: resolvedSong.title,
				artist: resolvedSong.artist,
				album: resolvedSong.album,
				year: resolvedSong.year,
				genre: resolvedSong.genre,
				duration: durationSeconds,
				artwork: resolvedSong.artwork.startsWith('https://')
					? resolvedSong.artwork
					: undefined,
				audioData,
				mimeType,
				extension,
			})

			const verified = await db.get('tracks', trackId)
			if (!verified || !(verified.file instanceof Blob) || verified.file.size === 0) {
				throw new Error('The downloaded track could not be verified in your local library.')
			}

			this.#setState(song.videoId, {
				stage: 'completed',
				progress: 100,
				savedPath,
			})

			return { trackId, alreadyDownloaded: false, savedPath }
		} catch (cause) {
			const message = cause instanceof Error ? cause.message : 'Could not download this song.'
			this.#setState(song.videoId, {
				stage: 'error',
				progress: 0,
				error: message,
			})
			throw cause
		}
	}
}

export const discoveryDownloads = new DiscoveryDownloadManager()
