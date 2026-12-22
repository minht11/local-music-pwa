import { getDatabase } from '#lib/db/database.ts'
import { type FileEntity, getFileHandlesRecursively } from '#lib/helpers/file-system.ts'
import { dbRemoveTracks } from '#lib/library/remove.ts'
import { CURRENT_METADATA_VERSION, LEGACY_NO_NATIVE_DIRECTORY } from '#lib/library/types.ts'
import { findTrackByFileHandle, findTrackByMixedFileEntity } from './find-track.ts'
import { StatusTracker } from './status-tracker.ts'
import { TrackProcessor } from './track-processor.ts'
import type { TracksScanOptions } from './types.ts'

const scanExistingDirectory = async (handles: FileEntity[], directoryId: number) => {
	const db = await getDatabase()

	const tracker = new StatusTracker(handles.length, 'SCAN_EXISTING_DIR')
	const scannedTracksIds = new Set<number>()
	const processor = new TrackProcessor(tracker, (trackId) => {
		scannedTracksIds.add(trackId)
	})

	const scannedAt = Date.now()

	const findTrackFn =
		directoryId === LEGACY_NO_NATIVE_DIRECTORY
			? findTrackByMixedFileEntity
			: findTrackByFileHandle

	for (const handle of handles) {
		tracker.current += 1

		try {
			// Real FS might have multiple files with the same name
			// but in the database we keep flat structure
			const possibleExistingTracks = await db.getAllFromIndex('tracks', 'path', [
				directoryId,
				handle.name,
			])
			const existingTrack = await findTrackFn(
				// If `LEGACY_NO_NATIVE_DIRECTORY` is used this will be a `File` or `FileSystemFileHandle`
				// in all other cases it will be a `FileSystemFileHandle`
				handle as FileSystemFileHandle,
				possibleExistingTracks,
			)

			const unwrappedFile = handle instanceof File ? handle : await handle.getFile()

			// File was not modified since last scan
			if (
				existingTrack &&
				unwrappedFile.lastModified <= existingTrack.scannedAt &&
				existingTrack.metadataVersion === CURRENT_METADATA_VERSION
			) {
				scannedTracksIds.add(existingTrack.id)
				tracker.sendMsg(false)

				continue
			}

			await processor.parseAndEnqueue({
				unwrappedFile,
				file: handle,
				directoryId,
				trackId: existingTrack?.id,
				uuid: existingTrack?.uuid,
				scannedAt,
			})
		} catch {
			// we ignore errors and just move on to the next track.
		}
	}

	await processor.drain()

	if (directoryId === LEGACY_NO_NATIVE_DIRECTORY) {
		tracker.sendMsg(true)

		return
	}

	// After importing is done, we remove tracks that were not scanned
	// meaning they do not exist in the actual FS anymore
	const tracksIdsInDirectory = await db.getAllKeysFromIndex('tracks', 'directory', directoryId)
	const tracksToRemove: number[] = []
	for (const trackId of tracksIdsInDirectory) {
		if (!scannedTracksIds.has(trackId)) {
			tracksToRemove.push(trackId)
		}
	}
	await dbRemoveTracks(tracksToRemove).catch(console.warn)

	tracker.sendMsg(true)
}

const scanNewDirectory = async (handles: FileEntity[], directoryId: number) => {
	const tracker = new StatusTracker(handles.length, 'SCAN_NEW_DIR')
	const processor = new TrackProcessor(tracker)
	const scannedAt = Date.now()

	for (const handle of handles) {
		tracker.current += 1

		try {
			const unwrappedFile = handle instanceof File ? handle : await handle.getFile()

			await processor.parseAndEnqueue({
				unwrappedFile,
				file: handle,
				directoryId,
				scannedAt,
			})
		} catch {
			// we ignore errors and just move on to the next track
		}
	}

	await processor.drain()

	tracker.sendMsg(true)
}

export const workerAction = async (options: TracksScanOptions) => {
	if (options.action === 'directory-add') {
		const handles = await getFileHandlesRecursively(options.dirHandle)
		await scanNewDirectory(handles, options.dirId)

		return
	}

	if (options.action === 'directory-rescan') {
		const handles = await getFileHandlesRecursively(options.dirHandle)
		await scanExistingDirectory(handles, options.dirId)

		return
	}

	if (options.action === 'legacy-files-add') {
		await scanExistingDirectory(options.files, LEGACY_NO_NATIVE_DIRECTORY)
	}
}
