import { getDatabase } from '#lib/db/database.ts'
import { type FileEntity, getFileHandlesRecursively } from '#lib/helpers/file-system.ts'
import { dbRemoveTracks } from '#lib/library/remove.ts'
import {
	CURRENT_METADATA_VERSION,
	LEGACY_NO_NATIVE_DIRECTORY,
	type Track,
} from '#lib/library/types.ts'
import { findTrackByFileHandle, findTrackByMixedFileEntity } from './find-track.ts'
import { StatusTracker } from './status-tracker.ts'
import { TrackProcessor } from './track-processor.ts'
import type { TracksScanOptions } from './types.ts'

const scanFiles = async (handles: FileEntity[], directoryId: number, isNewDirectory: boolean) => {
	const db = await getDatabase()

	const tracker = new StatusTracker(handles.length, 'SCAN_FILES')
	const scannedTracksIds = new Set<number>()
	const processor = new TrackProcessor((trackId) => {
		tracker.countImported()
		scannedTracksIds.add(trackId)
	})

	const scannedAt = Date.now()

	const findTrackFn =
		directoryId === LEGACY_NO_NATIVE_DIRECTORY
			? findTrackByMixedFileEntity
			: findTrackByFileHandle

	for (const handle of handles) {
		tracker.advance()

		try {
			let existingTrack: Track | null = null
			if (!isNewDirectory) {
				// Real FS might have multiple files with the same name
				// but in the database we keep flat structure
				const possibleExistingTracks = await db.getAllFromIndex('tracks', 'path', [
					directoryId,
					handle.name,
				])
				existingTrack = await findTrackFn(
					// If `LEGACY_NO_NATIVE_DIRECTORY` is used this will be a `File` or `FileSystemFileHandle`
					// in all other cases it will be a `FileSystemFileHandle`
					handle as FileSystemFileHandle,
					possibleExistingTracks,
				)
			}

			const unwrappedFile = handle instanceof File ? handle : await handle.getFile()

			// File was not modified since last scan
			if (
				existingTrack &&
				unwrappedFile.lastModified <= existingTrack.scannedAt &&
				existingTrack.metadataVersion === CURRENT_METADATA_VERSION
			) {
				scannedTracksIds.add(existingTrack.id)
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
		tracker.finish()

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

	tracker.finish()
}

export const workerAction = async (options: TracksScanOptions) => {
	if (options.action === 'legacy-files-add') {
		await scanFiles(options.files, LEGACY_NO_NATIVE_DIRECTORY, false)

		return
	}

	const handles = await getFileHandlesRecursively(options.dirHandle)
	await scanFiles(handles, options.dirId, options.action === 'directory-add')
}
