import type { TracksScanMessage } from './types.ts'

declare const self: DedicatedWorkerGlobalScope

export class StatusTracker {
	newlyImported = 0

	current = 0

	total = 0

	#pendingTimeout: number | null = null
	#hasPendingMessage = false

	#timeId: string

	constructor(total: number, timeId: string) {
		this.total = total
		this.#timeId = timeId

		console.time(this.#timeId)
	}

	sendMsg = (finished: boolean) => {
		if (finished) {
			console.timeEnd(this.#timeId)
			if (this.#pendingTimeout) {
				self.clearTimeout(this.#pendingTimeout)
			}
		} else {
			if (this.#pendingTimeout) {
				this.#hasPendingMessage = true
				return
			}

			this.#pendingTimeout = self.setTimeout(() => {
				this.#pendingTimeout = null
				if (this.#hasPendingMessage) {
					this.#hasPendingMessage = false
					this.#postMessage(false)
				}
			}, 200)
		}

		this.#postMessage(finished)
	}

	#postMessage = (finished: boolean): void => {
		const message: TracksScanMessage = {
			finished,
			count: {
				newlyImported: this.newlyImported,
				current: this.current,
				total: this.total,
			},
		}

		self.postMessage(message)
	}
}
