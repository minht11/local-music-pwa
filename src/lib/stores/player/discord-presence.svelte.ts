import type { Track } from '#lib/db/entities.ts'
import { resolveSongMetadata } from '#lib/discovery/resolve-metadata.ts'
import { songFromTrack } from '#lib/discovery/song.ts'
import { isRejectedYouTubeArtworkUrl } from '#lib/helpers/utils/youtube-image.ts'
import { getSavedYouTubeVideoId } from '#lib/library/discovery-tracks.ts'
import { formatArtists, knownOrUndefined } from '#lib/library/format.ts'
import { isDesktopApp } from '#lib/platform/desktop.ts'
import {
	clearDiscordPresence,
	isDiscordPresenceEnabled,
	onDiscordPresenceSettingChange,
	updateDiscordPresence,
} from '#lib/platform/discord-presence.ts'

interface PlayerImpl {
	activeTrack: (Track & { youtubeVideoId?: string }) | undefined
	playing: boolean
	currentTime: number
	duration: number
}

const MAX_REMEMBERED_TRACKS = 100
const POSITION_REFRESH_INTERVAL_SECONDS = 15

const isSafeArtworkUrl = (value: string | undefined): value is string => {
	if (!value) {
		return false
	}

	try {
		const url = new URL(value)
		return (
			url.protocol === 'https:' &&
			Boolean(url.hostname) &&
			!url.username &&
			!url.password &&
			url.hostname !== 'localhost' &&
			url.hostname !== '127.0.0.1' &&
			url.hostname !== '[::1]'
		)
	} catch {
		return false
	}
}

/** Publishes the playing track to Discord. Does nothing outside of the desktop app. */
export class DiscordPresenceController {
	readonly #player: PlayerImpl
	/** Known cover per track, `undefined` once a lookup was started without a result. */
	readonly #covers = new Map<number, string | undefined>()
	readonly #removeSettingListener: (() => void) | undefined
	#disposed = false

	constructor(player: PlayerImpl) {
		this.#player = player
		if (!isDesktopApp()) {
			return
		}

		this.#removeSettingListener = onDiscordPresenceSettingChange(() => this.publish())

		const positionBucket = $derived(
			Math.floor(player.currentTime / POSITION_REFRESH_INTERVAL_SECONDS),
		)
		$effect(() => {
			// The coarse position corrects drift caused by buffering.
			void [player.activeTrack, player.playing, player.duration, positionBucket]
			untrack(() => this.publish())
		})
	}

	publish(positionSeconds = this.#player.currentTime): void {
		if (!isDesktopApp()) {
			return
		}

		const track = this.#player.activeTrack
		if (this.#disposed || !track || !isDiscordPresenceEnabled()) {
			clearDiscordPresence()
			return
		}

		updateDiscordPresence({
			title: track.name,
			artist: formatArtists(track.artists) || m.unknown(),
			album: knownOrUndefined(track.album),
			artworkUrl: this.#getCover(track),
			durationSeconds: this.#player.duration || track.duration,
			positionSeconds: Math.max(0, positionSeconds),
			playing: this.#player.playing,
		})
	}

	dispose(): void {
		this.#disposed = true
		this.#removeSettingListener?.()
		this.publish()
	}

	#getCover(track: Track & { youtubeVideoId?: string }): string | undefined {
		const cached = this.#covers.get(track.id)
		if (isSafeArtworkUrl(cached)) {
			return cached
		}

		// Resolve Apple Music artwork even when the original thumbnail is a valid
		// HTTPS URL. The resolved cover takes priority once the lookup completes.
		if (!this.#covers.has(track.id)) {
			this.#rememberCover(track.id, undefined)
			const videoId = track.youtubeVideoId ?? getSavedYouTubeVideoId(track)
			if (videoId) {
				void this.#lookUpCover(track, videoId)
			}
		}

		const original = track.artworkUrl
		return isSafeArtworkUrl(original) && !isRejectedYouTubeArtworkUrl(original)
			? original
			: undefined
	}

	async #lookUpCover(track: Track, videoId: string): Promise<void> {
		try {
			const { appleArtwork, song } = await resolveSongMetadata(songFromTrack(track, videoId))
			// Prefer the verified Apple cover, but still publish usable HTTPS metadata
			// artwork when Apple has no match instead of leaving RPC image-less.
			const cover = appleArtwork ?? song.artwork
			if (!isSafeArtworkUrl(cover)) {
				return
			}

			this.#rememberCover(track.id, cover)
			if (this.#player.activeTrack?.id === track.id) {
				this.publish()
			}
		} catch (error) {
			console.warn('Could not find an album cover for Discord', error)
		}
	}

	#rememberCover(trackId: number, url: string | undefined): void {
		this.#covers.set(trackId, url)
		if (this.#covers.size > MAX_REMEMBERED_TRACKS) {
			const [oldest] = this.#covers.keys()
			if (oldest !== undefined) {
				this.#covers.delete(oldest)
			}
		}
	}
}
