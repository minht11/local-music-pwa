import { describe, expect, it } from 'vitest'
import {
	getRecommendationQueries,
	pickNextSong,
	pickUpcomingSongs,
} from '#lib/discovery/recommendations.ts'
import type { DiscoverySong } from '#lib/discovery/song.ts'

const createSong = (videoId: string, overrides: Partial<DiscoverySong> = {}): DiscoverySong => ({
	trackId: videoId,
	videoId,
	title: videoId,
	artist: `Artist of ${videoId}`,
	album: 'Album',
	artwork: '',
	duration: 200_000,
	isExplicit: false,
	...overrides,
})

const seed = createSong('seed', { genre: 'Pop' })

describe('recommendation queries', () => {
	it('describe the seed', () => {
		expect(getRecommendationQueries(seed)).toEqual([
			'Artist of seed Pop songs',
			'songs like seed Artist of seed',
			'Pop popular songs',
		])
	})

	it('omit an unknown artist', () => {
		const queries = getRecommendationQueries(createSong('seed', { artist: 'Unknown artist' }))

		expect(queries.join(' ')).not.toContain('Unknown')
	})
})

describe('pickUpcomingSongs', () => {
	it('skips heard songs and duplicates', () => {
		const results = [
			[createSong('a'), createSong('b')],
			[createSong('b'), createSong('c'), createSong('d')],
		]

		const picked = pickUpcomingSongs(results, new Set(['a']), 2)

		expect(picked.map((song) => song.videoId)).toEqual(['b', 'c'])
	})
})

describe('pickNextSong', () => {
	it('never returns the seed or another upload of it', () => {
		const reupload = createSong('other', { title: seed.title, artist: seed.artist })

		expect(pickNextSong(seed, [[seed, reupload]], new Set(['seed']))).toBeUndefined()
	})

	it('prefers the genre and song length of the seed', () => {
		const match = createSong('match', { genre: 'Pop' })
		const mix = createSong('mix', { duration: 3_600_000 })

		expect(pickNextSong(seed, [[mix, match]], new Set(), () => 0)).toBe(match)
	})

	it('can pick weaker candidates', () => {
		const songs = [createSong('a'), createSong('b'), createSong('c')]

		expect(pickNextSong(seed, [songs], new Set(), () => 0.999)?.videoId).toBe('c')
	})
})
