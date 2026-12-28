import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getInnerTubePlaylist } from '#lib/discovery/innertube.ts'
import { saveDiscoveryTrack } from '#lib/discovery/save-track.ts'
import { cacheSongMetadata, mapInnerTubeSong } from '#lib/discovery/metadata-cache.ts'
import {
	dbBatchModifyPlaylistsSelection,
	dbCreatePlaylist,
} from '#lib/library/playlists-actions.ts'
import {
	importYouTubeMusicPlaylist,
	parseYouTubeMusicPlaylistId,
} from '#lib/discovery/playlist-import.ts'

vi.mock('#lib/discovery/innertube.ts', () => ({
	getInnerTubePlaylist: vi.fn(),
}))

vi.mock('#lib/discovery/save-track.ts', () => ({
	saveDiscoveryTrack: vi.fn(),
}))

vi.mock('#lib/discovery/metadata-cache.ts', () => ({
	cacheSongMetadata: vi.fn(),
	mapInnerTubeSong: vi.fn((song: { videoId: string }) => ({ videoId: song.videoId })),
	getCachedSongMetadata: vi.fn(),
}))

vi.mock('#lib/library/playlists-actions.ts', () => ({
	dbBatchModifyPlaylistsSelection: vi.fn(),
	dbCreatePlaylist: vi.fn(),
	dbRemovePlaylist: vi.fn(),
}))

const sourcePlaylist = {
	playlistId: 'PL1234567890',
	title: 'Road Trip',
	description: 'Songs for the drive',
	thumbnail: 'https://example.com/playlist.jpg',
	tracks: [
		{
			videoId: 'video-1',
			title: 'Track One',
			artist: 'Artist One',
			album: 'Album One',
			duration: '3:25',
			thumbnail: 'https://example.com/track-1.jpg',
			isExplicit: false,
		},
		{
			videoId: 'video-2',
			title: 'Track Two',
			artist: 'Artist Two',
			album: 'Single',
			duration: '4:02',
			thumbnail: '',
			isExplicit: false,
		},
	],
}

describe('YouTube Music playlist import', () => {
	beforeEach(() => {
		vi.resetAllMocks()
		vi.mocked(getInnerTubePlaylist).mockResolvedValue(sourcePlaylist)
		vi.mocked(saveDiscoveryTrack)
			.mockResolvedValueOnce(101)
			.mockResolvedValueOnce(102)
		vi.mocked(dbCreatePlaylist).mockResolvedValue(23)
		vi.mocked(dbBatchModifyPlaylistsSelection).mockResolvedValue(true)
	})

	it('accepts a YouTube Music playlist URL and a copied playlist ID', () => {
		expect(
			parseYouTubeMusicPlaylistId(
				'https://music.youtube.com/playlist?list=PL1234567890&si=share',
			),
		).toBe('PL1234567890')
		expect(parseYouTubeMusicPlaylistId('PL1234567890')).toBe('PL1234567890')
	})

	it('rejects links from unrelated sites', () => {
		expect(() => parseYouTubeMusicPlaylistId('https://example.com/?list=PL1234567890')).toThrow(
			'Paste a YouTube Music playlist link.',
		)
	})

	it('saves metadata only and adds the tracks to a new local playlist', async () => {
		const result = await importYouTubeMusicPlaylist(
			'https://music.youtube.com/playlist?list=PL1234567890',
		)

		expect(getInnerTubePlaylist).toHaveBeenCalledWith('PL1234567890')
		expect(saveDiscoveryTrack).toHaveBeenCalledTimes(2)
		expect(saveDiscoveryTrack).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({
				id: 'video-1',
				source: 'youtube',
				audioData: '',
				duration: 205,
			}),
		)
		expect(saveDiscoveryTrack).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({
				id: 'video-2',
				source: 'youtube',
				audioData: '',
				duration: 242,
			}),
		)
		expect(cacheSongMetadata).toHaveBeenCalledTimes(1)
		expect(mapInnerTubeSong).toHaveBeenCalledTimes(2)
		expect(dbCreatePlaylist).toHaveBeenCalledWith(
			'Road Trip',
			'Imported from YouTube Music\n\nSongs for the drive',
		)
		expect(dbBatchModifyPlaylistsSelection).toHaveBeenCalledWith({
			trackIds: [101, 102],
			playlistsIdsAddTo: [23],
			playlistsIdsRemoveFrom: [],
		})
		expect(result).toEqual({
			playlistId: 23,
			name: 'Road Trip',
			importedCount: 2,
		})
	})
})
