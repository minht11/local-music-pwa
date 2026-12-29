import { resolve } from '$app/paths'

const UPDATE_CHECK_INTERVAL = 30 * 60 * 1000

const waitForPageToLoad = () => {
	const { promise, resolve } = Promise.withResolvers<void>()

	if (document.readyState === 'loading') {
		window.addEventListener('load', () => resolve(), { once: true })
	} else {
		resolve()
	}

	return promise
}

/** @public */
export interface RegisterSwOptions {
	onNeedRefresh?: (updateSw: () => void) => void
}

/** @public */
export const registerServiceWorker = async (options: RegisterSwOptions = {}) => {
	if (import.meta.env.DEV || !('serviceWorker' in navigator)) {
		return
	}

	await waitForPageToLoad()

	const { serviceWorker } = navigator
	const hadController = Boolean(serviceWorker.controller)
	const registration = await serviceWorker.register(
		`${resolve('/(marketing)')}service-worker.js`,
		{
			scope: resolve('/(marketing)'),
			type: 'module',
			updateViaCache: 'none',
		},
	)

	let refreshing = false
	let hasController = hadController

	const activateUpdate = (reg: ServiceWorkerRegistration) => {
		const updateSw = () => reg.waiting?.postMessage('skip-waiting')

		if (options.onNeedRefresh) {
			options.onNeedRefresh(updateSw)
		} else {
			updateSw()
		}
	}

	// Apply an update that was downloaded during a previous visit.
	if (registration.waiting) {
		activateUpdate(registration)
	}

	registration.addEventListener('updatefound', () => {
		const installing = registration.installing
		if (!installing) {
			return
		}

		installing.addEventListener('statechange', () => {
			if (
				installing.state === 'installed' &&
				registration.waiting &&
				serviceWorker.controller
			) {
				activateUpdate(registration)
			}
		})
	})

	serviceWorker.addEventListener('controllerchange', () => {
		if (!hasController) {
			// First install: take control without reloading the page.
			hasController = true
			return
		}

		if (!refreshing) {
			refreshing = true
			window.location.reload()
		}
	})

	const checkForUpdates = () => {
		void registration.update().catch((error: unknown) => {
			console.warn('[Adi Music] Could not check for web app updates:', error)
		})
	}

	// Check now, when the user returns to the app, and periodically while it is open.
	checkForUpdates()
	window.addEventListener('focus', checkForUpdates)
	document.addEventListener('visibilitychange', () => {
		if (document.visibilityState === 'visible') {
			checkForUpdates()
		}
	})
	window.setInterval(checkForUpdates, UPDATE_CHECK_INTERVAL)
}
