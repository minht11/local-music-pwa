import type { InnerTubeSong } from './innertube.ts'

export interface DiscoverySong {
	trackId: string
	videoId: string
	title: string
	artist: string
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

interface CachedSongEntry {
	song: DiscoverySong
	cachedAt: number
}

interface CachedSearchEntry {
	videoIds: string[]
	cachedAt: number
}

const SONG_CACHE_KEY = 'adi-discovery.metadata-cache.v1'
const SEARCH_CACHE_KEY = 'adi-discovery.search-cache.v1'
const SONG_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000
const SEARCH_CACHE_TTL_MS = 15 * 60 * 1000
const MAX_CACHED_SONGS = 300
const MAX_CACHED_SEARCHES = 25

const isBrowserStorageAvailable = (): boolean =>
	typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function'

export const parseDurationMs = (value: string): number => {
	if (!value) {
		return 0
	}
	const parts = value.split(':').map((part) => Number(part.trim()))
	if (parts.length === 0 || parts.some((part) => !Number.isFinite(part) || part < 0)) {
		return 0
	}
	return parts.reduce((total, part) => total * 60 + part, 0) * 1000
}

export const formatDurationMs = (milliseconds = 0): string => {
	if (!milliseconds || milliseconds <= 0) {
		return ''
	}
	const totalSeconds = Math.floor(milliseconds / 1000)
	const hours = Math.floor(totalSeconds / 3600)
	const minutes = Math.floor((totalSeconds % 3600) / 60)
	const seconds = totalSeconds % 60
	if (hours > 0) {
		return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
	}
	return `${minutes}:${String(seconds).padStart(2, '0')}`
}

export const normalizeSongTitle = (value: string): string =>
	value
		.toLowerCase()
		.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
		.replace(
			/\b(official audio|official video|official music video|lyrics video|lyric video|lyrics|visualizer|audio|video|hd|4k)\b/g,
			' ',
		)
		.replace(/[^a-z0-9 ]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()

const TOPIC_VEVO_SUFFIX = /\s+-\s+(topic|vevo)$/i

export const normalizeSongArtist = (value: string): string =>
	normalizeSongTitle(value.replace(TOPIC_VEVO_SUFFIX, ''))

const isGenericArtist = (artist: string | undefined): boolean =>
	!artist || artist.trim() === '' || artist === 'Unknown artist'

const isGenericAlbum = (album: string | undefined): boolean =>
	!album || album.trim() === '' || album === 'Single'

const isGenericTitle = (title: string | undefined): boolean =>
	!title || title.trim() === '' || title === 'Unknown title'

const isGenericArtwork = (artwork: string | undefined): boolean =>
	!artwork || artwork.trim() === '' || artwork.startsWith('/icons/')

/**
 * Merges incoming metadata into an existing DiscoverySong without overwriting
 * rich/complete fields with missing or generic placeholders.
 */
export const mergeSongMetadata = (
	existing: DiscoverySong,
	incoming: Partial<DiscoverySong>,
): DiscoverySong => {
	const title =
		incoming.title && !isGenericTitle(incoming.title) ? incoming.title : existing.title
	const artist =
		incoming.artist && !isGenericArtist(incoming.artist) ? incoming.artist : existing.artist
	const album =
		incoming.album && !isGenericAlbum(incoming.album)
			? incoming.album
			: isGenericAlbum(existing.album) && incoming.album
				? incoming.album
				: existing.album

	let artwork = existing.artwork
	if (incoming.artwork && !isGenericArtwork(incoming.artwork)) {
		const incomingIsYouTube =
			incoming.artwork.includes('googleusercontent.com') ||
			incoming.artwork.includes('ggpht.com') ||
			incoming.artwork.includes('ytimg.com')
		const existingIsYouTube =
			existing.artwork.includes('googleusercontent.com') ||
			existing.artwork.includes('ggpht.com') ||
			existing.artwork.includes('ytimg.com')
		if (incomingIsYouTube || isGenericArtwork(existing.artwork) || !existingIsYouTube) {
			artwork = incoming.artwork
		}
	}

	return {
		...existing,
		title,
		artist,
		album,
		artwork,
		duration:
			incoming.duration && incoming.duration > 0 ? incoming.duration : existing.duration,
		browseId: incoming.browseId || existing.browseId,
		year: incoming.year || existing.year,
		releaseDate: incoming.releaseDate || existing.releaseDate,
		genre: incoming.genre || existing.genre,
		itunesTrackId: incoming.itunesTrackId ?? existing.itunesTrackId,
		isExplicit: incoming.isExplicit ?? existing.isExplicit,
		metadataResolved: incoming.metadataResolved ?? existing.metadataResolved,
	}
}

export const hasIncompleteMetadata = (song: DiscoverySong): boolean =>
	isGenericArtist(song.artist) ||
	isGenericAlbum(song.album) ||
	isGenericArtwork(song.artwork) ||
	song.duration <= 0 ||
	!(song.year || song.genre)

const readSongCache = (): Record<string, CachedSongEntry> => {
	if (!isBrowserStorageAvailable()) {
		return {}
	}
	try {
		const raw = localStorage.getItem(SONG_CACHE_KEY)
		if (!raw) {
			return {}
		}
		const parsed = JSON.parse(raw) as Record<string, CachedSongEntry>
		const now = Date.now()
		const valid: Record<string, CachedSongEntry> = {}
		for (const [key, entry] of Object.entries(parsed)) {
			if (entry?.song?.videoId && now - entry.cachedAt < SONG_CACHE_TTL_MS) {
				valid[key] = entry
			}
		}
		return valid
	} catch {
		return {}
	}
}

const writeSongCache = (cache: Record<string, CachedSongEntry>): void => {
	if (!isBrowserStorageAvailable()) {
		return
	}
	try {
		const entries = Object.entries(cache)
			.sort((a, b) => b[1].cachedAt - a[1].cachedAt)
			.slice(0, MAX_CACHED_SONGS)
		localStorage.setItem(SONG_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)))
	} catch {
		// Ignore quota errors on metadata cache
	}
}

export const getCachedSongMetadata = (videoId: string): DiscoverySong | undefined => {
	const cache = readSongCache()
	return cache[videoId]?.song
}

export const cacheSongMetadata = (songs: readonly DiscoverySong[]): void => {
	if (!(songs.length > 0 && isBrowserStorageAvailable())) {
		return
	}
	const cache = readSongCache()
	const now = Date.now()
	for (const song of songs) {
		const prev = cache[song.videoId]?.song
		cache[song.videoId] = {
			song: prev ? mergeSongMetadata(prev, song) : song,
			cachedAt: now,
		}
	}
	writeSongCache(cache)
}

export const getCachedSearchResults = (query: string): DiscoverySong[] | null => {
	if (!isBrowserStorageAvailable()) {
		return null
	}
	try {
		const raw = localStorage.getItem(SEARCH_CACHE_KEY)
		if (!raw) {
			return null
		}
		const searches = JSON.parse(raw) as Record<string, CachedSearchEntry>
		const normalizedQuery = query.trim().toLowerCase()
		const entry = searches[normalizedQuery]
		if (!entry || Date.now() - entry.cachedAt > SEARCH_CACHE_TTL_MS) {
			return null
		}
		const songCache = readSongCache()
		const songs = entry.videoIds
			.map((id) => songCache[id]?.song)
			.filter((song): song is DiscoverySong => Boolean(song))
		return songs.length > 0 ? songs : null
	} catch {
		return null
	}
}

export const cacheSearchResults = (query: string, songs: readonly DiscoverySong[]): void => {
	if (!(songs.length > 0 && isBrowserStorageAvailable())) {
		return
	}
	cacheSongMetadata(songs)
	try {
		const raw = localStorage.getItem(SEARCH_CACHE_KEY)
		const searches: Record<string, CachedSearchEntry> = raw ? JSON.parse(raw) : {}
		const now = Date.now()
		const normalizedQuery = query.trim().toLowerCase()
		searches[normalizedQuery] = {
			videoIds: songs.map((s) => s.videoId),
			cachedAt: now,
		}
		const trimmed = Object.entries(searches)
			.filter(([, item]) => now - item.cachedAt <= SEARCH_CACHE_TTL_MS)
			.sort((a, b) => b[1].cachedAt - a[1].cachedAt)
			.slice(0, MAX_CACHED_SEARCHES)
		localStorage.setItem(SEARCH_CACHE_KEY, JSON.stringify(Object.fromEntries(trimmed)))
	} catch {
		// Ignore quota errors
	}
}

export const mapInnerTubeSong = (item: InnerTubeSong): DiscoverySong => {
	const mapped: DiscoverySong = {
		trackId: item.videoId,
		videoId: item.videoId,
		title: item.title || 'Unknown title',
		artist: item.artist || 'Unknown artist',
		album: item.album || 'Single',
		artwork: item.thumbnail || '',
		duration: parseDurationMs(item.duration),
		browseId: item.browseId,
		year: item.year,
		releaseDate: item.releaseDate,
		genre: item.genre,
		itunesTrackId: item.itunesTrackId,
		isExplicit: item.isExplicit,
	}
	const cached = getCachedSongMetadata(item.videoId)
	return cached ? mergeSongMetadata(cached, mapped) : mapped
}
