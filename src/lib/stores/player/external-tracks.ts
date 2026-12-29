import { SvelteMap } from 'svelte/reactivity'
import {
	CURRENT_METADATA_VERSION,
	LEGACY_NO_NATIVE_DIRECTORY,
	UNKNOWN_ITEM,
} from '#lib/db/entities.ts'
import { type DiscoverySong, getSongArtists } from '#lib/discovery/song.ts'
import { getSavedYouTubeVideoId } from '#lib/library/discovery-tracks.ts'
import type { TrackData } from '#lib/library/get/value.ts'

/**
 * A song streamed from YouTube that is not part of the library. It has a negative id
 * valid for the current session only and is never written to the database.
 */
export interface ExternalTrack extends TrackData {
	youtubeVideoId: string
	artworkUrl: string
}

const MAX_EXTERNAL_TRACKS = 250

/** YouTube video behind a streamed track or one saved from Discovery. */
export const getYouTubeVideoId = (track: TrackData | ExternalTrack): string | undefined =>
	'youtubeVideoId' in track ? track.youtubeVideoId : getSavedYouTubeVideoId(track)

export const isExternalTrackId = (id: number): boolean => id < 0

const createExternalTrack = (id: number, song: DiscoverySong): ExternalTrack => {
	const fileName = `${song.title}.mp3`

	return {
		type: 'track',
		id,
		uuid: `youtube:${song.videoId}`,
		name: song.title,
		album: song.album || UNKNOWN_ITEM,
		artists: getSongArtists(song),
		year: song.year || UNKNOWN_ITEM,
		duration: Math.max(0, song.duration / 1000),
		genre: song.genre ? [song.genre] : [],
		trackNo: 0,
		trackOf: 0,
		discNo: 0,
		discOf: 0,
		file: new File([], fileName),
		fileName,
		scannedAt: Date.now(),
		directory: LEGACY_NO_NATIVE_DIRECTORY,
		metadataVersion: CURRENT_METADATA_VERSION,
		format: { codec: 'YouTube' },
		favorite: false,
		youtubeVideoId: song.videoId,
		artworkUrl: song.artwork,
	}
}

export class ExternalTrackRegistry {
	readonly #tracks = new SvelteMap<number, ExternalTrack>()
	readonly #getQueuedIds: () => ReadonlySet<number>
	#nextId = -1

	/** @param getQueuedIds Ids still reachable from the queue, whose tracks must stay loadable. */
	constructor(getQueuedIds: () => ReadonlySet<number>) {
		this.#getQueuedIds = getQueuedIds
	}

	get(id: number | undefined): ExternalTrack | undefined {
		return id === undefined || !isExternalTrackId(id) ? undefined : this.#tracks.get(id)
	}

	/** Returns the new ids, in order. They count as reachable until the next call. */
	register(songs: readonly DiscoverySong[]): number[] {
		if (this.#tracks.size + songs.length > MAX_EXTERNAL_TRACKS) {
			this.#removeUnreachable()
		}

		return songs.map((song) => {
			const id = this.#nextId
			this.#nextId -= 1
			this.#tracks.set(id, createExternalTrack(id, song))

			return id
		})
	}

	#removeUnreachable(): void {
		const queuedIds = this.#getQueuedIds()
		for (const id of [...this.#tracks.keys()]) {
			if (!queuedIds.has(id)) {
				this.#tracks.delete(id)
			}
		}
	}
}
