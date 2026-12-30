import type { Track } from '#lib/db/entities.ts'
import {
	isRejectedYouTubeArtworkUrl,
	isYouTubeAlbumArtworkUrl,
} from '#lib/helpers/utils/youtube-image.ts'
import { getSavedYouTubeVideoId } from '#lib/library/discovery-tracks.ts'
import { knownOrUndefined } from '#lib/library/format.ts'
import type { InnerTubeSong } from './innertube.ts'

/** Durations are in milliseconds, unlike library tracks which use seconds. */
export interface DiscoverySong {
	trackId: string
	videoId: string
	title: string
	/** Credit exactly as displayed by the source, e.g. `Post Malone & Swae Lee`. */
	artist: string
	/** Individual artists, when the source lists them separately. */
	artists?: string[]
	album: string
	artwork: string
	duration: number
	browseId?: string
	year?: string
	releaseDate?: string
	genre?: string
	itunesTrackId?: number
	isExplicit: boolean
	metadataResolved?: boolean
}

// These placeholders are also persisted inside the metadata cache, so they are data
// markers and must not be translated.
const UNKNOWN_TITLE = 'Unknown title'
export const UNKNOWN_ARTIST = 'Unknown artist'
export const UNKNOWN_ALBUM = 'Single'

const COLLECTIVE_NAME = /\s&\s/
const ARTIST_SEPARATOR = /\s*;\s*|\s*,\s+(?!the\s)/i
const BRACKETS = /\([^)]*\)|\[[^\]]*\]/g
const TITLE_NOISE =
	/\b(official audio|official video|official music video|lyrics video|lyric video|lyrics|visualizer|audio|video|hd|4k)\b/g
const NON_ALPHANUMERIC = /[^a-z0-9 ]/g
const WHITESPACE = /\s+/g
const TOPIC_VEVO_SUFFIX = /\s+-\s+(topic|vevo)$/i

/**
 * Splits a credit line when the source did not list artists separately.
 * `&` is part of many names (`Earth, Wind & Fire`), so such credits stay whole:
 * an unsplit collaboration is recoverable, a mangled name is not.
 */
export const splitArtistCredit = (credit: string): string[] => {
	const trimmed = credit.trim()
	if (!trimmed) {
		return []
	}

	if (COLLECTIVE_NAME.test(trimmed)) {
		return [trimmed]
	}

	return trimmed
		.split(ARTIST_SEPARATOR)
		.map((artist) => artist.trim())
		.filter(Boolean)
}

export const getSongArtists = (song: Pick<DiscoverySong, 'artist' | 'artists'>): string[] =>
	song.artists && song.artists.length > 0 ? song.artists : splitArtistCredit(song.artist)

export const parseDurationMs = (value: string): number => {
	if (!value) {
		return 0
	}

	const parts = value.split(':').map((part) => Number(part.trim()))
	if (parts.some((part) => !Number.isFinite(part) || part < 0)) {
		return 0
	}

	return parts.reduce((total, part) => total * 60 + part, 0) * 1000
}

export const normalizeSongTitle = (value: string): string =>
	value
		.toLowerCase()
		.replace(BRACKETS, ' ')
		.replace(TITLE_NOISE, ' ')
		.replace(NON_ALPHANUMERIC, ' ')
		.replace(WHITESPACE, ' ')
		.trim()

export const normalizeSongArtist = (value: string): string =>
	normalizeSongTitle(value.replace(TOPIC_VEVO_SUFFIX, ''))

const isMissing = (value: string | undefined, placeholder: string): boolean => {
	const trimmed = value?.trim() ?? ''

	return trimmed === '' || trimmed === placeholder
}

const isMissingArtwork = (artwork: string | undefined): boolean =>
	isMissing(artwork, '') || artwork?.startsWith('/icons/') === true

const mergeAlbum = (existing: string, incoming: string | undefined): string => {
	if (!incoming || (isMissing(incoming, UNKNOWN_ALBUM) && !isMissing(existing, UNKNOWN_ALBUM))) {
		return existing
	}

	return incoming
}

/** Album covers of YouTube Music are authoritative, frames of a video are a last resort. */
const getArtworkRank = (artwork: string | undefined): number => {
	if (!artwork || isMissingArtwork(artwork)) {
		return 0
	}

	if (isRejectedYouTubeArtworkUrl(artwork)) {
		return 1
	}

	return isYouTubeAlbumArtworkUrl(artwork) ? 3 : 2
}

const mergeArtwork = (existing: string, incoming: string | undefined): string =>
	incoming && getArtworkRank(incoming) >= getArtworkRank(existing) ? incoming : existing

const mergeArtists = (
	existing: DiscoverySong,
	incoming: Partial<DiscoverySong>,
): Pick<DiscoverySong, 'artist' | 'artists'> => {
	if (!incoming.artist || isMissing(incoming.artist, UNKNOWN_ARTIST)) {
		return { artist: existing.artist, artists: existing.artists }
	}

	const sameCredit = incoming.artist === existing.artist

	return {
		artist: incoming.artist,
		artists: incoming.artists ?? (sameCredit ? existing.artists : undefined),
	}
}

/**
 * Merges incoming metadata into an existing song without overwriting
 * complete fields with missing or placeholder values.
 */
export const mergeSongMetadata = (
	existing: DiscoverySong,
	incoming: Partial<DiscoverySong>,
): DiscoverySong => ({
	...existing,
	...mergeArtists(existing, incoming),
	title:
		incoming.title && !isMissing(incoming.title, UNKNOWN_TITLE)
			? incoming.title
			: existing.title,
	album: mergeAlbum(existing.album, incoming.album),
	artwork: mergeArtwork(existing.artwork, incoming.artwork),
	duration: incoming.duration && incoming.duration > 0 ? incoming.duration : existing.duration,
	browseId: incoming.browseId || existing.browseId,
	year: incoming.year || existing.year,
	releaseDate: incoming.releaseDate || existing.releaseDate,
	genre: incoming.genre || existing.genre,
	itunesTrackId: incoming.itunesTrackId ?? existing.itunesTrackId,
	isExplicit: incoming.isExplicit ?? existing.isExplicit,
	metadataResolved: incoming.metadataResolved ?? existing.metadataResolved,
})

export const hasIncompleteMetadata = (song: DiscoverySong): boolean =>
	isMissing(song.artist, UNKNOWN_ARTIST) ||
	isMissing(song.album, UNKNOWN_ALBUM) ||
	isMissingArtwork(song.artwork) ||
	song.duration <= 0 ||
	!(song.year || song.genre)

export const songFromInnerTube = (item: InnerTubeSong): DiscoverySong => ({
	trackId: item.videoId,
	videoId: item.videoId,
	title: item.title || UNKNOWN_TITLE,
	artist: item.artist || UNKNOWN_ARTIST,
	artists: item.artists && item.artists.length > 0 ? item.artists : undefined,
	album: item.album || UNKNOWN_ALBUM,
	artwork: item.thumbnail || '',
	duration: parseDurationMs(item.duration),
	browseId: item.browseId,
	year: item.year,
	releaseDate: item.releaseDate,
	genre: item.genre,
	itunesTrackId: item.itunesTrackId,
	isExplicit: item.isExplicit,
})

/** Describes a track, saved or streamed, that plays the given YouTube video. */
export const songFromTrack = (track: Track, videoId: string): DiscoverySong => {
	const artists = track.artists.filter((artist) => knownOrUndefined(artist) !== undefined)

	return {
		trackId: videoId,
		videoId,
		title: track.name,
		artist: artists.join(', ') || UNKNOWN_ARTIST,
		artists: artists.length > 0 ? artists : undefined,
		album: knownOrUndefined(track.album) ?? UNKNOWN_ALBUM,
		artwork: track.artworkUrl ?? '',
		duration: track.duration * 1000,
		year: knownOrUndefined(track.year),
		genre: track.genre.find(Boolean),
		isExplicit: false,
	}
}

export const songFromSavedTrack = (track: Track): DiscoverySong | undefined => {
	const videoId = getSavedYouTubeVideoId(track)

	return videoId === undefined ? undefined : songFromTrack(track, videoId)
}
