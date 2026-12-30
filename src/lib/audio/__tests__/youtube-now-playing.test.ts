import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
	getYouTubeMetadata,
	hasYouTubeFrame,
	onYouTubeMetadata,
	publishYouTubeMetadata,
} from '../youtube-now-playing.ts'

const createMetadata = (title: string, artwork?: string) => ({
	title,
	artist: 'Artist',
	album: 'Album',
	artwork,
})

describe('YouTube Now Playing metadata', () => {
	const decode = vi.fn(() => Promise.resolve())

	beforeEach(() => {
		vi.stubGlobal(
			'Image',
			class {
				src = ''
				decode = decode
			},
		)
	})

	afterEach(() => {
		vi.unstubAllGlobals()
		vi.resetAllMocks()
		decode.mockImplementation(() => Promise.resolve())
	})

	it('shows the song first and its cover once that has decoded', async () => {
		const seen: unknown[] = []
		const stop = onYouTubeMetadata('one', () => seen.push(getYouTubeMetadata('one')))
		const metadata = createMetadata('One', 'https://example.com/one.jpg')

		publishYouTubeMetadata('one', metadata)
		expect(seen).toEqual([{ ...metadata, artwork: undefined }])
		await vi.waitFor(() => expect(seen).toHaveLength(2))
		expect(seen[1]).toEqual(metadata)

		// WebKit loads the cover anew whenever metadata is set.
		publishYouTubeMetadata('one', { ...metadata })
		expect(seen).toHaveLength(2)
		stop()
	})

	it('gives a frame only the metadata of its own video', () => {
		const listener = vi.fn()
		const stop = onYouTubeMetadata('previous', listener)
		publishYouTubeMetadata('next', createMetadata('Next'))

		expect(listener).not.toHaveBeenCalled()
		expect(getYouTubeMetadata('previous')).toBeUndefined()
		expect(getYouTubeMetadata('next')?.title).toBe('Next')
		expect(hasYouTubeFrame('previous')).toBe(true)
		stop()
		expect(hasYouTubeFrame('previous')).toBe(false)
	})

	it('ignores the cover of a song that is no longer playing', async () => {
		let finish: () => void = () => {}
		decode.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve
				}),
		)
		publishYouTubeMetadata('late', createMetadata('Late', 'https://example.com/late.jpg'))
		publishYouTubeMetadata('current', createMetadata('Current'))
		finish()
		await new Promise((resolve) => setTimeout(resolve))

		expect(getYouTubeMetadata('current')).toEqual(createMetadata('Current'))
		expect(getYouTubeMetadata('late')).toBeUndefined()
	})

	it('copies covers the frame cannot read and drops broken ones', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(() => Promise.resolve(new Response(new Blob(['x'], { type: 'image/png' })))),
		)
		publishYouTubeMetadata('blob', createMetadata('Blob', 'blob:app/cover'))
		await vi.waitFor(() =>
			expect(getYouTubeMetadata('blob')?.artwork).toBe(`data:image/png;base64,${btoa('x')}`),
		)

		decode.mockImplementation(() => Promise.reject(new Error('broken')))
		publishYouTubeMetadata('broken', createMetadata('Broken', 'https://example.com/broken.jpg'))
		await new Promise((resolve) => setTimeout(resolve))
		expect(getYouTubeMetadata('broken')?.artwork).toBeUndefined()
	})
})
