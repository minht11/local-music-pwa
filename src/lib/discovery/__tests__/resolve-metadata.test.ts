import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveInnerTubeMetadata } from '#lib/discovery/innertube.ts'
import { getCachedSongMetadata } from '#lib/discovery/metadata-cache.ts'
import { resolveSongMetadata } from '#lib/discovery/resolve-metadata.ts'
import type { DiscoverySong } from '#lib/discovery/song.ts'

vi.mock('#lib/discovery/innertube.ts', () => ({ resolveInnerTubeMetadata: vi.fn() }))

const song: DiscoverySong = {
	trackId: 'video',
	videoId: 'video',
	title: 'Sunflower',
	artist: 'Unknown artist',
	album: 'Single',
	artwork: '',
	duration: 0,
	isExplicit: false,
}

const resolved = {
	videoId: 'video',
	title: 'Sunflower',
	artist: 'Post Malone & Swae Lee',
	artists: ['Post Malone', 'Swae Lee'],
	album: 'Hollywood’s Bleeding',
	duration: '2:38',
	thumbnail: 'https://is1-ssl.mzstatic.com/cover.jpg',
	isExplicit: false,
	isFinal: true,
}

describe('resolveSongMetadata', () => {
	afterEach(() => {
		vi.resetAllMocks()
		localStorage.clear()
	})

	it('fills every gap and remembers the result', async () => {
		vi.mocked(resolveInnerTubeMetadata).mockResolvedValue(resolved)

		const result = await resolveSongMetadata(song)

		expect(result.song).toEqual(
			expect.objectContaining({
				artist: 'Post Malone & Swae Lee',
				artists: ['Post Malone', 'Swae Lee'],
				album: 'Hollywood’s Bleeding',
				duration: 158_000,
				metadataResolved: true,
			}),
		)
		expect(result.appleArtwork).toBe(resolved.thumbnail)
		expect(getCachedSongMetadata('video')?.duration).toBe(158_000)
	})

	it('allows another attempt when a source was unavailable', async () => {
		vi.mocked(resolveInnerTubeMetadata).mockResolvedValue({ ...resolved, isFinal: false })

		expect((await resolveSongMetadata(song)).song.metadataResolved).toBe(false)
	})
})
