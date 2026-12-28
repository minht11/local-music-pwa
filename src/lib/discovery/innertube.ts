type TauriUnlisten = () => void

type TauriWindow = Window & {
	__TAURI__?: {
		core?: { invoke?: <T>(command: string, args?: Record<string, unknown>) => Promise<T> }
		event?: {
			listen?: <T>(
				event: string,
				handler: (event: { payload: T }) => void,
			) => Promise<TauriUnlisten>
		}
	}
}

export interface InnerTubeSong {
	videoId: string
	title: string
	artist: string
	album: string
	duration: string
	thumbnail: string
	browseId?: string
	year?: string
	releaseDate?: string
	genre?: string
	itunesTrackId?: number
	isExplicit: boolean
}

export interface InnerTubePlaylist {
	playlistId: string
	title: string
	description: string
	thumbnail: string
	tracks: InnerTubeSong[]
}

export interface InnerTubePlayer {
	videoId: string
	title: string
	durationSeconds: number
	audioUrl?: string | null
	mimeType?: string | null
}

export interface InnerTubeDownload {
	data: string
	bytes: number
	durationSeconds: number
	mimeType: string
}

export interface YtdlpStatus {
	available: boolean
	version?: string | null
	ffmpegAvailable: boolean
	ffmpegVersion?: string | null
}

export interface YtdlpMetadata {
	videoId: string
	title: string
	artist: string
	album?: string | null
	durationSeconds: number
	thumbnail?: string | null
	releaseYear?: string | null
	releaseDate?: string | null
	genre?: string | null
}

export type YtdlpAudioFormat = 'm4a' | 'mp3' | 'opus'

export interface YtdlpDownloadOptions {
	videoId: string
	title: string
	artist: string
	album?: string
	year?: string
	genre?: string
	/** Verified album-art URL; YouTube video thumbnails are deliberately excluded. */
	artworkUrl?: string
	format?: YtdlpAudioFormat
	saveToMusicDir?: boolean
}

export interface YtdlpDownloadProgress {
	videoId: string
	stage: 'resolving' | 'downloading' | 'embedding' | 'completed' | string
	progress: number
	downloadedBytes?: number | null
	totalBytes?: number | null
	speed?: string | null
	eta?: string | null
}

export interface YtdlpDownloadResult {
	data: string
	bytes: number
	durationSeconds: number
	mimeType: string
	extension: string
	savedPath?: string | null
}

const invoke = <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
	const tauri = (window as TauriWindow).__TAURI__?.core
	if (!tauri?.invoke) {
		throw new Error('Discovery is available in the Adi Music desktop app.')
	}
	return tauri.invoke<T>(command, args)
}

export const isDesktopApp = (): boolean =>
	typeof window !== 'undefined' && Boolean((window as TauriWindow).__TAURI__?.core?.invoke)

export const searchInnerTube = (query: string) =>
	invoke<InnerTubeSong[]>('innertube_search', { query })

export const getInnerTubePlaylist = (playlistId: string) =>
	invoke<InnerTubePlaylist>('innertube_playlist', { playlistId })

export const getInnerTubePlayer = (videoId: string) =>
	invoke<InnerTubePlayer>('innertube_player', { videoId })

export const browseInnerTube = (browseId: string) =>
	invoke<Record<string, unknown>>('innertube_browse', { browseId })

export const getInnerTubeNext = (videoId: string) =>
	invoke<Record<string, unknown>>('innertube_next', { videoId })

export const getInnerTubeQueue = (videoId: string) =>
	invoke<Record<string, unknown>>('innertube_get_queue', { videoId })

export const getInnerTubeLyrics = (videoId: string) =>
	invoke<Record<string, unknown>>('innertube_lyrics', { videoId })

export const resolveInnerTubeMetadata = (
	videoId: string,
	titleHint?: string,
	artistHint?: string,
) =>
	invoke<InnerTubeSong>('innertube_resolve_metadata', {
		videoId,
		titleHint,
		artistHint,
	})

export const getYtdlpStatus = () => invoke<YtdlpStatus>('ytdlp_status')

export const getYtdlpMetadata = (videoId: string) =>
	invoke<YtdlpMetadata>('ytdlp_metadata', { videoId })

export const downloadWithYtdlp = (options: YtdlpDownloadOptions) =>
	invoke<YtdlpDownloadResult>('ytdlp_download', { options })

export const listenDownloadProgress = (
	handler: (progress: YtdlpDownloadProgress) => void,
): Promise<TauriUnlisten> => {
	const listen = (window as TauriWindow).__TAURI__?.event?.listen
	if (!listen) {
		return Promise.resolve(() => {})
	}
	return listen<YtdlpDownloadProgress>('discovery://download-progress', (event) => {
		handler(event.payload)
	})
}

export const downloadInnerTubeTrack = (videoId: string) =>
	invoke<InnerTubeDownload>('download_track_bytes', { videoId })

export interface InnerTubeFileDownload {
	path: string
	bytes: number
}

export const downloadInnerTubeFile = (videoId: string, title: string, artist: string) =>
	invoke<InnerTubeFileDownload>('download_track', { videoId, title, artist })
