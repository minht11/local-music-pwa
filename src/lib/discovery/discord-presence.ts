type TauriWindow = Window & {
	__TAURI__?: { core?: { invoke?: <T>(command: string, args?: Record<string, unknown>) => Promise<T> } }
}

export type DiscordPresencePayload = {
	title: string
	artist: string
	album?: string
	artworkUrl?: string
	durationSeconds: number
	positionSeconds: number
	playing: boolean
}

const invoke = <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
	const tauri = (window as TauriWindow).__TAURI__?.core
	if (!tauri?.invoke) throw new Error('Discord Rich Presence is only available in the desktop app.')
	return tauri.invoke<T>(command, args)
}

export const isDiscordPresenceEnabled = () =>
	typeof window !== 'undefined' && window.localStorage.getItem('adi-music-discord-rpc') !== 'false'

// Tauri commands can finish out of order when artwork resolution and playback
// state changes overlap. Coalesce position ticks and serialize IPC updates so an
// older track can never overwrite the newest Rich Presence state.
let pendingPayload: DiscordPresencePayload | null = null
let clearPending = false
let flushPromise: Promise<void> | null = null

// Playback position ticks can arrive before artwork resolution finishes. Never
// let a tick with an empty artworkUrl erase a cover already published for the
// same track (which makes Discord fall back to the application icon).
let retainedArtworkTrack: string | null = null
let retainedArtworkUrl: string | undefined

const withRetainedArtwork = (payload: DiscordPresencePayload): DiscordPresencePayload => {
	const trackKey = `${payload.title.trim().toLocaleLowerCase()}\u0000${payload.artist.trim().toLocaleLowerCase()}`
	if (trackKey !== retainedArtworkTrack) {
		retainedArtworkTrack = trackKey
		retainedArtworkUrl = undefined
	}

	const candidate = payload.artworkUrl?.trim()
	if (candidate?.startsWith('https://')) retainedArtworkUrl = candidate
	return { ...payload, artworkUrl: retainedArtworkUrl }
}

const flushPresenceQueue = (): Promise<void> => {
	if (flushPromise) return flushPromise

	flushPromise = (async () => {
		let lastError: unknown
		while (clearPending || pendingPayload !== null) {
			if (clearPending) {
				clearPending = false
				try {
					await invoke<void>('discord_presence_clear')
				} catch (error) {
					lastError = error
				}
				continue
			}

			const payload = pendingPayload
			pendingPayload = null
			if (!payload) continue
			try {
				await invoke<void>('discord_presence_update', { payload })
			} catch (error) {
				lastError = error
			}
		}
		if (lastError) throw lastError
	})().finally(() => {
		flushPromise = null
		// An update may have arrived between the final loop check and finally.
		if (clearPending || pendingPayload !== null) void flushPresenceQueue().catch(() => {})
	})

	return flushPromise
}

export const updateDiscordPresence = (payload: DiscordPresencePayload): Promise<void> => {
	pendingPayload = withRetainedArtwork(payload)
	clearPending = false
	return flushPresenceQueue()
}

export const clearDiscordPresence = (): Promise<void> => {
	retainedArtworkTrack = null
	retainedArtworkUrl = undefined
	pendingPayload = null
	clearPending = true
	return flushPresenceQueue()
}
