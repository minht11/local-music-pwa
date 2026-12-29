import { afterEach, describe, expect, it, vi } from 'vitest'
import { getInnerTubeArtistArtwork } from '#lib/discovery/innertube.ts'
import { invokeDesktop } from '#lib/platform/desktop.ts'

vi.mock('#lib/platform/desktop.ts', () => ({ invokeDesktop: vi.fn() }))

describe('YouTube artist artwork', () => {
	afterEach(() => {
		vi.resetAllMocks()
	})

	it('fetches and reuses a validated YouTube artist image', async () => {
		vi.mocked(invokeDesktop).mockResolvedValue('https://yt3.ggpht.com/artist=s512')

		const first = getInnerTubeArtistArtwork('Artist Name')
		const second = getInnerTubeArtistArtwork(' artist name ')

		expect(first).toBe(second)
		expect(await first).toBe('https://yt3.ggpht.com/artist=s512')
		expect(invokeDesktop).toHaveBeenCalledOnce()
		expect(invokeDesktop).toHaveBeenCalledWith('innertube_artist_artwork', {
			artistName: 'Artist Name',
		})
	})

	it('rejects image URLs outside YouTube image hosts', async () => {
		vi.mocked(invokeDesktop).mockResolvedValue('https://example.com/image.jpg')

		await expect(getInnerTubeArtistArtwork('Different Artist')).resolves.toBeUndefined()
	})
})
