import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { invokeDesktop } from '#lib/platform/desktop.ts'
import {
	clearDiscordPresence,
	isDiscordPresenceEnabled,
	onDiscordPresenceSettingChange,
	setDiscordPresenceEnabled,
	updateDiscordPresence,
} from '#lib/platform/discord-presence.ts'

vi.mock('#lib/platform/desktop.ts', () => ({ invokeDesktop: vi.fn(() => Promise.resolve()) }))

const state = {
	title: 'Song',
	artist: 'Artist',
	durationSeconds: 180,
	positionSeconds: 0,
	playing: true,
}

describe('discord presence', () => {
	beforeEach(() => {
		vi.useFakeTimers()
	})

	afterEach(async () => {
		clearDiscordPresence()
		await vi.runAllTimersAsync()
		vi.useRealTimers()
		vi.clearAllMocks()
		localStorage.clear()
	})

	it('sends a changed song at once', async () => {
		updateDiscordPresence(state)
		await vi.advanceTimersByTimeAsync(0)
		updateDiscordPresence({ ...state, title: 'Next' })
		await vi.advanceTimersByTimeAsync(0)

		expect(invokeDesktop).toHaveBeenCalledTimes(2)
	})

	it('limits position updates and sends only the newest', async () => {
		updateDiscordPresence(state)
		await vi.advanceTimersByTimeAsync(0)
		updateDiscordPresence({ ...state, positionSeconds: 1 })
		updateDiscordPresence({ ...state, positionSeconds: 2 })
		await vi.advanceTimersByTimeAsync(14_000)
		expect(invokeDesktop).toHaveBeenCalledTimes(1)

		await vi.advanceTimersByTimeAsync(1000)
		expect(invokeDesktop).toHaveBeenCalledTimes(2)
		expect(invokeDesktop).toHaveBeenLastCalledWith('discord_presence_update', {
			payload: { ...state, positionSeconds: 2 },
		})
	})

	it('survives Discord not running', async () => {
		vi.spyOn(console, 'debug').mockImplementation(() => {})
		vi.mocked(invokeDesktop).mockRejectedValueOnce(new Error('not running'))
		updateDiscordPresence(state)
		await vi.advanceTimersByTimeAsync(0)
		clearDiscordPresence()
		await vi.advanceTimersByTimeAsync(0)

		expect(invokeDesktop).toHaveBeenLastCalledWith('discord_presence_clear')
	})

	it('retries artwork updates during playback after an RPC failure', async () => {
		vi.spyOn(console, 'debug').mockImplementation(() => {})
		vi.mocked(invokeDesktop).mockRejectedValueOnce(new Error('temporary RPC failure'))
		const withArtwork = {
			...state,
			artworkUrl: 'https://example.com/cover.jpg',
		}

		updateDiscordPresence(withArtwork)
		await vi.advanceTimersByTimeAsync(0)
		updateDiscordPresence({ ...withArtwork, positionSeconds: 1 })
		await vi.advanceTimersByTimeAsync(0)

		expect(invokeDesktop).toHaveBeenCalledTimes(2)
		expect(invokeDesktop).toHaveBeenLastCalledWith('discord_presence_update', {
			payload: { ...withArtwork, positionSeconds: 1 },
		})
	})

	it('announces setting changes', () => {
		const listener = vi.fn()
		const stop = onDiscordPresenceSettingChange(listener)
		setDiscordPresenceEnabled(false)
		stop()
		setDiscordPresenceEnabled(true)

		expect(listener).toHaveBeenCalledOnce()
		expect(isDiscordPresenceEnabled()).toBe(true)
	})
})
