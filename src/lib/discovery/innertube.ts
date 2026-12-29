import { invokeDesktop } from '#lib/platform/desktop.ts'
import { type AudioDownload, decodeAudioDownload } from './audio-download.ts'

export interface InnerTubeSong {
	videoId: string
	title: string
	artist: string
	artists?: string[]
	album: string
	/** Formatted as `m:ss`, empty when unknown. */
	duration: string
	thumbnail: string
	browseId?: string
	year?: string
	releaseDate?: string
	genre?: string
	itunesTrackId?: number
	isExplicit: boolean
}

export interface ResolvedInnerTubeSong extends InnerTubeSong {
	/** False when a source could not be asked, so that gaps may be filled later. */
	isFinal: boolean
}

export interface InnerTubePlaylist {
	playlistId: string
	title: string
	description: string
	thumbnail: string
	tracks: InnerTubeSong[]
}

export interface InnerTubeTranscript {
	videoId: string
	cues: { startOffsetMs: number; text: string }[]
}

export interface YtdlpStatus {
	available: boolean
	version?: string | null
	ffmpegAvailable: boolean
	ffmpegVersion?: string | null
}

export type YtdlpAudioFormat = 'm4a' | 'mp3' | 'opus'

export interface YtdlpDownloadOptions {
	videoId: string
	title: string
	artist: string
	album?: string
	year?: string
	genre?: string
	/** Verified album-art URL; the native side rejects YouTube video thumbnails. */
	artworkUrl?: string
	format?: YtdlpAudioFormat
	saveToMusicDir?: boolean
}

export const searchInnerTube = (query: string): Promise<InnerTubeSong[]> =>
	invokeDesktop('innertube_search', { query })

export const getInnerTubePlaylist = (playlistId: string): Promise<InnerTubePlaylist> =>
	invokeDesktop('innertube_playlist', { playlistId })

export const getInnerTubeLyrics = (videoId: string): Promise<InnerTubeTranscript> =>
	invokeDesktop('innertube_lyrics', { videoId })

export const resolveInnerTubeMetadata = (
	videoId: string,
	titleHint: string,
	artistHint: string,
): Promise<ResolvedInnerTubeSong> =>
	invokeDesktop('innertube_resolve_metadata', { videoId, titleHint, artistHint })

export const getYtdlpStatus = (): Promise<YtdlpStatus> => invokeDesktop('ytdlp_status')

export const downloadWithYtdlp = async (options: YtdlpDownloadOptions): Promise<AudioDownload> =>
	decodeAudioDownload(await invokeDesktop<ArrayBuffer>('ytdlp_download', { options }))

export const downloadInnerTubeTrack = async (videoId: string): Promise<AudioDownload> =>
	decodeAudioDownload(await invokeDesktop<ArrayBuffer>('download_track_bytes', { videoId }))
