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

const POSITION_UPDATE_INTERVAL_MS = 15_000

// Playback position ticks are frequent. Discord RPC should receive meaningful
// changes immediately, but ordinary position updates are coalesced to avoid
// flooding the native IPC connection while a track is playing.
let pendingPayload: DiscordPresencePayload | null = null
let clearPending = false
let flushPromise: Promise<void> | null = null
let presenceTimer: ReturnType<typeof setTimeout> | undefined
let lastSentAt = 0
let lastSentSignature = ''

// Playback position ticks can arrive before artwork resolution finishes. Never
// let a tick with an empty artworkUrl erase a cover already published for the
// same track.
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

const presenceSignature = (payload: DiscordPresencePayload): string =>
	[
		payload.title.trim(),
		payload.artist.trim(),
		payload.album?.trim() ?? '',
		payload.artworkUrl ?? '',
		payload.playing ? 'playing' : 'paused',
	].join('\u0000')

const schedulePresenceFlush = (delay: number): void => {
	if (presenceTimer) return
	presenceTimer = setTimeout(() => {
		presenceTimer = undefined
		void flushPresenceQueue().catch(() => {})
	}, Math.max(0, delay))
}

const flushPresenceQueue = (): Promise<void> => {
	if (flushPromise) return flushPromise

	flushPromise = (async () => {
		let lastError: unknown
		while (clearPending || pendingPayload !== null) {
			if (clearPending) {
				clearPending = false
				if (presenceTimer) clearTimeout(presenceTimer)
				presenceTimer = undefined
				lastSentAt = 0
				lastSentSignature = ''
				try {
					await invoke<void>('discord_presence_clear')
				} catch (error) {
					lastError = error
				}
				continue
			}

			const payload = pendingPayload
			if (!payload) continue
			const signature = presenceSignature(payload)
			const elapsed = Date.now() - lastSentAt
			const remaining = signature === lastSentSignature && payload.playing
				? POSITION_UPDATE_INTERVAL_MS - elapsed
				: 0

			if (remaining > 0) {
				schedulePresenceFlush(remaining)
				break
			}

			if (presenceTimer) clearTimeout(presenceTimer)
			presenceTimer = undefined
			pendingPayload = null
			// Start the cooldown before awaiting IPC so ticks arriving during the
			// native call are coalesced instead of queued behind it.
			lastSentAt = Date.now()
			lastSentSignature = signature
			try {
				await invoke<void>('discord_presence_update', { payload })
			} catch (error) {
				lastError = error
			}
		}
		if (lastError) throw lastError
	})().finally(() => {
		flushPromise = null
		// A timer owns delayed position updates. Only immediately drain updates
		// here when no timer was scheduled by the rate limiter.
		if ((clearPending || pendingPayload !== null) && !presenceTimer) {
			void flushPresenceQueue().catch(() => {})
		}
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
