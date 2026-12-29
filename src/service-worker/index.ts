import { PUBLIC_FALLBACK_PAGE } from '$app/env/public'
import { assets, immutable, prerendered } from '$app/manifest'
import { asset, resolve } from '$app/paths'
import { self } from '$app/service-worker'

// SvelteKit's own `version` is undefined inside service workers.
declare const __BUILD_VERSION__: string

const CACHE = `cache-${__BUILD_VERSION__}`
const FALLBACK_PAGE = asset(PUBLIC_FALLBACK_PAGE)
/**
 * Files meant for hosts and crawlers. Many hosts do not serve dotfiles, and a single
 * missing file would fail the installation and with it all offline support.
 */
const isServerFile = (path: string): boolean => path.startsWith('.') || path === 'robots.txt'

const ASSETS = [
	...immutable.map(({ path }) => new URL(path, self.location.href).pathname),
	...assets.filter(({ path }) => !isServerFile(path)).map(({ path }) => asset(path)),
	...prerendered.map(({ path }) => resolve(path)),
	FALLBACK_PAGE,
]

self.addEventListener('install', (event) => {
	// Create a new cache and add all files to it
	async function addFilesToCache() {
		const cache = await caches.open(CACHE)
		await cache.addAll(ASSETS)
	}

	event.waitUntil(addFilesToCache())
})

self.addEventListener('activate', (event) => {
	self.clients.claim()

	// Remove previous cached data from disk
	async function deleteOldCaches() {
		for (const key of await caches.keys()) {
			if (key !== CACHE) {
				await caches.delete(key)
			}
		}
	}

	event.waitUntil(deleteOldCaches())
})

self.addEventListener('fetch', (event) => {
	const { request } = event

	// ignore POST requests etc
	if (request.method !== 'GET') {
		return
	}

	const url = new URL(request.url)

	if (url.origin !== self.location.origin) {
		return
	}

	const isNavigationRequest = request.mode === 'navigate'

	if (!(ASSETS.includes(url.pathname) || isNavigationRequest)) {
		return
	}

	async function respond() {
		const cache = await caches.open(CACHE)

		let response = await cache.match(url.pathname)
		if (response) {
			return response
		}

		try {
			response = await fetch(request)

			// if we're offline, fetch can return a value that is not a Response
			// instead of throwing - and we can't pass this non-Response to respondWith
			if (!(response instanceof Response)) {
				throw new Error('invalid response from fetch')
			}

			return response
		} catch (error) {
			if (isNavigationRequest) {
				const fallbackResponse = await cache.match(FALLBACK_PAGE)

				if (fallbackResponse) {
					console.info('Serving fallback page')

					return fallbackResponse
				}
			}

			throw error
		}
	}

	event.respondWith(respond())
})

self.addEventListener('message', (event) => {
	if (event.data === 'skip-waiting') {
		self.skipWaiting()
	}
})
