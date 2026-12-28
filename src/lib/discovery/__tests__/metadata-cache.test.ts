import { beforeEach, describe, expect, it } from 'vitest'
import {
	cacheSearchResults,
	cacheSongMetadata,
	type DiscoverySong,
	formatDurationMs,
	getCachedSearchResults,
	getCachedSongMetadata,
	hasIncompleteMetadata,
	mergeSongMetadata,
	normalizeSongArtist,
	normalizeSongTitle,
	parseDurationMs,
} from '#lib/discovery/metadata-cache.ts'

const makeSong = (overrides: Partial<DiscoverySong> = {}): DiscoverySong => ({
	trackId: 'ApXoWvfEYVU',
	videoId: 'ApXoWvfEYVU',
	title: 'Sunflower',
	artist: 'Post Malone & Swae Lee',
	album: 'Hollywood’s Bleeding',
	artwork: 'https://is1-ssl.mzstatic.com/image/thumb/600x600bb.jpg',
	duration: 158_000,
	year: '2019',
	genre: 'Hip-Hop/Rap',
	isExplicit: false,
	...overrides,
})

describe('discovery metadata-cache', () => {
	beforeEach(() => {
		localStorage.clear()
	})

	it('parses and formats durations accurately', () => {
		expect(parseDurationMs('2:38')).toBe(158_000)
		expect(parseDurationMs('1:02:05')).toBe(3_725_000)
		expect(parseDurationMs('')).toBe(0)
		expect(formatDurationMs(158_000)).toBe('2:38')
		expect(formatDurationMs(3_725_000)).toBe('1:02:05')
	})

	it('normalizes titles and artists by stripping noise tags', () => {
		expect(normalizeSongTitle('Sunflower (Official Audio) [4K]')).toBe('sunflower')
		expect(normalizeSongArtist('Post Malone - Topic')).toBe('post malone')
	})

	it('never overwrites rich metadata with generic placeholders', () => {
		const rich = makeSong()
		const merged = mergeSongMetadata(rich, {
			title: 'Unknown title',
			artist: 'Unknown artist',
			album: 'Single',
			artwork: 'https://lh3.googleusercontent.com/fallback=w544-h544-l90-rj',
			duration: 0,
		})

		expect(merged.title).toBe('Sunflower')
		expect(merged.artist).toBe('Post Malone & Swae Lee')
		expect(merged.album).toBe('Hollywood’s Bleeding')
		expect(merged.artwork).toBe('https://lh3.googleusercontent.com/fallback=w544-h544-l90-rj')
		expect(merged.duration).toBe(158_000)
	})

	it('keeps YouTube Music artwork when iTunes supplies fallback metadata', () => {
		const youtubeSong = makeSong({
			artwork: 'https://lh3.googleusercontent.com/ytmusic-cover=w544-h544-l90-rj',
		})
		const merged = mergeSongMetadata(youtubeSong, {
			artwork: 'https://is1-ssl.mzstatic.com/image/thumb/600x600bb.jpg',
		})

		expect(merged.artwork).toBe(youtubeSong.artwork)
	})

	it('detects incomplete metadata and caches resolved search results', () => {
		expect(hasIncompleteMetadata(makeSong())).toBe(false)
		expect(hasIncompleteMetadata(makeSong({ album: 'Single', year: undefined }))).toBe(true)

		const song = makeSong()
		cacheSongMetadata([song])
		expect(getCachedSongMetadata(song.videoId)?.album).toBe('Hollywood’s Bleeding')

		cacheSearchResults('sunflower', [song])
		const cached = getCachedSearchResults('Sunflower')
		expect(cached).toHaveLength(1)
		expect(cached?.[0]?.videoId).toBe(song.videoId)
	})
})
