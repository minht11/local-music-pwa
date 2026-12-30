import { describe, expect, it } from 'vitest'
import {
	isRejectedYouTubeArtworkUrl,
	isVideoFrameUrl,
	isYouTubeAlbumArtworkUrl,
	isYouTubeAvatarUrl,
} from '../youtube-image.ts'

describe('YouTube artwork URLs', () => {
	it.each([
		'https://lh3.googleusercontent.com/album-cover=w544-h544-l90-rj',
		'https://yt3.ggpht.com/album-cover=w544-h544-l90-rj',
	])('allows album covers: %s', (url) => {
		expect(isYouTubeAlbumArtworkUrl(url)).toBe(true)
		expect(isRejectedYouTubeArtworkUrl(url)).toBe(false)
	})

	it.each([
		'https://lh3.googleusercontent.com/a-/avatar=w96-h96',
		'https://yt3.ggpht.com/ytc/avatar=s88-c-k-c0x00ffffff-no-rj',
	])('rejects avatars: %s', (url) => {
		expect(isYouTubeAvatarUrl(url)).toBe(true)
		expect(isRejectedYouTubeArtworkUrl(url)).toBe(true)
	})

	it('rejects video frames', () => {
		const url = 'https://i.ytimg.com/vi/example/hqdefault.jpg'

		expect(isVideoFrameUrl(url)).toBe(true)
		expect(isRejectedYouTubeArtworkUrl(url)).toBe(true)
	})
})
