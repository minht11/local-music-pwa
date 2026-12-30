import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const APP_ORIGIN = 'tauri://localhost'
const PAGE_ORIGIN = 'http://localhost:4321'
const PAGE_SCRIPT = /<script>([\s\S]*)<\/script>/

const read = (path) => readFileSync(resolve(process.cwd(), path), 'utf8')
const frameScript = read('src-tauri/src/youtube-media.js')
const pageScript = PAGE_SCRIPT.exec(read('static/youtube-player.html'))[1]

const createTarget = () => {
	const listeners = []

	return {
		listeners,
		addEventListener: (type, listener) => type === 'message' && listeners.push(listener),
	}
}

/** Runs the real player page and the real frame script, connected like in the app. */
const connect = () => {
	const published = []
	const handlers = {}
	const app = { postMessage: vi.fn() }
	const page = createTarget()
	const frame = createTarget()

	const deliver = (target, data, source, origin) => {
		for (const listener of target.listeners) {
			listener({ data, source, origin })
		}
	}
	const pageProxy = {
		postMessage: (data) => deliver(page, data, frameProxy, 'https://www.youtube.com'),
	}
	const frameProxy = { postMessage: (data) => deliver(frame, data, pageProxy, PAGE_ORIGIN) }

	class MediaSessionMock {
		set metadata(value) {
			published.push(value)
		}

		setActionHandler(action, handler) {
			handlers[action] = handler
		}
	}
	const session = new MediaSessionMock()
	runInNewContext(frameScript, {
		window: { ...frame, parent: pageProxy },
		location: { hostname: 'www.youtube.com' },
		navigator: { mediaSession: session },
		MediaMetadata: class {
			constructor(value) {
				Object.assign(this, value)
			}
		},
	})

	let events
	const pageWindow = {
		...page,
		parent: app,
		YT: {
			Player: class {
				constructor(_id, options) {
					events = options.events
				}

				getIframe = () => ({ contentWindow: frameProxy })
				getDuration = () => 200
			},
		},
	}
	runInNewContext(pageScript, {
		window: pageWindow,
		location: { search: '?videoId=dQw4w9WgXcQ', origin: PAGE_ORIGIN },
		document: {
			createElement: () => ({}),
			head: { append: () => {} },
			querySelector: () => null,
		},
		URLSearchParams,
	})
	pageWindow.onYouTubeIframeAPIReady()
	events.onReady()

	return {
		app,
		handlers,
		published,
		session,
		sendFromApp: (data) => deliver(page, data, app, APP_ORIGIN),
		sendToFrame: (data, source, origin) => deliver(frame, data, source ?? pageProxy, origin),
	}
}

const metadata = {
	title: 'Track',
	artist: 'Artist',
	album: 'Album',
	artwork: 'https://example.com/cover.jpg',
}

describe('YouTube Now Playing bridge', () => {
	it('passes metadata from the app through the player page to the frame', () => {
		const { published, sendFromApp } = connect()
		sendFromApp({ type: 'metadata', metadata })

		expect(published.at(-1)).toMatchObject({
			title: 'Track',
			artist: 'Artist',
			album: 'Album',
		})
		expect(published.at(-1).artwork).toContainEqual(
			expect.objectContaining({ src: 'https://example.com/cover.jpg' }),
		)
	})

	it('hides the title of the page and what YouTube publishes', () => {
		const { published, session } = connect()
		expect(published).toEqual([expect.objectContaining({ title: 'Adi Music' })])

		session.metadata = { title: 'Track - YouTube' }
		expect(published).toHaveLength(1)
	})

	it('sends the system buttons to the app', () => {
		const { app, handlers, sendFromApp } = connect()
		sendFromApp({ type: 'metadata', metadata })
		app.postMessage.mockClear()

		handlers.play()
		handlers.pause()
		handlers.nexttrack()
		handlers.previoustrack()
		handlers.seekto({ seekTime: 42 })

		expect(app.postMessage.mock.calls.map(([message]) => message)).toEqual(
			[
				{ action: 'play' },
				{ action: 'pause' },
				{ action: 'next' },
				{ action: 'previous' },
				{ action: 'seekTo', seconds: 42 },
			].map((action) => ({ type: 'media-action', action })),
		)
		expect(handlers.seekforward).toBeNull()
	})

	it('ignores metadata from other origins and windows', () => {
		const { published, sendToFrame } = connect()
		const message = { adiMetadata: { title: 'Untrusted' } }
		sendToFrame(message, undefined, 'https://attacker.example')
		sendToFrame(message, {}, PAGE_ORIGIN)

		expect(published).toHaveLength(1)
	})
})
