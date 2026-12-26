type NativeMediaPayload = {
	title: string
	artist: string
	album?: string
	durationSeconds: number
	positionSeconds: number
	playing: boolean
	artworkData?: string
	artworkMimeType?: string
	artworkUrl?: string
	generation: number
}

export type NativeMediaAction = {
	action: 'play' | 'pause' | 'toggle' | 'next' | 'previous' | 'stop' | 'seekBy' | 'seekTo'
	seconds?: number
}

type TauriInvoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>

type TauriWindow = Window & {
	__TAURI__?: {
		core?: { invoke?: TauriInvoke }
		event?: {
			listen?: <T>(
				event: string,
				handler: (event: { payload: T }) => void,
			) => Promise<() => void>
		}
	}
}

const getTauri = () => (window as TauriWindow).__TAURI__
let artworkCacheSource: string | undefined
let artworkCacheData: { data: string; mimeType: string } | undefined
// Preserve the last valid cover for each track when later playback-position
// updates temporarily arrive without an artwork source.
const artworkByTrack = new Map<string, { data: string; mimeType: string }>()
let updateGeneration = 0

type NativeOperation = {
	command: 'native_media_update' | 'native_media_clear'
	args: Record<string, unknown>
}
let pendingNativeOperation: NativeOperation | null = null
let nativeOperationPromise: Promise<void> | null = null

const enqueueNativeOperation = (
	invoke: TauriInvoke,
	operation: NativeOperation,
): Promise<void> => {
	pendingNativeOperation = operation
	if (nativeOperationPromise) return nativeOperationPromise

	nativeOperationPromise = (async () => {
		let lastError: unknown
		while (pendingNativeOperation) {
			const next = pendingNativeOperation
			pendingNativeOperation = null
			try {
				await invoke<void>(next.command, next.args)
			} catch (error) {
				lastError = error
			}
		}
		if (lastError) throw lastError
	})().finally(() => {
		nativeOperationPromise = null
		if (pendingNativeOperation) {
			void enqueueNativeOperation(invoke, pendingNativeOperation).catch(() => {})
		}
	})

	return nativeOperationPromise
}

const blobToBase64 = async (blob: Blob): Promise<string> => {
	const bytes = new Uint8Array(await blob.arrayBuffer())
	let binary = ''
	const chunkSize = 0x8000
	for (let offset = 0; offset < bytes.length; offset += chunkSize) {
		binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
	}
	return btoa(binary)
}

export const updateNativeMediaSession = async (
	payload: Omit<NativeMediaPayload, 'artworkData' | 'artworkMimeType' | 'generation'>,
	artworkSource?: string,
	trackKey = payload.title + '\\u0000' + payload.artist,
): Promise<void> => {
	const tauri = getTauri()
	const invoke = tauri?.core?.invoke
	if (!invoke) return

	const generation = ++updateGeneration
	let artwork: { data: string; mimeType: string } | undefined
	if (artworkSource) {
		if (artworkCacheSource === artworkSource && artworkCacheData) {
			artwork = artworkCacheData
			artworkByTrack.set(trackKey, artwork)
		} else {
			try {
				const response = await fetch(artworkSource)
				if (response.ok) {
					const blob = await response.blob()
					if (blob.size > 0 && blob.size <= 12 * 1024 * 1024) {
						artwork = {
							data: await blobToBase64(blob),
							mimeType: blob.type || 'image/jpeg',
						}
						artworkCacheSource = artworkSource
						artworkCacheData = artwork
						artworkByTrack.set(trackKey, artwork)
						while (artworkByTrack.size > 100) {
							const oldestTrackKey = artworkByTrack.keys().next().value
							if (oldestTrackKey === undefined) break
							artworkByTrack.delete(oldestTrackKey)
						}
					}
				}
			} catch {
				// Playback metadata must still update if artwork cannot be read.
			}
		}
	}
	if (!artwork) artwork = artworkByTrack.get(trackKey)
	if (generation !== updateGeneration) return

	await enqueueNativeOperation(invoke, {
		command: 'native_media_update',
		args: {
			payload: {
				...payload,
				generation,
				...(artworkSource?.startsWith('https://') ? { artworkUrl: artworkSource } : {}),
				...(artwork ? { artworkData: artwork.data, artworkMimeType: artwork.mimeType } : {}),
			},
		},
	})
}

export const clearNativeMediaSession = async (): Promise<void> => {
	updateGeneration += 1
	const invoke = getTauri()?.core?.invoke
	if (invoke) {
		await enqueueNativeOperation(invoke, {
			command: 'native_media_clear',
			args: { generation: updateGeneration },
		})
	}
}

export const listenNativeMediaControls = async (
	handler: (action: NativeMediaAction) => void,
): Promise<(() => void) | undefined> => {
	const listen = getTauri()?.event?.listen
	if (!listen) return undefined
	return listen<NativeMediaAction>('native-media-control', (event) => handler(event.payload))
}
