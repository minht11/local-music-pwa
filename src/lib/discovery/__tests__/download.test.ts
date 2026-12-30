import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AudioDownload } from '../audio-download.ts'
import type { downloadSong as DownloadSong } from '../download.ts'
import { downloadInnerTubeTrack, downloadWithYtdlp, getYtdlpStatus } from '../innertube.ts'
import { getSavedDiscoveryTrack, saveDiscoverySong } from '../save-track.ts'
import type { DiscoverySong } from '../song.ts'

vi.mock('../innertube.ts', () => ({
	downloadInnerTubeTrack: vi.fn(),
	downloadWithYtdlp: vi.fn(),
	getYtdlpStatus: vi.fn(),
}))
vi.mock('../save-track.ts', () => ({
	getSavedDiscoveryTrack: vi.fn(),
	saveDiscoverySong: vi.fn(),
}))

const song: DiscoverySong = {
	trackId: 'video',
	videoId: 'video',
	title: "Sweet Child O' Mine",
	artist: "Guns N' Roses",
	album: 'Single',
	artwork: 'https://lh3.googleusercontent.com/cover=w544-h544-l90-rj',
	duration: 200_000,
	year: '1987',
	genre: 'Rock',
	isExplicit: false,
	metadataResolved: true,
}

const download: AudioDownload = {
	audio: new Blob(['audio']),
	extension: 'm4a',
	durationSeconds: 201,
	savedPath: undefined,
	saveError: undefined,
}

const mockYtdlp = (available: boolean) =>
	vi.mocked(getYtdlpStatus).mockResolvedValue({ available, ffmpegAvailable: available })

describe('downloadSong', () => {
	let downloadSong: typeof DownloadSong

	beforeEach(async () => {
		vi.resetModules()
		downloadSong = (await import('../download.ts')).downloadSong
		vi.mocked(getSavedDiscoveryTrack).mockResolvedValue(undefined)
		vi.mocked(saveDiscoverySong).mockResolvedValue(7)
		vi.mocked(downloadInnerTubeTrack).mockResolvedValue(download)
		vi.mocked(downloadWithYtdlp).mockResolvedValue(download)
	})

	afterEach(() => {
		vi.resetAllMocks()
	})

	it('uses yt-dlp as soon as it is installed', async () => {
		mockYtdlp(false)
		await downloadSong(song)
		expect(downloadWithYtdlp).not.toHaveBeenCalled()

		mockYtdlp(true)
		await downloadSong(song)
		expect(downloadWithYtdlp).toHaveBeenCalledOnce()
	})

	it('tags both kinds of downloads without placeholders', async () => {
		const tags = expect.objectContaining({ title: song.title, year: '1987', genre: 'Rock' })
		mockYtdlp(true)
		vi.mocked(downloadWithYtdlp).mockRejectedValue('outdated')
		await downloadSong(song)

		expect(downloadWithYtdlp).toHaveBeenCalledWith(tags)
		expect(downloadInnerTubeTrack).toHaveBeenCalledWith(tags)
		expect(vi.mocked(downloadWithYtdlp).mock.calls[0]?.[0].album).toBeUndefined()
		expect(vi.mocked(downloadInnerTubeTrack).mock.calls[0]?.[0].album).toBeUndefined()
	})

	it('saves the song although the copy in the Music folder failed', async () => {
		mockYtdlp(false)
		vi.mocked(downloadInnerTubeTrack).mockResolvedValue({ ...download, saveError: 'full' })

		await expect(downloadSong(song)).resolves.toEqual({
			trackId: 7,
			alreadyDownloaded: false,
			saveError: 'full',
		})
	})

	it('shares concurrent downloads and starts over after a failure', async () => {
		mockYtdlp(false)
		vi.mocked(downloadInnerTubeTrack).mockRejectedValue('HTTP 403')
		const results = await Promise.allSettled([downloadSong(song), downloadSong(song)])
		expect(results.map(({ status }) => status)).toEqual(['rejected', 'rejected'])
		expect(downloadInnerTubeTrack).toHaveBeenCalledOnce()
		expect(saveDiscoverySong).not.toHaveBeenCalled()

		vi.mocked(downloadInnerTubeTrack).mockResolvedValue(download)
		await expect(downloadSong(song)).resolves.toMatchObject({ trackId: 7 })
	})
})
