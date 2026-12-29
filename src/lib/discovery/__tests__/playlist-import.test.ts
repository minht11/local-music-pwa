import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDatabase } from '#lib/db/database.ts'
import type { Playlist } from '#lib/db/entities.ts'
import { clearDatabaseStores } from '#lib/db/test-helpers.ts'
import { downloadSong } from '#lib/discovery/download.ts'
import { getInnerTubePlaylist, type InnerTubeSong } from '#lib/discovery/innertube.ts'
import {
	downloadYouTubeMusicPlaylistOffline,
	importYouTubeMusicPlaylist,
	isYouTubeMusicPlaylist,
	parseYouTubeMusicPlaylistId,
} from '#lib/discovery/playlist-import.ts'
import * as playlistActions from '#lib/library/playlists-actions.ts'

vi.mock('#lib/discovery/innertube.ts', () => ({ getInnerTubePlaylist: vi.fn() }))
vi.mock('#lib/discovery/download.ts', () => ({
	downloadSong: vi.fn(),
	getErrorReason: (error: Error) => error.message,
}))

const PLAYLIST_ID = 'PL1234567890'

const createSong = (videoId: string): InnerTubeSong => ({
	videoId,
	title: `Title ${videoId}`,
	artist: 'Artist',
	album: 'Album',
	duration: '3:25',
	thumbnail: '',
	isExplicit: false,
})

const mockSource = (...videoIds: string[]) => {
	vi.mocked(getInnerTubePlaylist).mockResolvedValue({
		playlistId: PLAYLIST_ID,
		title: 'Road Trip',
		description: 'Songs for the drive',
		thumbnail: '',
		tracks: videoIds.map(createSong),
	})
}

const readStores = async () => {
	const db = await getDatabase()

	return {
		tracks: await db.getAll('tracks'),
		playlists: await db.getAll('playlists'),
		entries: await db.getAll('playlistEntries'),
	}
}

describe('playlist links', () => {
	it('accepts a URL and a copied playlist id', () => {
		const url = `https://music.youtube.com/playlist?list=${PLAYLIST_ID}&si=share`

		expect(parseYouTubeMusicPlaylistId(url)).toBe(PLAYLIST_ID)
		expect(parseYouTubeMusicPlaylistId(PLAYLIST_ID)).toBe(PLAYLIST_ID)
	})

	it('rejects links of other sites', () => {
		expect(() =>
			parseYouTubeMusicPlaylistId(`https://example.com/?list=${PLAYLIST_ID}`),
		).toThrow('Paste a YouTube Music playlist link.')
	})
})

describe('playlist import', () => {
	beforeEach(async () => {
		await clearDatabaseStores()
	})

	afterEach(() => {
		vi.restoreAllMocks()
		vi.resetAllMocks()
		localStorage.clear()
	})

	it('saves metadata and adds the tracks to a new playlist', async () => {
		mockSource('video-1', 'video-2')

		const result = await importYouTubeMusicPlaylist(PLAYLIST_ID)
		const { tracks, playlists, entries } = await readStores()

		expect(result).toEqual(expect.objectContaining({ name: 'Road Trip', importedCount: 2 }))
		expect(tracks.map((track) => track.duration)).toEqual([205, 205])
		expect(playlists[0]?.description).toBe('Imported from YouTube Music\n\nSongs for the drive')
		expect(playlists.map(isYouTubeMusicPlaylist)).toEqual([true])
		expect(entries).toHaveLength(2)
		expect(downloadSong).not.toHaveBeenCalled()
	})

	it('extends the existing playlist when it is imported again', async () => {
		mockSource('video-1')
		const first = await importYouTubeMusicPlaylist(PLAYLIST_ID)
		mockSource('video-1', 'video-2')
		const second = await importYouTubeMusicPlaylist(PLAYLIST_ID)
		const { tracks, playlists, entries } = await readStores()

		expect(second.playlistId).toBe(first.playlistId)
		expect(playlists).toHaveLength(1)
		expect(tracks).toHaveLength(2)
		expect(entries).toHaveLength(2)
	})

	it('removes everything it created when it fails', async () => {
		mockSource('video-1', 'video-2')
		vi.spyOn(playlistActions, 'dbBatchModifyPlaylistsSelection').mockRejectedValue(
			new Error('failed'),
		)

		await expect(importYouTubeMusicPlaylist(PLAYLIST_ID)).rejects.toThrow('failed')

		expect(await readStores()).toEqual({ tracks: [], playlists: [], entries: [] })
	})

	it('recognises playlists imported by earlier versions', () => {
		const playlist = { description: 'Imported from YouTube Music' } as Playlist

		expect(isYouTubeMusicPlaylist(playlist)).toBe(true)
		expect(isYouTubeMusicPlaylist({ ...playlist, description: 'Mine' })).toBe(false)
	})

	it('downloads every track and counts failures', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {})
		mockSource('video-1', 'video-2', 'video-3')
		const { playlistId } = await importYouTubeMusicPlaylist(PLAYLIST_ID)
		vi.mocked(downloadSong).mockImplementation(({ videoId }) => {
			if (videoId === 'video-2') {
				return Promise.reject(new Error('blocked'))
			}

			return Promise.resolve({ trackId: 1, alreadyDownloaded: videoId === 'video-3' })
		})
		const onProgress = vi.fn()

		expect(await downloadYouTubeMusicPlaylistOffline(playlistId, onProgress)).toEqual({
			total: 3,
			downloaded: 1,
			alreadyDownloaded: 1,
			failed: 1,
			failureReason: 'blocked',
		})
		expect(onProgress).toHaveBeenLastCalledWith(3, 3)
	})

	it('stops asking YouTube once every download fails', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {})
		const videoIds = Array.from({ length: 10 }, (_, index) => `video-${index}`)
		mockSource(...videoIds)
		const { playlistId } = await importYouTubeMusicPlaylist(PLAYLIST_ID)
		vi.mocked(downloadSong).mockRejectedValue(new Error('blocked'))

		const result = await downloadYouTubeMusicPlaylistOffline(playlistId)

		expect(result).toEqual(expect.objectContaining({ downloaded: 0, failed: 10 }))
		// Two workers run at once, so one more can be under way when the limit is reached.
		expect(vi.mocked(downloadSong).mock.calls.length).toBeLessThanOrEqual(4)
	})
})
