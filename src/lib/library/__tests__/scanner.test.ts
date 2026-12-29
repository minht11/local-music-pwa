import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LEGACY_NO_NATIVE_DIRECTORY } from '#lib/db/entities.ts'
import { clearDatabaseStores, dbGetAllAndExpectLength } from '#lib/db/test-helpers.ts'
import { workerAction } from '#lib/library/scan-actions/scanner/actions.ts'
import { createImageRecord } from '#lib/library/scan-actions/scanner/steps/create-image-record.ts'
import { dbImportTrack } from '#lib/library/scan-actions/scanner/steps/import-track.ts'
import { parseTrackMetadata } from '#lib/library/scan-actions/scanner/steps/parse-track-metadata.ts'

vi.mock('#lib/library/scan-actions/scanner/steps/parse-track-metadata.ts', () => ({
	parseTrackMetadata: vi.fn(),
}))
vi.mock('#lib/library/scan-actions/scanner/steps/create-image-record.ts', () => ({
	createImageRecord: vi.fn(),
}))

class FakeHandle {
	readonly kind = 'file'
	readonly name: string

	constructor(name: string) {
		this.name = name
	}

	isSameEntry = (other: FakeHandle) => Promise.resolve(other.name === this.name)
	getFile = () => Promise.reject(new Error('Temporarily unavailable'))
}

const parsedData = {
	name: 'Song',
	album: 'Album',
	artists: ['Artist'],
	year: '2023',
	duration: 180,
	trackNo: 1,
	trackOf: 1,
	discNo: 1,
	discOf: 1,
	genre: [],
}

const DIRECTORY_ID = 1

const addTrack = (fileName: string) =>
	dbImportTrack(
		{
			...parsedData,
			uuid: crypto.randomUUID(),
			name: fileName,
			file: { kind: 'file', name: fileName } as FileSystemFileHandle,
			fileName,
			directory: DIRECTORY_ID,
			scannedAt: 0,
		},
		undefined,
	)

const rescan = (...fileNames: string[]) =>
	workerAction({
		action: 'directory-rescan',
		dirId: DIRECTORY_ID,
		dirHandle: {
			values: () => fileNames.map((name) => new FakeHandle(name)).values(),
		} as unknown as FileSystemDirectoryHandle,
	})

describe('scanner', () => {
	beforeEach(async () => {
		vi.spyOn(self, 'postMessage').mockImplementation(() => {})
		vi.spyOn(console, 'warn').mockImplementation(() => {})
		await clearDatabaseStores()
	})

	afterEach(() => {
		vi.restoreAllMocks()
	})

	it('keeps tracks whose file cannot be read and removes those without a file', async () => {
		await addTrack('unreadable.mp3')
		await addTrack('deleted.mp3')

		await rescan('unreadable.mp3')

		const tracks = await dbGetAllAndExpectLength('tracks', 1)
		expect(tracks[0]?.fileName).toBe('unreadable.mp3')
	})

	it('imports a song whose cover is broken', async () => {
		vi.mocked(parseTrackMetadata).mockResolvedValue({
			data: parsedData,
			imageBlob: new Blob(['broken']),
		} as unknown as Awaited<ReturnType<typeof parseTrackMetadata>>)
		vi.mocked(createImageRecord).mockRejectedValue(new Error('Cannot decode'))

		await workerAction({ action: 'legacy-files-add', files: [new File(['a'], 'a.mp3')] })

		const tracks = await dbGetAllAndExpectLength('tracks', 1)
		expect(tracks[0]?.directory).toBe(LEGACY_NO_NATIVE_DIRECTORY)
		expect(tracks[0]?.imageHash).toBeUndefined()
	})
})
