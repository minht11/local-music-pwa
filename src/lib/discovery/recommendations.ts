import { type DiscoverySong, getSongArtists, UNKNOWN_ARTIST } from './song.ts'

const MIN_SONG_DURATION_MS = 75_000
const MAX_SONG_DURATION_MS = 600_000
const SHORTLIST_SIZE = 5
const MIN_WEIGHT = 0.05
/** Trust in each query of {@link getRecommendationQueries}, by its position. */
const QUERY_WEIGHTS = [0.12, 0.2, 0.08]
const NON_ALPHANUMERIC = /[^\p{L}\p{N}]/gu

const normalize = (value: string): string => value.toLowerCase().replace(NON_ALPHANUMERIC, '')

const joinWords = (words: readonly (string | undefined)[]): string =>
	words.filter(Boolean).join(' ')

export const getRecommendationQueries = (seed: DiscoverySong): string[] => {
	const artist = seed.artist === UNKNOWN_ARTIST ? undefined : getSongArtists(seed).join(', ')

	return [
		...new Set([
			joinWords([artist || 'Music', seed.genre, 'songs']),
			joinWords(['songs like', seed.title, artist]),
			joinWords([seed.genre, 'popular songs']),
		]),
	]
}

/** First playable results that were not heard yet, in search order. */
export const pickUpcomingSongs = (
	results: readonly (readonly DiscoverySong[])[],
	seenVideoIds: ReadonlySet<string>,
	limit: number,
): DiscoverySong[] => {
	const picked = new Map<string, DiscoverySong>()
	for (const song of results.flat()) {
		if (picked.size === limit) {
			break
		}
		if (song.videoId && !seenVideoIds.has(song.videoId)) {
			picked.set(song.videoId, song)
		}
	}

	return [...picked.values()]
}

const getGenreScore = (seedGenre: string | undefined, genre: string | undefined): number => {
	if (!seedGenre) {
		return 0.12
	}

	return genre?.toLowerCase().includes(seedGenre.toLowerCase()) ? 0.34 : 0
}

/**
 * Blends query relevance, genre affinity, artist variety and track length. The rank
 * bonus is deliberately small so that one search query cannot dominate.
 */
const scoreSong = (
	seed: DiscoverySong,
	song: DiscoverySong,
	queryIndex: number,
	rank: number,
): number => {
	const isSameArtist = normalize(song.artist) === normalize(seed.artist)
	const isSongLength =
		song.duration >= MIN_SONG_DURATION_MS && song.duration <= MAX_SONG_DURATION_MS

	return (
		(QUERY_WEIGHTS[queryIndex] ?? 0) +
		getGenreScore(seed.genre, song.genre) +
		(isSameArtist ? 0.08 : 0.22) +
		(isSongLength ? 0.12 : 0) +
		Math.max(0, 0.08 - rank * 0.008)
	)
}

const isSameSong = (a: DiscoverySong, b: DiscoverySong): boolean =>
	normalize(a.title) === normalize(b.title) && normalize(a.artist) === normalize(b.artist)

/**
 * Picks the song that continues the radio. Chooses among the strongest matches at random,
 * weighted by score, so the same seed does not always lead to the same song.
 */
export const pickNextSong = (
	seed: DiscoverySong,
	results: readonly (readonly DiscoverySong[])[],
	seenVideoIds: ReadonlySet<string>,
	random: () => number = Math.random,
): DiscoverySong | undefined => {
	const candidates = new Map<string, { song: DiscoverySong; score: number }>()
	for (const [queryIndex, songs] of results.entries()) {
		for (const [rank, song] of songs.entries()) {
			if (!song.videoId || seenVideoIds.has(song.videoId) || isSameSong(song, seed)) {
				continue
			}

			const score = scoreSong(seed, song, queryIndex, rank)
			if (score > (candidates.get(song.videoId)?.score ?? 0)) {
				candidates.set(song.videoId, { song, score })
			}
		}
	}

	const shortlist = [...candidates.values()]
		.sort((a, b) => b.score - a.score)
		.slice(0, SHORTLIST_SIZE)
		.map(({ song, score }, index) => ({
			song,
			weight: Math.max(MIN_WEIGHT, score) / (1 + index * 0.2),
		}))

	let roll = random() * shortlist.reduce((total, { weight }) => total + weight, 0)
	for (const { song, weight } of shortlist) {
		roll -= weight
		if (roll <= 0) {
			return song
		}
	}

	return shortlist[0]?.song
}
