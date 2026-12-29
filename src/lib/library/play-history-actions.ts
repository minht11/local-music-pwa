import { getDatabase } from '#lib/db/database.ts'
import type { PlayHistoryEntry } from '#lib/db/entities.ts'
import { dispatchDatabaseChangedEvent } from '#lib/db/events.ts'
import { createUIAction } from './ui-action.ts'

const PLAY_HISTORY_LIMIT = 100

const notifyPlayHistoryChange = () => {
	dispatchDatabaseChangedEvent({
		storeName: 'playHistory',
	})
}

export const dbAddToPlayHistory = async (
	trackId: number,
	snapshot?: PlayHistoryEntry['snapshot'],
): Promise<void> => {
	const db = await getDatabase()
	const tx = db.transaction(['tracks', 'playHistory'], 'readwrite')
	const tracksStore = tx.objectStore('tracks')
	const store = tx.objectStore('playHistory')

	// Local tracks must still exist. External tracks carry their own history snapshot
	// and deliberately do not become library entries just because they were played.
	const trackExists = trackId > 0 && (await tracksStore.count(trackId)) > 0
	if (!(trackExists || snapshot)) {
		await tx.done
		return
	}

	const newEntry: Omit<PlayHistoryEntry, 'id'> = {
		trackId,
		playedAt: Date.now(),
		...(snapshot ? { snapshot } : {}),
	}

	// External YouTube plays get a fresh runtime id each time. Reuse the
	// existing history row for the same video so repeat listens do not crowd out
	// other songs in the 100-entry history.
	const existingExternal = snapshot?.youtubeVideoId
		? (await store.getAll()).find(
				(entry) => entry.snapshot?.youtubeVideoId === snapshot.youtubeVideoId,
			)
		: undefined
	const existingKey = existingExternal?.id ?? (await store.index('trackId').getKey(trackId))
	if (existingKey === undefined) {
		await store.add(newEntry as PlayHistoryEntry)
	} else {
		await store.put({
			...newEntry,
			id: existingKey,
		})
	}

	// Keep only the most recent PLAY_HISTORY_LIMIT entries.
	// Start at newest and jump over the records we keep, then delete the tail.
	let cursor = await store.index('playedAt').openCursor(null, 'prev')
	if (cursor !== null) {
		cursor = await cursor.advance(PLAY_HISTORY_LIMIT)
	}

	while (cursor !== null) {
		await cursor.delete()
		cursor = await cursor.continue()
	}

	await tx.done

	notifyPlayHistoryChange()
}

export const dbRemoveFromPlayHistory = async (trackId: number): Promise<void> => {
	const db = await getDatabase()
	const tx = db.transaction('playHistory', 'readwrite')
	const store = tx.objectStore('playHistory')

	const historyIds = await store.index('trackId').getAllKeys(trackId)
	await Promise.all(historyIds.map((id) => store.delete(id)))
	await tx.done

	notifyPlayHistoryChange()
}

const dbClearPlayHistory = async (): Promise<void> => {
	const db = await getDatabase()
	await db.clear('playHistory')

	notifyPlayHistoryChange()
}

export const clearPlayHistory = createUIAction({
	action: dbClearPlayHistory,
	successMessage: false,
})
