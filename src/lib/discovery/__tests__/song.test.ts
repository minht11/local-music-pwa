import { describe, expect, it } from 'vitest'
import { type Track, UNKNOWN_ITEM } from '#lib/db/entities.ts'
import type { InnerTubeSong } from '#lib/discovery/innertube.ts'
import {
	type DiscoverySong,
	getSongArtists,
	hasIncompleteMetadata,
	mergeSongMetadata,
	normalizeSongArtist,
	normalizeSongTitle,
	parseDurationMs,
	songFromInnerTube,
	songFromSavedTrack,
	songFromTrack,
	splitArtistCredit,
} from '#lib/discovery/song.ts'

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

const makeTrack = (overrides: Partial<Track> = {}): Track =>
	({
		id: 1,
		uuid: 'discovery:youtube:ApXoWvfEYVU',
		name: 'Sunflower',
		artists: ['Post Malone', 'Swae Lee'],
		album: 'Hollywood’s Bleeding',
		duration: 158,
		genre: ['Hip-Hop/Rap'],
		year: '2019',
		...overrides,
	}) as Track

describe('durations', () => {
	it('parses them into milliseconds', () => {
		expect(parseDurationMs('2:38')).toBe(158_000)
		expect(parseDurationMs('1:02:05')).toBe(3_725_000)
	})

	it.each(['', 'live', '1:-2'])('treats %j as unknown', (value) => {
		expect(parseDurationMs(value)).toBe(0)
	})

	it('converts the seconds of a library track', () => {
		expect(songFromTrack(makeTrack(), 'id').duration).toBe(158_000)
	})

	it('keeps very short tracks, which look like seconds, in the right unit', () => {
		expect(songFromTrack(makeTrack({ duration: 0.5 }), 'id').duration).toBe(500)
		expect(songFromTrack(makeTrack({ duration: 5400 }), 'id').duration).toBe(5_400_000)
	})
})

describe('artist credits', () => {
	it('splits lists', () => {
		expect(splitArtistCredit('Drake, Future')).toEqual(['Drake', 'Future'])
		expect(splitArtistCredit('Drake; Future')).toEqual(['Drake', 'Future'])
	})

	it.each(['Earth, Wind & Fire', 'Simon & Garfunkel', 'Tyler, The Creator'])(
		'keeps %j whole',
		(name) => {
			expect(splitArtistCredit(name)).toEqual([name])
		},
	)

	it('prefers artists listed by the source', () => {
		const artists = ['Post Malone', 'Swae Lee']

		expect(getSongArtists(makeSong({ artists }))).toEqual(artists)
		expect(getSongArtists(makeSong({ artists: [] }))).toEqual(['Post Malone & Swae Lee'])
	})
})

describe('normalization', () => {
	it('strips noise tags', () => {
		expect(normalizeSongTitle('Sunflower (Official Audio) [4K]')).toBe('sunflower')
		expect(normalizeSongArtist('Post Malone - Topic')).toBe('post malone')
	})
})

describe('merging', () => {
	it('never overwrites rich metadata with placeholders', () => {
		const artwork = 'https://lh3.googleusercontent.com/fallback=w544-h544-l90-rj'
		const merged = mergeSongMetadata(makeSong(), {
			title: 'Unknown title',
			artist: 'Unknown artist',
			album: 'Single',
			artwork,
			duration: 0,
		})

		expect(merged).toEqual(expect.objectContaining({ ...makeSong(), artwork }))
	})

	it('keeps YouTube Music artwork over other sources', () => {
		const artwork = 'https://lh3.googleusercontent.com/ytmusic-cover=w544-h544-l90-rj'
		const merged = mergeSongMetadata(makeSong({ artwork }), { artwork: makeSong().artwork })

		expect(merged.artwork).toBe(artwork)
	})

	it('prefers album covers over video frames in either order', () => {
		const frame = 'https://i.ytimg.com/vi/id/hqdefault.jpg'
		const cover = makeSong().artwork

		expect(mergeSongMetadata(makeSong({ artwork: frame }), { artwork: cover }).artwork).toBe(
			cover,
		)
		expect(mergeSongMetadata(makeSong(), { artwork: frame }).artwork).toBe(cover)
	})

	it('drops the artist list once the credit it describes changed', () => {
		const song = makeSong({ artists: ['Post Malone', 'Swae Lee'] })

		expect(mergeSongMetadata(song, { artist: song.artist }).artists).toEqual(song.artists)
		expect(mergeSongMetadata(song, { artist: 'Someone' }).artists).toBeUndefined()
	})

	it('detects incomplete metadata', () => {
		expect(hasIncompleteMetadata(makeSong())).toBe(false)
		expect(hasIncompleteMetadata(makeSong({ album: 'Single' }))).toBe(true)
	})
})

describe('conversions', () => {
	it('fills gaps of a search result with placeholders', () => {
		const item: InnerTubeSong = {
			videoId: 'id',
			title: '',
			artist: '',
			album: '',
			duration: '',
			thumbnail: '',
			isExplicit: false,
		}

		expect(songFromInnerTube(item)).toEqual(
			expect.objectContaining({
				title: 'Unknown title',
				artist: 'Unknown artist',
				album: 'Single',
				duration: 0,
			}),
		)
	})

	it('does not leak the unknown marker of the library', () => {
		const song = songFromTrack(
			makeTrack({ artists: [UNKNOWN_ITEM], album: UNKNOWN_ITEM, year: UNKNOWN_ITEM }),
			'id',
		)

		expect(song.artist).toBe('Unknown artist')
		expect(song.album).toBe('Single')
		expect(song.year).toBeUndefined()
	})

	it('only accepts library tracks that came from YouTube', () => {
		expect(songFromSavedTrack(makeTrack())?.videoId).toBe('ApXoWvfEYVU')
		expect(songFromSavedTrack(makeTrack({ uuid: crypto.randomUUID() }))).toBeUndefined()
	})
})
