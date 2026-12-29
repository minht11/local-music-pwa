import { AudioGraph } from '#lib/audio/audio-graph.svelte.ts'
import { PlaybackController, type TrackLoader } from '#lib/audio/playback-controller.svelte.ts'
import type { PlayHistorySnapshot } from '#lib/db/entities.ts'
import { onDatabaseChange } from '#lib/db/events.ts'
import { type DiscoverySong, songFromTrack } from '#lib/discovery/song.ts'
import { persist } from '#lib/helpers/persist.svelte.ts'
import { clamp } from '#lib/helpers/utils/clamp.ts'
import { debounce } from '#lib/helpers/utils/debounce.ts'
import { truncate } from '#lib/helpers/utils/text.ts'
import {
	createManagedArtwork,
	getTrackManagedArtworkSource,
} from '#lib/library/artwork/managed-artwork.svelte.ts'
import { hasStoredAudio } from '#lib/library/discovery-tracks.ts'
import { type FileLoadFailReason, resolveTrackFile } from '#lib/library/file-resolver.ts'
import { formatArtists } from '#lib/library/format.ts'
import { getLibraryValue, type TrackData } from '#lib/library/get/value.ts'
import { createTrackQuery } from '#lib/library/get/value-queries.ts'
import { isMobile, isSafari } from '#lib/platform/ua.ts'
import { EqualizerStore } from '#lib/stores/player/equalizer.svelte.ts'
import { DiscordPresenceController } from './discord-presence.svelte.ts'
import {
	type ExternalTrack,
	ExternalTrackRegistry,
	getYouTubeVideoId,
	isExternalTrackId,
} from './external-tracks.ts'
import { MediaSessionController } from './media-session.svelte.ts'
import { PlayHistoryTracker } from './play-history-tracker.ts'
import { type QueueEntry, type QueueOrigin, QueueStore, type QueueView } from './queue.svelte.ts'
import { RadioController } from './radio.ts'

export type PlayerRepeat = 'none' | 'one' | 'all'

export type QueueExhaustion = 'stops-after' | 'repeats-track' | 'repeats-queue'

/**
 * Everything decided about the moment the current track ends, so the ended
 * handler (which consumes), the preload effect (which peeks) and tail views
 * cannot disagree.
 */
interface TrackEndPlan {
	action: 'pause' | 'repeat-current' | 'advance'
	loop: boolean
	/** What plays next, or null when playback stops here. */
	nextTrackId: number | null
}

// How many seconds before track end to begin pre-buffering the next track.
const PRE_BUFFER_THRESHOLD_SECONDS = 10

export const PLAYER_PLAYBACK_RATE_MIN = 0.5
export const PLAYER_PLAYBACK_RATE_MAX = 2

const createHistorySnapshot = (track: ExternalTrack): PlayHistorySnapshot => ({
	name: track.name,
	artist: formatArtists(track.artists),
	album: track.album,
	artworkUrl: track.artworkUrl,
	duration: track.duration * 1000,
	source: 'youtube',
	youtubeVideoId: track.youtubeVideoId,
})

const toDiscoverySong = (track: TrackData | ExternalTrack): DiscoverySong | undefined => {
	const videoId = getYouTubeVideoId(track)

	return videoId === undefined ? undefined : songFromTrack(track, videoId)
}

export class PlayerStore {
	readonly #graph = new AudioGraph()
	readonly #queue = new QueueStore()
	/** Narrowed to `QueueView`, which cannot start audio. */
	readonly queue: QueueView = this.#queue
	readonly #history = new PlayHistoryTracker()
	readonly #ms = new MediaSessionController(this)
	readonly equalizer = new EqualizerStore(this.#graph)

	/** Mobile iOS does not allow changing volume */
	readonly canChangeVolume = !(isMobile() && isSafari())

	readonly #controller: PlaybackController
	readonly #externalTracks = new ExternalTrackRegistry(() => this.#queue.getReachableTrackIds())
	readonly #radio = new RadioController({
		queue: this.#queue,
		registerTracks: (songs) => this.#externalTracks.register(songs),
	})
	readonly #discordPresence: DiscordPresenceController
	readonly #removeDatabaseListener: () => void
	readonly #removeOfflineListener: () => void

	lastTrackId = $state<number | null>(null)

	repeat: PlayerRepeat = $state('none')
	muted = $state(false)
	#volume = $state(100)
	playbackRate = $state(1)
	preservePitch = $state(true)
	gaplessPlaybackEnabled = $state(false)
	pauseAfterTrackWhenRepeatIsOff = $state(false)

	get playing() {
		return this.#controller.playing
	}
	get currentTime() {
		return this.#controller.currentTime
	}
	get duration() {
		return this.#controller.duration
	}
	get loading() {
		return this.#controller.loading
	}
	get canTogglePlay(): boolean {
		return this.playing || this.#queue.current !== null || this.#queue.peekNext(false) !== null
	}
	get canPlayNext(): boolean {
		return this.#queue.peekNext(true) !== null
	}
	get canPlayPrev(): boolean {
		if (this.#queue.canStepBack(true)) {
			return true
		}

		return this.#queue.current !== null && this.currentTime > 3
	}

	/**
	 * Everything decided about the moment the current track ends, computed once so
	 * the ended handler (which consumes), the preload effect (which peeks) and
	 * tail views cannot disagree — a drift between them would gapless-preload a
	 * different track than the one that then plays. Note `nextTrackId` is not the
	 * question "does the queue have upcoming rows": with repeat on, an exhausted
	 * queue still has something up next.
	 */
	readonly #trackEndPlan: TrackEndPlan = $derived.by(() => {
		if (this.repeat === 'none' && this.pauseAfterTrackWhenRepeatIsOff) {
			return { action: 'pause', loop: false, nextTrackId: null }
		}

		if (this.repeat === 'one') {
			return {
				action: 'repeat-current',
				loop: false,
				nextTrackId: this.#queue.current?.trackId ?? null,
			}
		}

		const loop = this.repeat === 'all'

		return { action: 'advance', loop, nextTrackId: this.#queue.peekNext(loop) }
	})

	readonly queueExhaustion: QueueExhaustion | null = $derived.by(() => {
		if (
			this.#queue.current === null ||
			this.#queue.count('manual') > 0 ||
			this.#queue.count('source') > 0
		) {
			return null
		}

		if (this.#trackEndPlan.nextTrackId === null) {
			return 'stops-after'
		}

		return this.#trackEndPlan.action === 'repeat-current' ? 'repeats-track' : 'repeats-queue'
	})

	readonly #activeTrackQuery = createTrackQuery(() => this.#queue.current?.trackId ?? -1, {
		allowEmpty: true,
	})
	readonly #activeExternalTrack = $derived(this.#externalTracks.get(this.#queue.current?.trackId))
	readonly activeTrack: TrackData | ExternalTrack | undefined = $derived.by(() => {
		if (this.#activeExternalTrack) {
			return this.#activeExternalTrack
		}

		const track = this.#activeTrackQuery.value

		return track?.id === this.#queue.current?.trackId ? track : undefined
	})

	readonly #artwork = createManagedArtwork(() =>
		getTrackManagedArtworkSource(this.activeTrack, 'full'),
	)
	readonly artworkSrc = $derived(
		this.#activeExternalTrack ? this.#activeExternalTrack.artworkUrl : this.#artwork(),
	)

	get volume() {
		return this.canChangeVolume ? this.#volume : 100
	}

	set volume(value) {
		this.#volume = clamp(value, 0, 100)
	}

	constructor() {
		persist('player', this, [
			'volume',
			'repeat',
			'muted',
			'playbackRate',
			'preservePitch',
			'gaplessPlaybackEnabled',
			'pauseAfterTrackWhenRepeatIsOff',
			'lastTrackId',
		])
		persist('player', this.#queue, ['shuffle'])

		this.#controller = this.#createPlaybackController()
		void this.#restoreLastTrack()
		this.#removeDatabaseListener = this.#listenForDeletedTracks()
		this.#removeOfflineListener = this.#pauseStreamsWhenOffline()

		this.#setupPreloadEffect()
		this.#setupVolumeEffect()
		this.#setupPlaybackRateEffect()
		this.#setupPlayHistoryUpdateEffect()
		this.#discordPresence = new DiscordPresenceController(this)
	}

	async #restoreLastTrack(): Promise<void> {
		const trackId = this.lastTrackId
		if (trackId === null || trackId <= 0) {
			return
		}

		try {
			const track = await getLibraryValue('tracks', trackId)
			if (!track) {
				if (this.lastTrackId === trackId) {
					this.lastTrackId = null
				}
				return
			}
			if (this.lastTrackId !== trackId || this.#queue.current !== null) {
				return
			}
			this.#queue.setSource([trackId], 0)
		} catch {
			if (this.lastTrackId === trackId) {
				this.lastTrackId = null
			}
		}
	}

	#listenForDeletedTracks(): () => void {
		return onDatabaseChange((changes) => {
			const deletedTrackIds = new Set<number>()
			for (const change of changes) {
				if (change.storeName === 'tracks' && change.operation === 'delete') {
					deletedTrackIds.add(change.key)
				}
			}

			if (deletedTrackIds.size === 0) {
				return
			}

			if (!this.#queue.removeTracks(deletedTrackIds)) {
				return
			}

			const next = this.#queue.current
			if (next === null) {
				this.lastTrackId = null
				this.#controller.abort()
			} else {
				this.#beginEntryPlayback(next)
			}
		})
	}

	#createPlaybackController() {
		const trackLoader: TrackLoader = async (trackId, reason) => {
			const track =
				this.#externalTracks.get(trackId) ??
				(isExternalTrackId(trackId) ? undefined : await getLibraryValue('tracks', trackId))
			if (!track) {
				return { status: 'error' }
			}

			const videoId = getYouTubeVideoId(track)
			if (videoId && !hasStoredAudio(track)) {
				// Direct audio urls are not consistently playable inside WebViews,
				// the embedded YouTube player is.
				return navigator.onLine
					? { status: 'youtube', videoId, duration: track.duration }
					: { status: 'error' }
			}

			const result = await resolveTrackFile({
				directoryId: track.directory,
				entity: track.file,
				// Preload should stay silent
				askPermission: reason === 'load',
			})

			return {
				...result,
				duration: track.duration,
				codec: track.format?.codec ?? '',
			}
		}

		return new PlaybackController(this.#graph, {
			trackLoader,
			onTrackEnded: this.#handleTrackEnded,
			onError: this.#handleError,
			isGaplessEnabled: () => this.gaplessPlaybackEnabled,
		})
	}

	#setupVolumeEffect(): void {
		$effect(() => {
			const graphInitialized = this.#graph.initialized
			const muted = this.muted

			// Humans perceive volume logarithmically, so match that perception.
			const k = 0.5
			const volume = (this.volume / 100) ** k

			untrack(() => {
				if (graphInitialized) {
					this.#graph.setVolume(muted ? 0 : volume)
				}
				this.#controller.setVolume(muted ? 0 : volume * 100)
			})
		})
	}

	#setupPlaybackRateEffect(): void {
		const updatePlaybackRate = debounce((rate: number, preservePitch: boolean) => {
			this.#controller.setPlaybackRate(rate, preservePitch)
		}, 200)

		$effect(() => {
			const rate = this.playbackRate
			// With gapless playback enabled we don't support pitch option.
			const preservePitch = this.preservePitch && !this.gaplessPlaybackEnabled

			untrack(() => {
				updatePlaybackRate(rate, preservePitch)
			})
		})
	}

	#setupPreloadEffect(): void {
		$effect(() => {
			const duration = this.duration
			const current = this.currentTime
			const remaining = duration - current

			if (duration <= 0 || remaining > PRE_BUFFER_THRESHOLD_SECONDS) {
				return
			}

			const upNext = this.#trackEndPlan.nextTrackId

			untrack(() => {
				if (upNext === null) {
					this.#controller.abortNext()
				} else {
					void this.#controller.preloadNext(upNext)
				}
			})
		})
	}

	/** Resolves streamed tracks, which have no database record. */
	getExternalTrack = (id: number): ExternalTrack | undefined => this.#externalTracks.get(id)

	#handleTrackEnded = () => {
		this.#history.complete()

		const plan = this.#trackEndPlan
		const song = this.activeTrack && toDiscoverySong(this.activeTrack)
		const isQueueExhausted = plan.action === 'advance' && plan.nextTrackId === null
		if (isQueueExhausted && this.#radio.enabled && song) {
			void this.#playNextRadioSong(song)

			return
		}

		if (plan.action === 'pause') {
			this.pause()
			return
		}

		const next =
			plan.action === 'repeat-current' ? this.#queue.current : this.#queue.advance(plan.loop)

		if (!next) {
			this.pause()
			return
		}

		this.#beginEntryPlayback(next, { gapless: true })
	}

	/** Starts the current row, or explicitly activates the first queued row when idle. */
	play = (): void => {
		if (this.#activeExternalTrack && !navigator.onLine) {
			return
		}

		const current = this.#queue.current
		if (current !== null) {
			void this.#controller.play(current.trackId)

			return
		}

		this.#beginEntryPlayback(this.#queue.advance(false))
	}

	pause = (): void => {
		this.#controller.pause()
	}

	seek = (time: number): void => {
		this.#controller.seek(time)
		this.#ms.updatePosition(time)
		this.#discordPresence.publish(time)
	}

	/**
	 * Starts a fresh playback/history session for a selected row. Null is a queue
	 * navigation no-op, so the existing session remains untouched.
	 */
	#beginEntryPlayback = (entry: QueueEntry | null, options: { gapless?: boolean } = {}): void => {
		if (entry === null) {
			return
		}

		const { trackId } = entry
		const external = this.#externalTracks.get(trackId)
		this.lastTrackId = isExternalTrackId(trackId) ? null : trackId
		this.#history.begin(trackId, external && createHistorySnapshot(external))
		void this.#controller.play(trackId, { ...options, fromBeginning: true })
		if (this.#radio.enabled) {
			void this.#refillRadio(trackId)
		}
	}

	/** Refills the queue before its visible tail runs dry. */
	#refillRadio = async (trackId: number): Promise<void> => {
		try {
			const track =
				this.#externalTracks.get(trackId) ?? (await getLibraryValue('tracks', trackId))
			const song = track && toDiscoverySong(track)
			if (song) {
				await this.#radio.prefetch(song)
			}
		} catch (error) {
			// The current song keeps playing without recommendations.
			console.warn('Failed to load radio recommendations', error)
		}
	}

	playNext = (): void => {
		this.#beginEntryPlayback(this.#queue.advance(true))
	}

	playPrev = (): void => {
		// Past the restart threshold "previous" means restarting the current track.
		if (this.currentTime > 3) {
			this.#beginEntryPlayback(this.#queue.current)

			return
		}

		this.#beginEntryPlayback(this.#queue.stepBack(true))
	}

	/**
	 * Replaces the source queue and starts its selected row. An empty list is a
	 * no-op, preserving the current queue and audio.
	 */
	playFrom = (start: number | 'shuffle', list: readonly number[], origin?: QueueOrigin): void => {
		if (list.length === 0) {
			return
		}

		// An explicit playlist/album/artist selection owns playback until it ends.
		// Do not let an earlier Discovery Radio session append unrelated tracks.
		this.#radio.stop()
		this.#beginEntryPlayback(this.#queue.setSource(list, start, origin))
	}

	playQueueEntry = (entryId: number): void => {
		this.#beginEntryPlayback(this.#queue.playEntry(entryId))
	}

	/** Plays a track id wherever it lives: jumps in the source queue, else starts fresh. */
	playTrackId = (id: number): void => {
		this.#beginEntryPlayback(this.#queue.playTrackId(id))
	}

	/** Streams a song and continues with similar ones once the queue is empty. */
	playDiscoverySong = (song: DiscoverySong): void => {
		if (!navigator.onLine) {
			return
		}

		this.#radio.start(song)
		this.#streamSong(song)
	}

	/** Queues a streamed song, it is not saved to the library. */
	queueDiscoverySong = (song: DiscoverySong, position: 'next' | 'last'): void => {
		this.#queue.enqueue(this.#externalTracks.register([song]), position)
	}

	#streamSong = (song: DiscoverySong): void => {
		this.#beginEntryPlayback(this.#queue.setSource(this.#externalTracks.register([song]), 0))
	}

	#playNextRadioSong = async (current: DiscoverySong): Promise<void> => {
		const next = await this.#radio.findNext(current)
		if (next === 'stale') {
			return
		}

		// Something might have been queued during the search.
		const queued = this.#queue.advance(false)
		if (queued) {
			this.#beginEntryPlayback(queued)
		} else if (next) {
			this.#streamSong(next)
		} else {
			this.pause()
		}
	}

	togglePlay = (): void => {
		if (this.playing) {
			this.pause()
		} else {
			this.play()
		}
	}

	toggleRepeat = (): void => {
		let { repeat } = this

		if (repeat === 'none') {
			repeat = 'all'
		} else if (repeat === 'all') {
			repeat = 'one'
		} else {
			repeat = 'none'
		}

		this.repeat = repeat
	}

	#handleError = (reason: FileLoadFailReason): void => {
		const name = truncate(this.activeTrack?.name ?? m.unknown(), 30)
		const errorMap = {
			'not-found': m.playerAudioErrorNotFound,
			'permission-denied': m.playerAudioErrorPermissionDenied,
			error: m.playerAudioErrorLoadError,
		} as const

		snackbar({
			id: 'failed-to-load-audio',
			message: errorMap[reason]({ name }),
			duration: 10_000,
		})
	}

	#setupPlayHistoryUpdateEffect(): void {
		$effect(() => {
			const currentTime = this.currentTime
			const duration = this.duration
			untrack(() => this.#history.update(currentTime, duration))
		})
	}

	#pauseStreamsWhenOffline(): () => void {
		const handleOffline = () => {
			if (this.#activeExternalTrack) {
				this.pause()
			}
		}
		window.addEventListener('offline', handleOffline)

		return () => window.removeEventListener('offline', handleOffline)
	}

	dispose(): void {
		this.#discordPresence.dispose()
		this.#removeDatabaseListener()
		this.#removeOfflineListener()
		this.#ms.dispose()
		this.#controller.abort()
		this.#graph.dispose()
	}
}
