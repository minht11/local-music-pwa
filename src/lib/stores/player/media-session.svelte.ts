import {
	hasYouTubeFrame,
	publishYouTubeMetadata,
	usesWebKitNowPlaying,
} from '#lib/audio/youtube-now-playing.ts'
import type { Track } from '#lib/db/entities.ts'
import { isRejectedYouTubeArtworkUrl } from '#lib/helpers/utils/youtube-image.ts'
import { getSavedYouTubeVideoId, isMetadataOnlyTrack } from '#lib/library/discovery-tracks.ts'
import { formatArtists, formatNameOrUnknown } from '#lib/library/format.ts'
import { isDesktopApp } from '#lib/platform/desktop.ts'
import {
	clearNativeMediaSession,
	listenNativeMediaControls,
	type NativeMediaAction,
	updateNativeMediaSession,
} from '#lib/platform/native-media-session.ts'

type MediaSessionTrack = Pick<
	Track,
	'id' | 'uuid' | 'name' | 'artists' | 'album' | 'artworkUrl' | 'file'
> & { youtubeVideoId?: string }

/**
 * The video a track streams from, or nothing if it plays from a local file. A track that
 * was downloaded while it streams keeps its frame until it is played again.
 */
const getStreamedVideoId = (track: MediaSessionTrack): string | undefined => {
	const videoId = track.youtubeVideoId ?? getSavedYouTubeVideoId(track)
	if (videoId === undefined) {
		return undefined
	}

	const isStreamed = track.youtubeVideoId !== undefined || isMetadataOnlyTrack(track)

	return isStreamed || hasYouTubeFrame(videoId) ? videoId : undefined
}

interface PlayerImpl {
	activeTrack: MediaSessionTrack | undefined
	artworkSrc: string | undefined
	playing: boolean
	currentTime: number
	duration: number
	playbackRate: number
	play: () => void
	pause: () => void
	seek: (time: number) => void
	playNext: () => void
	playPrev: () => void
}

/**
 * Prefers the resolved artwork (embedded or cached) over the metadata url, which can still
 * point at a video thumbnail after a real cover was found.
 */
const getCoverUrl = (player: PlayerImpl, track: MediaSessionTrack): string | undefined => {
	const url = player.artworkSrc || track.artworkUrl

	return url && !isRejectedYouTubeArtworkUrl(url) ? url : undefined
}

export const getWebKitCoverUrl = (
	artworkSrc: string | undefined,
	artworkUrl: string | undefined,
): string | undefined => {
	// A public url is loaded by the frame itself, a blob has to be copied into it.
	const source = artworkSrc?.startsWith('blob:')
		? artworkUrl || artworkSrc
		: artworkSrc || artworkUrl

	return source && !isRejectedYouTubeArtworkUrl(source) ? source : undefined
}

export class MediaSessionController {
	#player: PlayerImpl
	#removeNativeListener: (() => void) | undefined
	#removeFrameListener: (() => void) | undefined
	#disposed = false

	constructor(player: PlayerImpl) {
		this.#player = player

		// Native media controls are independent of the browser Media Session API.
		const handleAction = (action: NativeMediaAction) => {
			switch (action.action) {
				case 'play':
					player.play()
					break
				case 'pause':
				case 'stop':
					player.pause()
					break
				case 'toggle':
					if (player.playing) {
						player.pause()
					} else {
						player.play()
					}
					break
				case 'next':
					player.playNext()
					break
				case 'previous':
					player.playPrev()
					break
				case 'seekBy':
					if (typeof action.seconds === 'number') {
						player.seek(
							Math.max(
								0,
								Math.min(player.duration, player.currentTime + action.seconds),
							),
						)
					}
					break
				case 'seekTo':
					if (typeof action.seconds === 'number') {
						player.seek(Math.max(0, Math.min(player.duration, action.seconds)))
					}
					break
			}
		}

		// Buttons on WebKit's YouTube-frame Now Playing card (macOS).
		if (typeof window !== 'undefined') {
			const onFrameAction = (event: Event) =>
				handleAction((event as CustomEvent<NativeMediaAction>).detail)
			window.addEventListener('adi-media-action', onFrameAction)
			this.#removeFrameListener = () =>
				window.removeEventListener('adi-media-action', onFrameAction)
		}

		void listenNativeMediaControls(handleAction)
			.then((unlisten) => {
				if (this.#disposed) {
					unlisten?.()
				} else {
					this.#removeNativeListener = unlisten
				}
			})
			.catch(() => {})

		// Desktop publishes through the native OS bridge. Registering the WebView
		// Media Session as well creates a second Now Playing entry on macOS.
		const ms =
			!isDesktopApp() && typeof navigator !== 'undefined' ? navigator.mediaSession : undefined
		if (ms) {
			const setAction = ms.setActionHandler.bind(ms)

			setAction('play', () => player.play())
			setAction('pause', () => player.pause())
			setAction('nexttrack', () => player.playNext())
			setAction('previoustrack', () => player.playPrev())
			setAction('seekbackward', (s) => {
				const offset = s.seekOffset ?? 10
				player.seek(Math.max(player.currentTime - offset, 0))
			})
			setAction('seekforward', (s) => {
				const offset = s.seekOffset ?? 10
				player.seek(Math.min(player.currentTime + offset, player.duration))
			})
			setAction('seekto', ({ seekTime }) => {
				if (seekTime != null) {
					player.seek(seekTime)
				}
			})

			$effect(() => {
				ms.playbackState = player.playing ? 'playing' : 'paused'
			})

			$effect(() => {
				const { duration } = player
				if (duration <= 0) {
					return
				}
				this.updatePosition(untrack(() => player.currentTime))
			})

			$effect(() => {
				const track = player.activeTrack
				if (!track) {
					ms.metadata = null
					return
				}

				const coverSrc =
					getCoverUrl(player, track) ??
					new URL('/icons/adi-music-512.png', location.origin).href
				ms.metadata = new MediaMetadata({
					title: track.name,
					artist: formatArtists(track.artists),
					album: formatNameOrUnknown(track.album),
					artwork: ['96x96', '128x128', '192x192', '256x256', '384x384', '512x512'].map(
						(sizes) => ({ src: coverSrc, sizes }),
					),
				})
			})
		}

		// Publish metadata, artwork, playback state and position to the native
		// macOS Now Playing / Windows SMTC implementation. Artwork is cached as
		// bytes by the bridge, so position updates do not re-fetch the image.
		$effect(() => {
			if (this.#disposed) {
				return
			}
			const track = player.activeTrack
			const playing = player.playing
			const currentTime = player.currentTime
			const duration = player.duration
			if (!track) {
				untrack(() => void clearNativeMediaSession().catch(() => {}))
				return
			}

			const coverUrl = getCoverUrl(player, track)
			const streamedVideoId = usesWebKitNowPlaying() ? getStreamedVideoId(track) : undefined
			if (streamedVideoId !== undefined) {
				const artwork = getWebKitCoverUrl(player.artworkSrc, track.artworkUrl)
				untrack(() => {
					publishYouTubeMetadata(streamedVideoId, {
						title: track.name,
						artist: formatArtists(track.artists),
						album: formatNameOrUnknown(track.album),
						artwork,
					})
					// Avoid publishing a second native Now Playing card.
					void clearNativeMediaSession().catch(() => {})
				})
				return
			}

			untrack(() => {
				void updateNativeMediaSession(
					{
						title: track.name,
						artist: formatArtists(track.artists),
						album: formatNameOrUnknown(track.album),
						durationSeconds: duration,
						positionSeconds: currentTime,
						playing,
					},
					coverUrl,
					String(track.id),
				).catch(() => {})
			})
		})
	}

	dispose(): void {
		this.#disposed = true
		this.#removeNativeListener?.()
		this.#removeNativeListener = undefined
		this.#removeFrameListener?.()
		void clearNativeMediaSession().catch(() => {})
	}

	updatePosition(currentTime: number): void {
		if (isDesktopApp() || typeof navigator === 'undefined' || !navigator.mediaSession) {
			return
		}

		const { duration } = this.#player
		if (duration <= 0) {
			return
		}

		try {
			navigator.mediaSession.setPositionState({
				duration,
				playbackRate: this.#player.playbackRate,
				position: Math.min(currentTime, duration),
			})
		} catch {
			// Some embedded browsers expose Media Session but not position state.
		}
	}
}
