/** @public */
export class SerialQueue {
	#chain: Promise<unknown> = Promise.resolve()

	enqueue<T>(promiseFn: () => Promise<T>): Promise<T> {
		const result = this.#chain.then(promiseFn)
		this.#chain = result.catch(() => {})

		return result
	}

	async drain(): Promise<void> {
		await this.#chain
	}
}
