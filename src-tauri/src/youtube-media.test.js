import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const script = readFileSync(resolve(process.cwd(), 'src-tauri/src/youtube-media.js'), 'utf8')

describe('YouTube Now Playing bridge', () => {
	it('publishes metadata and artwork sent by the player frame', () => {
		const published = []
		const parent = { postMessage: vi.fn() }
		let messageListener

		class MediaSessionMock {
			set metadata(value) {
				published.push(value)
			}

			setActionHandler() {}
		}

		class MediaMetadataMock {
			constructor(value) {
				Object.assign(this, value)
			}
		}

		const frame = {
			parent,
			addEventListener: vi.fn((type, listener) => {
				if (type === 'message') {
					messageListener = listener
				}
			}),
		}

		runInNewContext(script, {
			window: frame,
			location: { hostname: 'www.youtube.com' },
			navigator: { mediaSession: new MediaSessionMock() },
			MediaMetadata: MediaMetadataMock,
		})

		messageListener({
			source: parent,
			origin: 'tauri://localhost',
			data: {
				type: 'metadata',
				metadata: {
					title: 'Track',
					artist: 'Artist',
					album: 'Album',
					artwork: 'https://example.com/cover.jpg',
				},
			},
		})

		expect(published).toHaveLength(1)
		expect(published[0].artwork).toContainEqual(
			expect.objectContaining({ src: 'https://example.com/cover.jpg' }),
		)

		messageListener({
			source: parent,
			origin: 'https://attacker.example',
			data: { type: 'metadata', metadata: { title: 'Untrusted' } },
		})
		expect(published).toHaveLength(1)
	})
})
