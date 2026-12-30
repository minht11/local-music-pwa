import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { invokeDesktop } from '#lib/platform/desktop.ts'
import {
	clearNativeMediaSession,
	updateNativeMediaSession,
} from '#lib/platform/native-media-session.ts'

vi.mock('#lib/platform/desktop.ts', () => ({
	isDesktopApp: () => true,
	invokeDesktop: vi.fn(),
	listenDesktop: vi.fn(),
}))

const update = (title: string, positionSeconds = 1, cover = `https://example.com/${title}.jpg`) =>
	updateNativeMediaSession(
		{ title, artist: 'Artist', durationSeconds: 100, positionSeconds, playing: true },
		cover,
		title,
	)

const getPayloads = () =>
	vi
		.mocked(invokeDesktop)
		.mock.calls.filter(([command]) => command === 'native_media_update')
		.map(([, args]) => args?.payload as Record<string, unknown>)

const createImageResponse = () =>
	Promise.resolve(new Response(new Blob(['cover'], { type: 'image/png' })))

describe('updateNativeMediaSession', () => {
	const decode = vi.fn(() => Promise.resolve())

	beforeEach(() => {
		vi.stubGlobal('fetch', vi.fn(createImageResponse))
		vi.stubGlobal(
			'Image',
			class {
				src = ''
				decode = decode
			},
		)
	})

	afterEach(async () => {
		await clearNativeMediaSession()
		vi.unstubAllGlobals()
		vi.resetAllMocks()
		decode.mockImplementation(() => Promise.resolve())
	})

	it('shows the song first, then its cover, which is sent once', async () => {
		await update('Song')
		await update('Song', 2)

		const [first, second, third] = getPayloads()
		expect(first).toMatchObject({ title: 'Song', keepArtwork: false })
		expect(first?.artworkData).toBeUndefined()
		expect(second).toMatchObject({ artworkData: btoa('cover'), keepArtwork: false })
		expect(third).toMatchObject({ positionSeconds: 2, keepArtwork: true })
		expect(third?.artworkData).toBeUndefined()
		expect(fetch).toHaveBeenCalledOnce()
	})

	it('sends the cover again after a failure', async () => {
		await update('Failure')
		vi.mocked(invokeDesktop).mockRejectedValueOnce(new Error('unavailable'))
		await expect(update('Failure', 2)).rejects.toThrow('unavailable')
		await update('Failure', 3)

		expect(getPayloads().at(-1)?.artworkData).toBe(btoa('cover'))
	})

	it('loads a slow cover once although the position keeps changing', async () => {
		let respond: () => void = () => {}
		vi.mocked(fetch).mockImplementation(
			() =>
				new Promise((resolve) => {
					respond = () => void createImageResponse().then(resolve)
				}),
		)
		const first = update('Slow')
		await update('Slow', 2)
		await update('Slow', 3)
		respond()
		await first

		expect(fetch).toHaveBeenCalledOnce()
		expect(getPayloads().at(-1)).toMatchObject({
			positionSeconds: 3,
			artworkData: btoa('cover'),
		})
	})

	it('does not show the cover of the previous song', async () => {
		let respond: () => void = () => {}
		vi.mocked(fetch).mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					respond = () => void createImageResponse().then(resolve)
				}),
		)
		const previous = update('Previous')
		vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 404 }))
		await update('Next')
		respond()
		await previous

		const last = getPayloads().at(-1)
		expect(last).toMatchObject({ title: 'Next' })
		expect(last?.artworkData).toBeUndefined()
	})

	it('never sends an image that does not decode', async () => {
		decode.mockImplementation(() => Promise.reject(new Error('broken')))
		await update('Broken')

		expect(getPayloads()).toHaveLength(1)
		expect(getPayloads()[0]?.artworkData).toBeUndefined()
	})

	it('leaves covers that only the desktop side can read to it', async () => {
		vi.mocked(fetch).mockRejectedValue(new TypeError('Failed to fetch'))
		await update('Remote')

		expect(getPayloads().at(-1)).toMatchObject({
			artworkUrl: 'https://example.com/Remote.jpg',
		})
	})

	it('clears once', async () => {
		await update('Cleared')
		vi.mocked(invokeDesktop).mockClear()
		await clearNativeMediaSession()
		await clearNativeMediaSession()

		expect(invokeDesktop).toHaveBeenCalledOnce()
	})
})
