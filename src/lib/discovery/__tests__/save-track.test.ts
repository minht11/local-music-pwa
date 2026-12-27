import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { getDatabase } from '#lib/db/database.ts'
import {
	type DiscoveryDownload,
	getDiscoveryTrackStates,
	saveDiscoveryTrack,
} from '#lib/discovery/save-track.ts'
import { clearDatabaseStores } from '#lib/helpers/test-helpers.ts'
import { toggleFavoriteTrack } from '#lib/library/playlists-actions.ts'

const createDownload = (overrides: Partial<DiscoveryDownload> = {}): DiscoveryDownload => ({
	id: 'youtube-video-123',
	source: 'youtube',
	name: 'Original title',
	artist: 'Original artist',
	album: 'Original album',
	duration: 180,
	audioData: 'dGVzdA==',
	mimeType: 'audio/mp4',
	extension: 'm4a',
	...overrides,
})

describe('saveDiscoveryTrack', () => {
	beforeEach(async () => {
		await clearDatabaseStores()
	})

	it('refreshes metadata and album membership for an already-saved Discovery track', async () => {
		const trackId = await saveDiscoveryTrack(createDownload())
		const sameTrackId = await saveDiscoveryTrack(
			createDownload({
				name: 'Updated title',
				artist: 'Updated artist',
				album: 'Updated album',
				year: '2026',
				duration: 205,
				audioData: '',
			}),
		)

		expect(sameTrackId).toBe(trackId)

		const db = await getDatabase()
		const track = await db.get('tracks', trackId)
		const album = await db.getFromIndex('albums', 'name', 'Updated album')

		expect(track?.name).toBe('Updated title')
		expect(track?.album).toBe('Updated album')
		expect(track?.artists).toEqual(['Updated artist'])
		expect(track?.year).toBe('2026')
		expect(album).toBeDefined()
		expect(album?.name).toBe('Updated album')
	})

 	it('keeps queued metadata-only Discovery tracks undownloaded', async () => {
		const trackId = await saveDiscoveryTrack(createDownload({ audioData: '' }))
		const db = await getDatabase()
		const track = await db.get('tracks', trackId)
		const states = await getDiscoveryTrackStates(['youtube-video-123'])

		expect(track?.file).toBeInstanceOf(Blob)
		expect(track?.file.size).toBe(0)
		expect(states.get('youtube-video-123')?.isDownloaded).toBe(false)
	})

	it('reports downloaded and favorite state via getDiscoveryTrackStates', async () => {
		const trackId = await saveDiscoveryTrack(createDownload())
		await toggleFavoriteTrack(false, trackId)

		const states = await getDiscoveryTrackStates(['youtube-video-123', 'missing-id'])
		const state = states.get('youtube-video-123')
		expect(state).toBeDefined()
		expect(state?.trackId).toBe(trackId)
		expect(state?.isDownloaded).toBe(true)
		expect(state?.isFavorite).toBe(true)
		expect(states.has('missing-id')).toBe(false)
	})
})
