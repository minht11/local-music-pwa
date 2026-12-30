import { invokeDesktop, isDesktopApp, listenDesktop } from './desktop.ts'
import { blobToBase64, canDecodeImage } from './image.ts'

interface NativeMediaPayload {
	title: string
	artist: string
	album?: string
	durationSeconds: number
	positionSeconds: number
	playing: boolean
}

export interface NativeMediaAction {
	action: 'play' | 'pause' | 'toggle' | 'next' | 'previous' | 'stop' | 'seekBy' | 'seekTo'
	seconds?: number
}

/** The bytes of a decoded cover, or a url only the desktop side is able to load. */
type Artwork = { data: string } | { url: string }

type NativeOperation =
	| { command: 'native_media_clear'; args: { generation: number } }
	| {
			command: 'native_media_update'
			payload: Record<string, unknown>
			artwork: Artwork | undefined
	  }

const MAX_ARTWORK_BYTES = 12 * 1024 * 1024
const MAX_CACHED_ARTWORKS = 100

// Position updates can temporarily arrive without an artwork source,
// they must not erase the cover already resolved for the same track.
const artworkByTrack = new Map<string, Artwork>()
const loadedArtwork = new Map<string, Artwork | undefined>()
const pendingArtwork = new Set<string>()

interface NativeMediaUpdate {
	payload: NativeMediaPayload
	artworkSource: string | undefined
	trackKey: string
}

/** What is playing now, published again once its cover has loaded. */
let latestUpdate: NativeMediaUpdate | undefined
let isCleared = false
/** The desktop side ignores older generations and outlives a page reload. */
let updateGeneration = Date.now()

let pendingOperation: NativeOperation | null = null
let flushPromise: Promise<void> | null = null

/** The cover the desktop side already has, updates every second must not send it again. */
let deliveredArtwork: Artwork | undefined

const sendOperation = async (operation: NativeOperation): Promise<void> => {
	if (operation.command === 'native_media_clear') {
		await invokeDesktop(operation.command, operation.args)
		return
	}

	const { artwork } = operation
	const isDelivered = artwork !== undefined && artwork === deliveredArtwork
	const undelivered = isDelivered ? undefined : artwork
	deliveredArtwork = undefined
	await invokeDesktop(operation.command, {
		payload: {
			...operation.payload,
			keepArtwork: isDelivered,
			artworkData: undelivered && 'data' in undelivered ? undelivered.data : undefined,
			artworkUrl: undelivered && 'url' in undelivered ? undelivered.url : undefined,
		},
	})
	deliveredArtwork = artwork
}

const drainOperations = async (): Promise<void> => {
	let lastError: unknown
	while (pendingOperation) {
		const next = pendingOperation
		pendingOperation = null
		try {
			await sendOperation(next)
		} catch (error) {
			lastError = error
		}
	}

	if (lastError) {
		throw lastError
	}
}

/** Only the newest operation matters, so anything still waiting is replaced. */
const enqueueOperation = (operation: NativeOperation): Promise<void> => {
	pendingOperation = operation
	flushPromise ??= drainOperations().finally(() => {
		flushPromise = null
	})

	return flushPromise
}

const loadArtwork = async (source: string): Promise<Artwork | undefined> => {
	try {
		const response = await fetch(source)
		if (response.ok) {
			const blob = await response.blob()
			const isUsable = blob.size > 0 && blob.size <= MAX_ARTWORK_BYTES

			return isUsable && (await canDecodeImage(source))
				? { data: await blobToBase64(blob) }
				: undefined
		}
	} catch {
		// Hosts that do not allow cross-origin requests can still be read natively.
		if (source.startsWith('https://') && (await canDecodeImage(source))) {
			return { url: source }
		}
	}

	return undefined
}

const remember = <T>(cache: Map<string, T>, key: string, value: T): void => {
	cache.delete(key)
	cache.set(key, value)
	if (cache.size > MAX_CACHED_ARTWORKS) {
		const [oldestKey] = cache.keys()
		if (oldestKey !== undefined) {
			cache.delete(oldestKey)
		}
	}
}

const publishLatest = async (): Promise<void> => {
	if (!latestUpdate) {
		return
	}

	const { payload, artworkSource, trackKey } = latestUpdate
	const loaded = artworkSource ? loadedArtwork.get(artworkSource) : undefined
	if (loaded) {
		remember(artworkByTrack, trackKey, loaded)
	}

	isCleared = false
	updateGeneration += 1
	await enqueueOperation({
		command: 'native_media_update',
		payload: { ...payload, generation: updateGeneration },
		artwork: artworkByTrack.get(trackKey),
	})
}

const ensureArtwork = async (source: string): Promise<void> => {
	if (loadedArtwork.has(source) || pendingArtwork.has(source)) {
		return
	}

	pendingArtwork.add(source)
	const artwork = await loadArtwork(source)
	pendingArtwork.delete(source)
	remember(loadedArtwork, source, artwork)
	if (artwork && latestUpdate?.artworkSource === source) {
		await publishLatest()
	}
}

/** Publishes the track right away and its cover as soon as that has loaded. */
export const updateNativeMediaSession = async (
	payload: NativeMediaPayload,
	artworkSource: string | undefined,
	trackKey: string,
): Promise<void> => {
	if (!isDesktopApp()) {
		return
	}

	const isNewTrack = latestUpdate?.trackKey !== trackKey
	if (isNewTrack && artworkSource && !loadedArtwork.get(artworkSource)) {
		// A cover that failed before gets another chance.
		loadedArtwork.delete(artworkSource)
	}
	latestUpdate = { payload, artworkSource, trackKey }
	await Promise.all([publishLatest(), artworkSource ? ensureArtwork(artworkSource) : undefined])
}

export const clearNativeMediaSession = async (): Promise<void> => {
	latestUpdate = undefined
	if (isCleared || !isDesktopApp()) {
		return
	}

	isCleared = true
	updateGeneration += 1
	try {
		await enqueueOperation({
			command: 'native_media_clear',
			args: { generation: updateGeneration },
		})
	} catch (error) {
		isCleared = false
		throw error
	}
}

export const listenNativeMediaControls = (
	handler: (action: NativeMediaAction) => void,
): Promise<() => void> => listenDesktop('native-media-control', handler)
