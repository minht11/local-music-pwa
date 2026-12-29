import type { InnerTubeSong } from './innertube.ts'
import { type DiscoverySong, mergeSongMetadata, songFromInnerTube } from './song.ts'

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

type CacheRecord<Entry> = Record<string, Entry>

/** Storage can be unavailable or hold data from other versions, a cache must survive both. */
const readCache = <Entry extends { cachedAt: number }>(
	key: string,
	ttl: number,
): CacheRecord<Entry> => {
	try {
		const raw = localStorage.getItem(key)
		if (!raw) {
			return {}
		}

		const now = Date.now()
		const entries = Object.entries(JSON.parse(raw) as CacheRecord<Entry>)

		return Object.fromEntries(entries.filter(([, entry]) => now - entry.cachedAt < ttl))
	} catch {
		return {}
	}
}

const writeCache = <Entry extends { cachedAt: number }>(
	key: string,
	cache: CacheRecord<Entry>,
	limit: number,
): void => {
	const newest = Object.entries(cache)
		.sort(([, a], [, b]) => b.cachedAt - a.cachedAt)
		.slice(0, limit)

	try {
		localStorage.setItem(key, JSON.stringify(Object.fromEntries(newest)))
	} catch {
		// Losing a cache write (quota, disabled storage) only costs a refetch.
	}
}

const readSongCache = () => readCache<CachedSongEntry>(SONG_CACHE_KEY, SONG_CACHE_TTL_MS)
const readSearchCache = () => readCache<CachedSearchEntry>(SEARCH_CACHE_KEY, SEARCH_CACHE_TTL_MS)

const searchKey = (query: string): string => query.trim().toLowerCase()

export const getCachedSongMetadata = (videoId: string): DiscoverySong | undefined =>
	readSongCache()[videoId]?.song

export const cacheSongMetadata = (songs: readonly DiscoverySong[]): void => {
	if (songs.length === 0) {
		return
	}

	const cache = readSongCache()
	const cachedAt = Date.now()
	for (const song of songs) {
		const previous = cache[song.videoId]?.song
		cache[song.videoId] = {
			song: previous ? mergeSongMetadata(previous, song) : song,
			cachedAt,
		}
	}

	writeCache(SONG_CACHE_KEY, cache, MAX_CACHED_SONGS)
}

export const getCachedSearchResults = (query: string): DiscoverySong[] | null => {
	const entry = readSearchCache()[searchKey(query)]
	if (!entry) {
		return null
	}

	const songCache = readSongCache()
	const songs = entry.videoIds
		.map((id) => songCache[id]?.song)
		.filter((song) => song !== undefined)

	return songs.length > 0 ? songs : null
}

export const cacheSearchResults = (query: string, songs: readonly DiscoverySong[]): void => {
	if (songs.length === 0) {
		return
	}

	cacheSongMetadata(songs)

	const searches = readSearchCache()
	searches[searchKey(query)] = {
		videoIds: songs.map((song) => song.videoId),
		cachedAt: Date.now(),
	}
	writeCache(SEARCH_CACHE_KEY, searches, MAX_CACHED_SEARCHES)
}

/** Maps a search result, keeping richer fields already known about the same video. */
export const mapInnerTubeSong = (item: InnerTubeSong): DiscoverySong => {
	const song = songFromInnerTube(item)
	const cached = getCachedSongMetadata(item.videoId)

	return cached ? mergeSongMetadata(cached, song) : song
}
