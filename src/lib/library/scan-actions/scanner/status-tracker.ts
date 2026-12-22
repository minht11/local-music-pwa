import type { TracksScanMessage, TracksScanResult } from './types.ts'

declare const self: DedicatedWorkerGlobalScope

const PROGRESS_INTERVAL_MS = 200

export class StatusTracker {
	#count: TracksScanResult
	#timeId: string
	#progressTimeout: number | undefined

	constructor(total: number, timeId: string) {
		this.#count = { newlyImported: 0, current: 0, total }
		this.#timeId = timeId

		console.time(this.#timeId)
	}

	/** Moves on to the next file. Progress is reported at most once per interval. */
	advance(): void {
		this.#count.current += 1
		this.#progressTimeout ??= self.setTimeout(() => {
			this.#progressTimeout = undefined
			this.#postMessage(false)
		}, PROGRESS_INTERVAL_MS)
	}

	countImported(): void {
		this.#count.newlyImported += 1
	}

	finish(): void {
		self.clearTimeout(this.#progressTimeout)
		console.timeEnd(this.#timeId)
		this.#postMessage(true)
	}

	#postMessage(finished: boolean): void {
		const message: Readonly<TracksScanMessage> = { finished, count: this.#count }

		self.postMessage(message)
	}
}
