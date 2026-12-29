import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { invokeDesktop } from '#lib/platform/desktop.ts'
import { updateNativeMediaSession } from '#lib/platform/native-media-session.ts'

vi.mock('#lib/platform/desktop.ts', () => ({
	isDesktopApp: () => true,
	invokeDesktop: vi.fn(),
	listenDesktop: vi.fn(),
}))

const update = (positionSeconds: number) =>
	updateNativeMediaSession(
		{ title: 'Song', artist: 'Artist', durationSeconds: 100, positionSeconds, playing: true },
		'https://example.com/cover.jpg',
		'track',
	)

const getPayload = (call: number) =>
	vi.mocked(invokeDesktop).mock.calls[call]?.[1]?.payload as Record<string, unknown>

describe('updateNativeMediaSession', () => {
	beforeEach(() => {
		vi.stubGlobal(
			'fetch',
			vi.fn(() => Promise.resolve(new Response(new Blob(['cover'], { type: 'image/png' })))),
		)
	})

	afterEach(() => {
		vi.unstubAllGlobals()
		vi.resetAllMocks()
	})

	it('sends the cover once and again after a failure', async () => {
		await update(1)
		expect(getPayload(0)).toEqual(
			expect.objectContaining({ artworkData: btoa('cover'), keepArtwork: false }),
		)

		await update(2)
		expect(getPayload(1)).toEqual(expect.objectContaining({ keepArtwork: true }))
		expect(getPayload(1).artworkData).toBeUndefined()

		vi.mocked(invokeDesktop).mockRejectedValueOnce(new Error('unavailable'))
		await expect(update(3)).rejects.toThrow('unavailable')
		await update(4)
		expect(getPayload(3).artworkData).toBe(btoa('cover'))
	})
})
