import { afterEach, describe, expect, it, vi } from 'vitest'
import {
	cacheSearchResults,
	cacheSongMetadata,
	getCachedSearchResults,
	getCachedSongMetadata,
	mapInnerTubeSong,
} from '#lib/discovery/metadata-cache.ts'
import type { DiscoverySong } from '#lib/discovery/song.ts'

const DAY_MS = 24 * 60 * 60 * 1000

const makeSong = (overrides: Partial<DiscoverySong> = {}): DiscoverySong => ({
	trackId: 'video',
	videoId: 'video',
	title: 'Sunflower',
	artist: 'Post Malone',
	album: 'Hollywood’s Bleeding',
	artwork: '',
	duration: 158_000,
	isExplicit: false,
	...overrides,
})

describe('discovery metadata cache', () => {
	afterEach(() => {
		vi.useRealTimers()
		localStorage.clear()
	})

	it('returns cached search results regardless of the query casing', () => {
		cacheSearchResults('sunflower', [makeSong()])

		expect(getCachedSearchResults(' Sunflower ')).toEqual([makeSong()])
		expect(getCachedSearchResults('other')).toBeNull()
	})

	it('merges newer metadata into the cached song', () => {
		cacheSongMetadata([makeSong({ year: '2019' })])
		cacheSongMetadata([makeSong({ album: 'Single' })])

		expect(getCachedSongMetadata('video')).toEqual(
			expect.objectContaining({ album: 'Hollywood’s Bleeding', year: '2019' }),
		)
	})

	it('completes search results from the cache', () => {
		cacheSongMetadata([makeSong({ genre: 'Pop' })])
		const mapped = mapInnerTubeSong({
			videoId: 'video',
			title: 'Sunflower',
			artist: 'Post Malone',
			album: '',
			duration: '2:38',
			thumbnail: '',
			isExplicit: false,
		})

		expect(mapped).toEqual(
			expect.objectContaining({ album: 'Hollywood’s Bleeding', genre: 'Pop' }),
		)
	})

	it('expires entries', () => {
		vi.useFakeTimers()
		cacheSongMetadata([makeSong()])
		vi.advanceTimersByTime(8 * DAY_MS)

		expect(getCachedSongMetadata('video')).toBeUndefined()
	})

	it('survives corrupted storage', () => {
		localStorage.setItem('adi-discovery.metadata-cache.v1', '{broken')

		expect(getCachedSongMetadata('video')).toBeUndefined()
	})
})
