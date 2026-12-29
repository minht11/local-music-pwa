import { searchInnerTube } from '#lib/discovery/innertube.ts'
import {
	getRecommendationQueries,
	pickNextSong,
	pickUpcomingSongs,
} from '#lib/discovery/recommendations.ts'
import { type DiscoverySong, songFromInnerTube } from '#lib/discovery/song.ts'
import type { QueueStore } from './queue.svelte.ts'

const MAX_SEEN_VIDEOS = 250
const PREFETCH_COUNT = 5
/** Upcoming rows left when more recommendations are requested. */
const REFILL_THRESHOLD = 2

interface RadioOptions {
	queue: QueueStore
	registerTracks: (songs: readonly DiscoverySong[]) => number[]
}

/** One failed query must not end the radio, so only the successful ones are returned. */
const searchRecommendations = async (seed: DiscoverySong): Promise<DiscoverySong[][]> => {
	const results = await Promise.allSettled(getRecommendationQueries(seed).map(searchInnerTube))

	return results.flatMap((result) =>
		result.status === 'fulfilled'
			? [
					result.value.map(songFromInnerTube).map((song) => ({
						...song,
						// Later recommendations rely on the genre, which results often lack.
						genre: song.genre ?? seed.genre,
					})),
				]
			: [],
	)
}

/** Keeps playback going with similar songs after a Discovery song was started. */
export class RadioController {
	readonly #options: RadioOptions
	readonly #seenVideoIds = new Set<string>()
	/** Upcoming rows added by the radio, as opposed to the user. */
	readonly #queuedIds = new Set<number>()
	/** Changes with every session, results of an older one are discarded. */
	#session = 0
	#prefetchingSession: number | null = null

	enabled = false

	constructor(options: RadioOptions) {
		this.#options = options
	}

	/** Starts a new session. Rows queued by the user are kept. */
	start(song: DiscoverySong): void {
		this.#session += 1
		this.enabled = true
		this.#seenVideoIds.clear()
		this.#removeQueuedRows()
		this.#markSeen(song.videoId)
	}

	/** Stops recommendation playback when the user chooses an explicit album or playlist. */
	stop(): void {
		this.#session += 1
		this.enabled = false
		this.#prefetchingSession = null
		this.#removeQueuedRows()
	}

	/** Shows recommendations as upcoming rows. They are streamed only once they play. */
	async prefetch(seed: DiscoverySong): Promise<void> {
		const session = this.#session
		if (!(this.enabled && this.#needsRefill()) || this.#prefetchingSession === session) {
			return
		}

		this.#prefetchingSession = session
		this.#markSeen(seed.videoId)
		try {
			const results = await searchRecommendations(seed)
			if (session !== this.#session || !this.#needsRefill()) {
				return
			}

			const songs = pickUpcomingSongs(results, this.#seenVideoIds, PREFETCH_COUNT)
			const ids = this.#options.registerTracks(songs)
			for (const song of songs) {
				this.#markSeen(song.videoId)
			}
			for (const id of ids) {
				this.#queuedIds.add(id)
			}
			this.#options.queue.enqueue(ids, 'last')
		} finally {
			if (this.#prefetchingSession === session) {
				this.#prefetchingSession = null
			}
		}
	}

	/**
	 * Finds the song to continue with once nothing is queued.
	 * Returns `'stale'` if another session started in the meantime.
	 */
	async findNext(seed: DiscoverySong): Promise<DiscoverySong | undefined | 'stale'> {
		const session = this.#session
		this.#markSeen(seed.videoId)
		const results = await searchRecommendations(seed)
		if (session !== this.#session) {
			return 'stale'
		}

		const next = pickNextSong(seed, results, this.#seenVideoIds)
		if (next) {
			this.#markSeen(next.videoId)
		}

		return next
	}

	#needsRefill(): boolean {
		const { queue } = this.#options

		return queue.count('manual') <= REFILL_THRESHOLD && queue.count('source') === 0
	}

	#markSeen(videoId: string): void {
		this.#seenVideoIds.add(videoId)
		if (this.#seenVideoIds.size > MAX_SEEN_VIDEOS) {
			const [oldest] = this.#seenVideoIds
			if (oldest !== undefined) {
				this.#seenVideoIds.delete(oldest)
			}
		}
	}

	#removeQueuedRows(): void {
		const { queue } = this.#options
		const entryIds: number[] = []
		for (let i = 0; i < queue.count('manual'); i += 1) {
			const item = queue.itemAt('manual', i)
			if (item && this.#queuedIds.has(item.trackId)) {
				entryIds.push(item.entryId)
			}
		}

		queue.removeEntries(entryIds)
		this.#queuedIds.clear()
	}
}
