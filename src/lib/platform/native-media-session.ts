import { invokeDesktop, isDesktopApp, listenDesktop } from './desktop.ts'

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

interface ArtworkData {
	data: string
	mimeType: string
}

type NativeOperation =
	| { command: 'native_media_clear'; args: { generation: number } }
	| {
			command: 'native_media_update'
			payload: Record<string, unknown>
			artwork: ArtworkData | undefined
	  }

const MAX_ARTWORK_BYTES = 12 * 1024 * 1024
const MAX_CACHED_ARTWORKS = 100
const BASE64_CHUNK_SIZE = 32_768

let lastArtwork: { source: string; artwork: ArtworkData } | undefined
// Position updates can temporarily arrive without an artwork source,
// they must not erase the cover already resolved for the same track.
const artworkByTrack = new Map<string, ArtworkData>()
/** The desktop side ignores older generations and outlives a page reload. */
let updateGeneration = Date.now()

let pendingOperation: NativeOperation | null = null
let flushPromise: Promise<void> | null = null

/** The cover the desktop side already has, updates every second must not send it again. */
let deliveredArtwork: ArtworkData | undefined

const sendOperation = async (operation: NativeOperation): Promise<void> => {
	if (operation.command === 'native_media_clear') {
		await invokeDesktop(operation.command, operation.args)
		return
	}

	const { artwork } = operation
	const isDelivered = artwork !== undefined && artwork === deliveredArtwork
	deliveredArtwork = undefined
	await invokeDesktop(operation.command, {
		payload: {
			...operation.payload,
			keepArtwork: isDelivered,
			artworkData: isDelivered ? undefined : artwork?.data,
			artworkMimeType: isDelivered ? undefined : artwork?.mimeType,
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

const blobToBase64 = async (blob: Blob): Promise<string> => {
	const bytes = new Uint8Array(await blob.arrayBuffer())
	let binary = ''
	for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_SIZE) {
		binary += String.fromCharCode(...bytes.subarray(offset, offset + BASE64_CHUNK_SIZE))
	}

	return btoa(binary)
}

const fetchArtwork = async (source: string): Promise<ArtworkData | undefined> => {
	try {
		const response = await fetch(source)
		if (!response.ok) {
			return undefined
		}

		const blob = await response.blob()
		if (blob.size === 0 || blob.size > MAX_ARTWORK_BYTES) {
			return undefined
		}

		return { data: await blobToBase64(blob), mimeType: blob.type || 'image/jpeg' }
	} catch {
		// Playback metadata must still update if artwork cannot be read.
		return undefined
	}
}

const rememberArtwork = (trackKey: string, artwork: ArtworkData): void => {
	artworkByTrack.set(trackKey, artwork)
	if (artworkByTrack.size > MAX_CACHED_ARTWORKS) {
		const [oldestKey] = artworkByTrack.keys()
		if (oldestKey !== undefined) {
			artworkByTrack.delete(oldestKey)
		}
	}
}

const resolveArtwork = async (
	trackKey: string,
	source: string | undefined,
): Promise<ArtworkData | undefined> => {
	if (source) {
		const artwork =
			lastArtwork?.source === source ? lastArtwork.artwork : await fetchArtwork(source)
		if (artwork) {
			lastArtwork = { source, artwork }
			rememberArtwork(trackKey, artwork)
		}
	}

	return artworkByTrack.get(trackKey)
}

export const updateNativeMediaSession = async (
	payload: NativeMediaPayload,
	artworkSource: string | undefined,
	trackKey: string,
): Promise<void> => {
	if (!isDesktopApp()) {
		return
	}

	updateGeneration += 1
	const generation = updateGeneration
	const artwork = await resolveArtwork(trackKey, artworkSource)
	if (generation !== updateGeneration) {
		return
	}

	await enqueueOperation({
		command: 'native_media_update',
		payload: {
			...payload,
			generation,
			artworkUrl: artworkSource?.startsWith('https://') ? artworkSource : undefined,
		},
		artwork,
	})
}

export const clearNativeMediaSession = async (): Promise<void> => {
	updateGeneration += 1
	if (isDesktopApp()) {
		await enqueueOperation({
			command: 'native_media_clear',
			args: { generation: updateGeneration },
		})
	}
}

export const listenNativeMediaControls = (
	handler: (action: NativeMediaAction) => void,
): Promise<() => void> => listenDesktop('native-media-control', handler)
