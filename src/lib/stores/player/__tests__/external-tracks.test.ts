import { describe, expect, it } from 'vitest'
import type { DiscoverySong } from '#lib/discovery/song.ts'
import { ExternalTrackRegistry, isExternalTrackId } from '#lib/stores/player/external-tracks.ts'

const createSongs = (count: number): DiscoverySong[] =>
	Array.from({ length: count }, (_, index) => ({
		trackId: String(index),
		videoId: String(index),
		title: 'Title',
		artist: 'Artist',
		album: 'Album',
		artwork: '',
		duration: 90_000,
		isExplicit: false,
	}))

describe('ExternalTrackRegistry', () => {
	it('gives songs ids that cannot collide with the database', () => {
		const registry = new ExternalTrackRegistry(() => new Set())
		const ids = registry.register(createSongs(2))

		expect(new Set(ids).size).toBe(2)
		expect(ids.every(isExternalTrackId)).toBe(true)
		expect(registry.get(ids[1])?.duration).toBe(90)
	})

	it('forgets old songs, but never ones the queue can still reach', () => {
		const queued = new Set<number>()
		const registry = new ExternalTrackRegistry(() => queued)
		const [kept, dropped] = registry.register(createSongs(2))
		queued.add(kept ?? 0)

		registry.register(createSongs(1000))

		expect(registry.get(kept)).toBeDefined()
		expect(registry.get(dropped)).toBeUndefined()
	})
})
