import { assign } from '#lib/helpers/utils/assign.ts'
import { wait } from '#lib/helpers/utils/wait.ts'
import { type DatabaseChangeDetailsList, onDatabaseChange } from '../events.ts'

export type QueryStatus = 'loading' | 'loaded' | 'error'

interface QueryBaseResult {
	status: QueryStatus
}

interface QueryLoadedResult<Result> {
	status: 'loaded'
	loading: false
	value: Result
	error: undefined
}

interface QueryLoadingResult<Result> {
	status: 'loading'
	loading: true
	value: Result | undefined
	error: undefined
}

interface QueryErrorResult<Result> {
	status: 'error'
	loading: false
	value: Result | undefined
	error: unknown
}

export type QueryResult<Result> = QueryBaseResult &
	(QueryLoadedResult<Result> | QueryLoadingResult<Result> | QueryErrorResult<Result>)

export type QueryMutate<Result> = (value: Result | ((prev: Result | undefined) => Result)) => void

export interface DbChangeActions<Result> {
	mutate: QueryMutate<Result>
	refetch: () => void
}

export type DatabaseChangeHandler<Result> = (
	changes: DatabaseChangeDetailsList,
	actions: DbChangeActions<Result>,
) => void

export type QueryKeyPrimitiveValue = number | string | boolean
export type QueryKey = QueryKeyPrimitiveValue | QueryKeyPrimitiveValue[]

const normalizeKey = <const K extends QueryKey>(key: K): QueryKeyPrimitiveValue =>
	Array.isArray(key) ? key.join(',') : key

export interface QueryBaseOptions<K extends QueryKey, Result> {
	key: K | (() => K)
	fetcher: (key: K, signal: AbortSignal) => Promise<Result> | Result
	onDatabaseChange?: DatabaseChangeHandler<Result>
}

/** `value` is not deeply reactive, so it must be replaced instead of changed in place. */
export class QueryState<Result> {
	status: QueryStatus = $state('loading')
	value: Result | undefined = $state.raw()
	error: unknown = $state.raw()
}

/** Minimum time between refetches caused by database changes. */
const REFETCH_INTERVAL_MS = 100

export class QueryImpl<K extends QueryKey, Result> {
	readonly state = new QueryState<Result>()

	resolvedKey: QueryKeyPrimitiveValue | undefined = undefined

	#abortController: AbortController | undefined = undefined

	#isRefetching = false
	#needsRefetch = false

	options: QueryBaseOptions<K, Result>

	constructor(options: QueryBaseOptions<K, Result>) {
		this.options = options
	}

	#getKey() {
		const key = this.options.key

		return typeof key === 'function' ? key() : key
	}

	#setErrorState = (e: unknown, normalizedKey: QueryKeyPrimitiveValue) => {
		this.resolvedKey = normalizedKey
		assign(this.state, {
			status: 'error',
			value: undefined,
			error: e,
		})
	}

	#setLoadedState = (value: Result, normalizedKey: QueryKeyPrimitiveValue) => {
		this.resolvedKey = normalizedKey
		assign(this.state, {
			status: 'loaded',
			value,
			error: undefined,
		})
	}

	#loadWithKey = async (key: K, normalizedKey: QueryKeyPrimitiveValue) => {
		this.#abortController?.abort()
		const controller = new AbortController()
		this.#abortController = controller

		try {
			const result = this.options.fetcher(key, controller.signal)

			if (result instanceof Promise) {
				// We only need to set loading state if it is async
				assign(this.state, {
					status: 'loading',
					error: undefined,
				})

				const resultValue = await result
				if (controller.signal.aborted) {
					return
				}

				this.#setLoadedState(resultValue, normalizedKey)
			} else {
				this.#setLoadedState(result, normalizedKey)
			}
		} catch (e) {
			this.#setErrorState(e, normalizedKey)
		}
	}

	load = (): Promise<void> => {
		const key = this.#getKey()
		const normalizedKey = normalizeKey(key)

		return this.#loadWithKey(key, normalizedKey)
	}

	/**
	 * Bulk writes, such as a library scan, can request a refetch for every changed item. The first
	 * request runs immediately, those made while it is running are merged into a single refetch.
	 */
	#refetch = async (): Promise<void> => {
		this.#needsRefetch = true
		if (this.#isRefetching) {
			return
		}

		this.#isRefetching = true
		try {
			while (this.#needsRefetch) {
				this.#needsRefetch = false
				await Promise.all([this.load(), wait(REFETCH_INTERVAL_MS)])
			}
		} finally {
			this.#isRefetching = false
		}
	}

	setupListeners = (): void => {
		$effect(() => {
			const key = this.#getKey()
			const normalizedKey = normalizeKey(key)

			untrack(() => {
				if (this.resolvedKey === normalizedKey) {
					return
				}

				void this.#loadWithKey(key, normalizedKey)
			})
		})

		$effect(() => {
			const stopListening = untrack(() =>
				onDatabaseChange((changes) => {
					this.options.onDatabaseChange?.(changes, {
						mutate: (v) => {
							let value: Result | undefined
							if (typeof v === 'function') {
								const accessor = v as (prev: Result | undefined) => Result
								value = accessor(this.state.value)
							}

							this.#setLoadedState(value as Result, normalizeKey(this.#getKey()))
						},
						refetch: () => {
							void this.#refetch()
						},
					})
				}),
			)
			return () => {
				stopListening()
				this.#needsRefetch = false
			}
		})
	}
}

export class QueryResultBox<Result> {
	#state: QueryState<Result>

	constructor(state: QueryState<Result>) {
		this.#state = state
	}

	get value() {
		return this.#state.value
	}

	get error() {
		return this.#state.error
	}

	get status() {
		return this.#state.status
	}

	get loading() {
		return this.#state.status === 'loading'
	}
}
