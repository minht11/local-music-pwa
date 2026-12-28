import { publishYouTubeMetadata, usesWebKitNowPlaying } from '#lib/audio/youtube-now-playing.ts'
import { isDesktopApp } from '#lib/discovery/innertube.ts'
import { formatArtists, formatNameOrUnknown } from '#lib/helpers/utils/text.ts'
import type { Track } from '#lib/library/types.ts'
import {
	clearNativeMediaSession,
	listenNativeMediaControls,
	type NativeMediaAction,
	updateNativeMediaSession,
} from './native-media-session.ts'

type MediaSessionTrack = Pick<Track, 'id' | 'name' | 'artists' | 'album' | 'artworkUrl'> &
	Partial<Pick<Track, 'uuid' | 'file'>>

/** True when a track streams through the YouTube frame rather than a local file. */
const isYouTubeStream = (track: MediaSessionTrack): boolean =>
	track.uuid?.startsWith('youtube:') === true ||
	(track.uuid?.startsWith('discovery:youtube:') === true &&
		track.file instanceof Blob &&
		track.file.size === 0)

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
					if (player.playing) player.pause()
					else player.play()
					break
				case 'next':
					player.playNext()
					break
				case 'previous':
					player.playPrev()
					break
				case 'seekBy':
					if (typeof action.seconds === 'number') {
						player.seek(Math.max(0, Math.min(player.duration, player.currentTime + action.seconds)))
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
				if (this.#disposed) unlisten?.()
				else this.#removeNativeListener = unlisten
			})
			.catch(() => {})

		// Desktop publishes through the native OS bridge. Registering the WebView
		// Media Session as well creates a second Now Playing entry on macOS.
		const ms = !isDesktopApp() && typeof navigator !== 'undefined' ? navigator.mediaSession : undefined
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
				if (seekTime != null) player.seek(seekTime)
			})

			$effect(() => {
				ms.playbackState = player.playing ? 'playing' : 'paused'
			})

			$effect(() => {
				const { duration } = player
				if (duration <= 0) return
				this.updatePosition(untrack(() => player.currentTime))
			})

			$effect(() => {
				const track = player.activeTrack
				if (!track) {
					ms.metadata = null
					return
				}

				const fallbackArtworkSrc = new URL('/icons/adi-music.svg', location.origin).toString()
				const artworkSrc = player.artworkSrc
				// artworkSrc is the resolved, cached image (often an embedded or
				// iTunes cover). Do not reject it just because the source metadata
				// URL still points at a YouTube thumbnail.
				const candidateArtworkSrc = artworkSrc || track.artworkUrl
				let isVideoThumbnail = false
				if (candidateArtworkSrc) {
					try {
						const host = new URL(candidateArtworkSrc).hostname.toLowerCase()
						isVideoThumbnail =
							host === 'i.ytimg.com' ||
							host.endsWith('.ytimg.com') ||
							host === 'youtube.com' ||
							host.endsWith('.youtube.com') ||
							host === 'googlevideo.com' ||
							host.endsWith('.googlevideo.com') ||
							host === 'googleusercontent.com' ||
							host.endsWith('.googleusercontent.com') ||
							host === 'ggpht.com' ||
							host.endsWith('.ggpht.com')
					} catch {
						// Blob URLs and other browser-local artwork are valid sources.
						isVideoThumbnail = false
					}
				}
				const coverSrc = candidateArtworkSrc && !isVideoThumbnail ? candidateArtworkSrc : fallbackArtworkSrc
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
			if (this.#disposed) return
			const track = player.activeTrack
			const artworkSrc = player.artworkSrc
			const playing = player.playing
			const currentTime = player.currentTime
			const duration = player.duration
			if (!track) {
				untrack(() => void clearNativeMediaSession().catch(() => {}))
				return
			}

			// Prefer the resolved in-app artwork (embedded/cached/iTunes). The
			// metadata URL can remain a YouTube thumbnail even after the correct
			// image has been resolved into artworkSrc.
			const candidateArtworkSrc = artworkSrc || track.artworkUrl
			let isVideoThumbnail = false
			if (candidateArtworkSrc) {
				try {
					const host = new URL(candidateArtworkSrc).hostname.toLowerCase()
					isVideoThumbnail =
						host === 'i.ytimg.com' ||
						host.endsWith('.ytimg.com') ||
						host === 'youtube.com' ||
						host.endsWith('.youtube.com') ||
						host === 'googlevideo.com' ||
						host.endsWith('.googlevideo.com') ||
						host === 'googleusercontent.com' ||
						host.endsWith('.googleusercontent.com') ||
						host === 'ggpht.com' ||
						host.endsWith('.ggpht.com')
				} catch {
					// Blob URLs are local resolved artwork, not YouTube video frames.
					isVideoThumbnail = false
				}
			}

			if (usesWebKitNowPlaying() && isYouTubeStream(track)) {
				const artwork =
					!isVideoThumbnail && candidateArtworkSrc?.startsWith('https://')
						? candidateArtworkSrc
						: undefined
				untrack(() => {
					publishYouTubeMetadata({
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
					isVideoThumbnail ? undefined : candidateArtworkSrc,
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
		if (isDesktopApp() || typeof navigator === 'undefined' || !navigator.mediaSession) return

		const { duration } = this.#player
		if (duration <= 0) return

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
