import { describe, expect, it } from 'vitest'
import { getWebKitCoverUrl } from '../media-session.svelte.ts'

describe('WebKit Now Playing artwork', () => {
	it('uses the track URL if resolved artwork is a blob URL', () => {
		expect(
			getWebKitCoverUrl(
				'blob:https://app.example/cover',
				'https://lh3.googleusercontent.com/album-cover=w544-h544-l90-rj',
			),
		).toBe('https://lh3.googleusercontent.com/album-cover=w544-h544-l90-rj')
	})

	it('continues to reject video frames and avatars', () => {
		expect(
			getWebKitCoverUrl(
				'blob:https://app.example/cover',
				'https://i.ytimg.com/vi/example/hqdefault.jpg',
			),
		).toBeUndefined()
		expect(
			getWebKitCoverUrl(
				undefined,
				'https://yt3.ggpht.com/ytc/avatar=s88-c-k-c0x00ffffff-no-rj',
			),
		).toBeUndefined()
	})
})
