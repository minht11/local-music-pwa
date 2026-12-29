import { browser } from '$app/env'
import type { TracksScanMessage, TracksScanOptions, TracksScanResult } from './types.ts'

export type {
	/** @public */
	TracksScanOptions,
	/** @public */
	TracksScanResult,
} from './types.ts'

/** @public */
export type TrackParsedFn = (totalParsedCount: number) => void

/** @public */
export const startTrackScannerWorker = (
	options: TracksScanOptions,
	progress: (data: TracksScanResult) => void,
): Promise<TracksScanResult> => {
	if (!browser) {
		// Prevent SSR build processing worker code
		throw new Error('startTrackScannerWorker is only available in the browser')
	}

	const { promise, reject, resolve } = Promise.withResolvers<TracksScanResult>()

	const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })

	worker.addEventListener('error', (event) => {
		worker.terminate()
		reject(new Error(event.message || 'The scanner could not be started.'))
	})
	worker.addEventListener('message', ({ data }: MessageEvent<TracksScanMessage>) => {
		if (data.status === 'progress') {
			progress(data.count)
			return
		}

		worker.terminate()
		if (data.status === 'finished') {
			resolve(data.count)
		} else {
			reject(new Error(data.reason))
		}
	})

	worker.postMessage(options)

	return promise
}
