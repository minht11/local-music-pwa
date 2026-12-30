import { afterEach, describe, expect, it, vi } from 'vitest'
import { invokeDesktop } from '#lib/platform/desktop.ts'
import { downloadInnerTubeTrack } from '../innertube.ts'

vi.mock('#lib/platform/desktop.ts', () => ({ invokeDesktop: vi.fn() }))

const createAudioResponse = (): ArrayBuffer => {
	const header = new TextEncoder().encode(
		JSON.stringify({ durationSeconds: 1, mimeType: 'audio/mp4', extension: 'm4a' }),
	)
	const response = new Uint8Array(4 + header.length + 1)
	new DataView(response.buffer).setUint32(0, header.length, true)
	response.set(header, 4)
	response[4 + header.length] = 1

	return response.buffer
}

describe('InnerTube audio fallback', () => {
	afterEach(() => {
		vi.resetAllMocks()
	})

	it('passes track tags and cover to the native audio tagger', async () => {
		vi.mocked(invokeDesktop).mockResolvedValue(createAudioResponse())

		await downloadInnerTubeTrack({
			videoId: 'video-123',
			title: 'Song title',
			artist: 'Song artist',
			album: 'Song album',
			artwork: 'https://lh3.googleusercontent.com/album-cover=w544-h544-l90-rj',
		})

		expect(invokeDesktop).toHaveBeenCalledWith('download_track_bytes', {
			videoId: 'video-123',
			metadata: {
				title: 'Song title',
				artist: 'Song artist',
				album: 'Song album',
				artworkUrl: 'https://lh3.googleusercontent.com/album-cover=w544-h544-l90-rj',
			},
		})
	})
})
