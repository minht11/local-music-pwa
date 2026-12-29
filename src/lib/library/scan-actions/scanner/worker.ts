/// <reference lib='WebWorker' />

import { workerAction } from './actions.ts'
import type { TracksScanMessage, TracksScanOptions } from './types.ts'

declare const self: DedicatedWorkerGlobalScope

self.addEventListener('message', async (event: MessageEvent<TracksScanOptions>) => {
	const options = event.data

	try {
		await workerAction(options)
	} catch (err) {
		console.error('[scanner worker]', err)
		const message: TracksScanMessage = { status: 'failed', reason: String(err) }
		self.postMessage(message)
	}
})
