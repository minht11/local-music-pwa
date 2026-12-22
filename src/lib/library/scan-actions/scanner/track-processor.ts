import { getDatabase } from '#lib/db/database.ts'
import type { FileEntity } from '#lib/helpers/file-system.ts'
import { SerialQueue } from '#lib/helpers/serial-queue.ts'
import type { ImageRecord } from '#lib/library/types.ts'
import type { StatusTracker } from './status-tracker.ts'
import { createImageRecord } from './steps/create-image-record.ts'
import { dbImportTrack } from './steps/import-track.ts'
import {
	type ParsedArtwork,
	type ParsedTrack,
	parseTrackMetadata,
} from './steps/parse-track-metadata.ts'

interface TrackEnqueueOptions {
	scannedAt: number
	unwrappedFile: File
	file: FileEntity
	directoryId: number
	/** In cases when track already was imported */
	trackId?: number
	uuid?: string
}

/**
 * Must be at least {@link MAX_PENDING_TRACKS}, so that artwork resolved but not yet saved is never
 * evicted. Saved artwork is found in the database instead.
 */
const MAX_CACHED_ARTWORKS = 16

/**
 * Tracks parsed but not yet imported. Each holds its embedded artwork in memory, and parsing
 * outpaces the artwork and import stages, so without a cap the backlog grows with library size.
 */
const MAX_PENDING_TRACKS = 8

/**
 * A three-stage pipeline for track ingestion:
 * 1. [PARSING]  - Blocks the caller; processes one file at a time.
 * 2. [ARTWORK]  - Background serial queue for I/O-heavy image processing.
 * 3. [IMPORT]   - Background serial queue for final database writes.
 * - This "conveyor belt" allows the caller to parse the next track while
 * previous tracks progress through artwork and import stages concurrently.
 * - At most {@link MAX_PENDING_TRACKS} tracks are in flight; parsing waits for one to finish.
 */
export class TrackProcessor {
	#artworkQueue = new SerialQueue()
	#importQueue = new SerialQueue()

	/** Holds full records, so imports can put-if-absent without re-decoding. */
	#imageCache = new Map<string, ImageRecord>()
	#pendingTracks = new Set<Promise<void>>()

	#tracker: StatusTracker
	#onImportSuccess?: (trackId: number) => void

	constructor(tracker: StatusTracker, onImportSuccess?: (trackId: number) => void) {
		this.#tracker = tracker
		this.#onImportSuccess = onImportSuccess
	}

	async #resolveArtwork({ blob, hash }: ParsedArtwork): Promise<ImageRecord> {
		const cached = this.#imageCache.get(hash)
		if (cached) {
			return cached
		}

		// Cross-scan hit: the record already exists from a previous scan, so we can
		// skip decode/resize/color-extraction entirely.
		const db = await getDatabase()
		const existing = await db.get('images', hash)
		const record = existing ?? (await createImageRecord(blob, hash))
		this.#imageCache.set(hash, record)

		if (this.#imageCache.size > MAX_CACHED_ARTWORKS) {
			const oldest = this.#imageCache.keys().next().value
			if (oldest !== undefined) {
				this.#imageCache.delete(oldest)
			}
		}

		return record
	}

	/** Calls must not overlap, otherwise the pending tracks limit can be exceeded. */
	async parseAndEnqueue(options: TrackEnqueueOptions): Promise<void> {
		if (this.#pendingTracks.size >= MAX_PENDING_TRACKS) {
			await Promise.race(this.#pendingTracks)
		}

		const parsed = await parseTrackMetadata(options.unwrappedFile)
		if (!parsed) {
			return
		}

		const task = this.#artworkAndImport(parsed, options)
			.then((trackId) => {
				this.#onImportSuccess?.(trackId)
				this.#tracker.newlyImported += 1
			})
			.catch((error: unknown) => console.error(error))
			.finally(() => {
				this.#pendingTracks.delete(task)
				this.#tracker.sendMsg(false)
			})
		this.#pendingTracks.add(task)
	}

	async #artworkAndImport(
		{ data, artwork }: ParsedTrack,
		options: TrackEnqueueOptions,
	): Promise<number> {
		const image = artwork
			? await this.#artworkQueue.enqueue(() => this.#resolveArtwork(artwork))
			: undefined

		return this.#importQueue.enqueue(() =>
			dbImportTrack(
				{
					...data,
					imageHash: image?.hash,
					primaryColor: image?.primaryColor,
					file: options.file,
					directory: options.directoryId,
					fileName: options.file.name,
					scannedAt: options.scannedAt,
					uuid: options.uuid ?? crypto.randomUUID(),
				},
				options.trackId,
				image,
			),
		)
	}

	async drain(): Promise<void> {
		await Promise.all(this.#pendingTracks)
	}
}
