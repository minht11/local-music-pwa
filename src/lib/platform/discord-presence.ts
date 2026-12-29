import { invokeDesktop } from './desktop.ts'

export interface DiscordPresencePayload {
	title: string
	artist: string
	album?: string
	artworkUrl?: string
	durationSeconds: number
	positionSeconds: number
	playing: boolean
}

const STORAGE_KEY = 'adi-music-discord-rpc'
const POSITION_UPDATE_INTERVAL_MS = 15_000

const settingListeners = new Set<() => void>()

export const isDiscordPresenceEnabled = (): boolean => localStorage.getItem(STORAGE_KEY) !== 'false'

export const setDiscordPresenceEnabled = (enabled: boolean): void => {
	localStorage.setItem(STORAGE_KEY, String(enabled))
	for (const listener of settingListeners) {
		listener()
	}
}

export const onDiscordPresenceSettingChange = (listener: () => void): (() => void) => {
	settingListeners.add(listener)

	return () => {
		settingListeners.delete(listener)
	}
}

/** Latest state Discord should show, `'clear'` removes the activity. */
let pending: DiscordPresencePayload | 'clear' | null = null
let isFlushing = false
let timer: ReturnType<typeof setTimeout> | undefined
let lastSentAt = 0
let lastSentSignature = ''

/** Everything except the position, which Discord advances by itself. */
const getSignature = ({ positionSeconds: _, ...rest }: DiscordPresencePayload): string =>
	JSON.stringify(rest)

const getDelay = (payload: DiscordPresencePayload): number =>
	payload.playing && getSignature(payload) === lastSentSignature
		? POSITION_UPDATE_INTERVAL_MS - (Date.now() - lastSentAt)
		: 0

const send = async (next: DiscordPresencePayload | 'clear'): Promise<void> => {
	// Remember the state before awaiting, so that updates arriving during the call
	// are compared against it.
	if (next === 'clear') {
		lastSentAt = 0
		lastSentSignature = ''
		await invokeDesktop('discord_presence_clear')
	} else {
		lastSentAt = Date.now()
		lastSentSignature = getSignature(next)
		await invokeDesktop('discord_presence_update', { payload: next })
	}
}

/**
 * Sends the newest state. Meaningful changes go out immediately while position-only
 * updates are limited, Discord rejects clients that update too often.
 */
const flush = async (): Promise<void> => {
	clearTimeout(timer)
	timer = undefined
	if (isFlushing) {
		return
	}

	isFlushing = true
	while (pending !== null) {
		const next = pending
		const delay = next === 'clear' ? 0 : getDelay(next)
		if (delay > 0) {
			timer = setTimeout(flush, delay)
			break
		}

		pending = null
		try {
			await send(next)
		} catch (error) {
			if (next !== 'clear' && getSignature(next) === lastSentSignature) {
				lastSentAt = 0
				lastSentSignature = ''
			}
			// Discord is optional and often not running.
			console.debug('Discord presence update failed', error)
		}
	}
	isFlushing = false
}

export const updateDiscordPresence = (payload: DiscordPresencePayload): void => {
	pending = payload
	void flush()
}

export const clearDiscordPresence = (): void => {
	pending = 'clear'
	void flush()
}
