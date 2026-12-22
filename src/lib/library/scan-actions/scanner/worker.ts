/// <reference lib='WebWorker' />

import { workerAction } from './actions.ts'
import type { TracksScanOptions } from './types.ts'

declare const self: DedicatedWorkerGlobalScope

self.addEventListener('message', async (event: MessageEvent<TracksScanOptions>) => {
	const options = event.data

	try {
		await workerAction(options)
	} catch (err) {
		console.error('[scanner worker]', err)
		// A rejected promise doesn't reach the `error` listener of the page on its own.
		self.reportError(err)
	}
})
