import { SvelteMap } from 'svelte/reactivity'
import { AudioGraph } from '#lib/audio/audio-graph.svelte.ts'
import { PlaybackController, type TrackLoader } from '#lib/audio/playback-controller.svelte.ts'
import { onDatabaseChange } from '#lib/db/events.ts'
import { isDesktopApp, resolveInnerTubeMetadata, searchInnerTube } from '#lib/discovery/innertube.ts'
import {
	clearDiscordPresence,
	isDiscordPresenceEnabled,
	updateDiscordPresence,
} from '#lib/discovery/discord-presence.ts'
import {
	createManagedArtwork,
	getTrackManagedArtworkSource,
} from '#lib/helpers/create-managed-artwork.svelte.ts'
import { type FileLoadFailReason, resolveTrackFile } from '#lib/helpers/file-resolver.ts'
import { LEGACY_NO_NATIVE_DIRECTORY, type Track } from '#lib/library/types.ts'
import { persist } from '#lib/helpers/persist.svelte.ts'
import { clamp } from '#lib/helpers/utils/clamp.ts'
import { debounce } from '#lib/helpers/utils/debounce.ts'
import { truncate } from '#lib/helpers/utils/text.ts'
import { isMobile, isSafari } from '#lib/helpers/utils/ua.ts'
import { getLibraryValue } from '#lib/library/get/value.ts'
import { createTrackQuery } from '#lib/library/get/value-queries.ts'
import { EqualizerStore } from '#lib/stores/player/equalizer.svelte.ts'
import { MediaSessionController } from './media-session.svelte.ts'
import { PlayHistoryTracker } from './play-history-tracker.ts'
import { type QueueEntry, type QueueOrigin, QueueStore, type QueueView } from './queue.svelte.ts'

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
	#removeDatabaseListener: (() => void) | undefined
	#removeOfflineListener: (() => void) | undefined
	#removeDiscordSettingListener: (() => void) | undefined
	#disposed = false
	readonly #discordArtworkByTrack = new Map<number, string>()
	readonly #discordArtworkLookupAttempted = new Set<number>()
	readonly #externalTracks = new SvelteMap<
		number,
		Track & { streamUrl?: string; youtubeVideoId?: string; artworkUrl: string }
	>()
	#radioEnabled = false
	#radioGeneration = 0
	#radioSeenVideoIds = new Set<string>()
	#rememberRadioVideoId(videoId: string): void {
		this.#radioSeenVideoIds.add(videoId)
		while (this.#radioSeenVideoIds.size > 250) {
			const oldest = this.#radioSeenVideoIds.values().next().value
			if (oldest === undefined) break
			this.#radioSeenVideoIds.delete(oldest)
		}
	}

	/** Ids of upcoming rows that radio added, as opposed to the user. */
	#radioQueuedIds = new Set<number>()

	/** Drops the previous radio session's upcoming rows. User-queued rows stay. */
	#removeRadioRows(): void {
		const entryIds: number[] = []
		for (let i = 0; i < this.#queue.count('manual'); i++) {
			const item = this.#queue.itemAt('manual', i)
			if (item && this.#radioQueuedIds.has(item.trackId)) entryIds.push(item.entryId)
		}
		this.#queue.removeEntries(entryIds)
		this.#radioQueuedIds.clear()
	}

	#retainOnlyExternalTrack(id: number): void {
		// Keep the new track and everything still waiting in the manual queue.
		// Deleting a queued track's metadata leaves a row that cannot load.
		const keep = new Set([id])
		for (let i = 0; i < this.#queue.count('manual'); i++) {
			const item = this.#queue.itemAt('manual', i)
			if (item) keep.add(item.trackId)
		}
		for (const existingId of this.#externalTracks.keys()) {
			if (!keep.has(existingId)) this.#externalTracks.delete(existingId)
		}
	}
	#nextExternalTrackId = -1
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
	readonly activeTrack = $derived.by(() => {
		const currentTrackId = this.#queue.current?.trackId
		if (currentTrackId !== undefined && currentTrackId < 0) {
			const externalTrack = this.#externalTracks.get(currentTrackId)
			if (externalTrack) return externalTrack
		}
		const track = this.#activeTrackQuery.value
		return track?.id === currentTrackId ? track : undefined
	})

	readonly #artwork = createManagedArtwork(() =>
		getTrackManagedArtworkSource(this.activeTrack, 'full'),
	)
	readonly artworkSrc = $derived.by(() => {
		const currentTrackId = this.#queue.current?.trackId
		const externalTrack =
			currentTrackId !== undefined && currentTrackId < 0
				? this.#externalTracks.get(currentTrackId)
				: undefined
		return externalTrack ? externalTrack.artworkUrl : this.#artwork()
	})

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
		this.#setupQueueDatabaseListener()
		this.#setupOfflinePlaybackGuard()

		this.#setupPreloadEffect()
		this.#setupVolumeEffect()
		this.#setupPlaybackRateEffect()
		this.#setupPlayHistoryUpdateEffect()
		this.#setupDiscordPresenceEffect()
	}

	async #restoreLastTrack(): Promise<void> {
		const trackId = this.lastTrackId
		if (trackId === null || trackId <= 0) return

		try {
			const track = await getLibraryValue('tracks', trackId)
			if (!track) {
				if (this.lastTrackId === trackId) this.lastTrackId = null
				return
			}
			if (this.lastTrackId !== trackId || this.#queue.current !== null) return
			this.#queue.setSource([trackId], 0)
		} catch {
			if (this.lastTrackId === trackId) this.lastTrackId = null
		}
	}

	#setupQueueDatabaseListener(): void {
		this.#removeDatabaseListener = onDatabaseChange((changes) => {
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

	#loadYouTubeAudio = async (videoId: string, fallbackDuration: number) => {
		if (typeof navigator !== 'undefined' && !navigator.onLine) return { status: 'error' as const }

		// Use the embedded YouTube player for streaming. Direct adaptive audio URLs
		// are not consistently playable inside WebViews and can fail after metadata
		// loads, leaving no reliable recovery path.
		return { status: 'youtube' as const, videoId, duration: fallbackDuration }
	}

	#createPlaybackController() {
		const trackLoader: TrackLoader = async (trackId, reason) => {
			const externalTrack = trackId < 0 ? this.#externalTracks.get(trackId) : undefined
			if (externalTrack) {
				if (externalTrack.youtubeVideoId) {
					return this.#loadYouTubeAudio(externalTrack.youtubeVideoId, externalTrack.duration / 1000)
				}
				if (externalTrack.streamUrl) {
					if (typeof navigator !== 'undefined' && !navigator.onLine) return { status: 'error' }
					return {
						status: 'stream',
						url: externalTrack.streamUrl,
						codec: 'mp4a',
						duration: externalTrack.duration / 1000,
					}
				}
				return { status: 'error' }
			}
			const track = await getLibraryValue('tracks', trackId)
			const discoveryVideoId = track.uuid.startsWith('discovery:youtube:')
				? track.uuid.slice('discovery:youtube:'.length)
				: undefined
			if (discoveryVideoId && track.file instanceof Blob && track.file.size === 0) {
				return this.#loadYouTubeAudio(discoveryVideoId, track.duration)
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
				if (graphInitialized) this.#graph.setVolume(muted ? 0 : volume)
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

	/** Resolve transient streamed tracks for queue rows without touching IndexedDB. */
	getExternalTrack = (id: number) => this.#externalTracks.get(id)

	#currentExternalTrack = () => {
		const currentId = this.#queue.current?.trackId
		return currentId !== undefined && currentId < 0
			? this.#externalTracks.get(currentId)
			: undefined
	}

	#registerExternalYouTubeTrack = (track: {
		videoId: string
		name: string
		artist: string
		album: string
		artwork: string
		duration: number
		genre: string
		year?: string
	}, retainOnly = true): number => {
		const id = this.#nextExternalTrackId--
		const external = {
			id,
			name: track.name,
			album: track.album,
			artists: [track.artist],
			year: track.year ?? '',
			duration: Math.max(0, track.duration * 1000),
			genre: [track.genre],
			trackNo: 0,
			trackOf: 0,
			discNo: 0,
			discOf: 0,
			uuid: `youtube:${track.videoId}`,
			file: new File([], `${track.name}.mp3`),
			scannedAt: Date.now(),
			fileName: `${track.name}.mp3`,
			directory: LEGACY_NO_NATIVE_DIRECTORY,
			format: { codec: 'YouTube' },
			metadataVersion: 2,
			youtubeVideoId: track.videoId,
			artworkUrl: track.artwork,
		} as unknown as Track & { youtubeVideoId: string; artworkUrl: string }
		this.#externalTracks.set(id, external)
		if (retainOnly) this.#retainOnlyExternalTrack(id)
		while (this.#externalTracks.size > 250) {
			const oldestId = this.#externalTracks.keys().next().value
			if (oldestId === undefined) break
			this.#externalTracks.delete(oldestId)
		}
		return id
	}

	#handleTrackEnded = () => {
		this.#history.complete()

		const currentExternal = this.#currentExternalTrack()
		const active = this.activeTrack
		const videoId = currentExternal?.youtubeVideoId ?? (active?.uuid?.startsWith('discovery:youtube:')
			? active.uuid.slice('discovery:youtube:'.length)
			: undefined)
		const radioTrack = currentExternal ?? (active && videoId
			? { ...active, youtubeVideoId: videoId, artworkUrl: active.artworkUrl ?? '' }
			: undefined)
		const plan = this.#trackEndPlan
		if (
			plan.action === 'advance' &&
			plan.nextTrackId === null &&
			this.#radioEnabled &&
			this.#queue.count('manual') === 0 &&
			this.#queue.count('source') === 0 &&
			radioTrack?.youtubeVideoId
		) {
			void this.#playRadioNext(radioTrack)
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
		const currentExternal = this.#currentExternalTrack()
		if (
			(currentExternal?.youtubeVideoId || currentExternal?.streamUrl) &&
			typeof navigator !== 'undefined' &&
			!navigator.onLine
		)
			return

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
		this.#publishDiscordPresence(this.activeTrack, this.playing, time, this.duration)
	}

	/**
	 * Starts a fresh playback/history session for a selected row. Null is a queue
	 * navigation no-op, so the existing session remains untouched.
	 */
	#beginEntryPlayback = (entry: QueueEntry | null, options: { gapless?: boolean } = {}): void => {
		if (entry !== null) {
			this.lastTrackId = entry.trackId > 0 ? entry.trackId : null
			const external = entry.trackId < 0 ? this.#externalTracks.get(entry.trackId) : undefined
			if (external) {
				this.#history.begin(entry.trackId, {
					name: external.name,
					artist: external.artists.join(', '),
					album: external.album,
					artworkUrl: external.artworkUrl,
					duration: external.duration,
					source: external.youtubeVideoId ? 'youtube' : 'stream',
					...(external.youtubeVideoId ? { youtubeVideoId: external.youtubeVideoId } : {}),
				})
			} else {
				this.#history.begin(entry.trackId)
			}
			void this.#controller.play(entry.trackId, { ...options, fromBeginning: true })
			if (external?.youtubeVideoId && this.#radioEnabled) {
				void this.#prefetchRadioQueue(external)
			} else if (this.#radioEnabled && entry.trackId > 0 && this.#queue.count('manual') <= 2) {
				// Refill the radio queue before its visible tail runs dry.
				void Promise.resolve(getLibraryValue('tracks', entry.trackId)).then((track) => {
					const videoId = track.uuid.startsWith('discovery:youtube:')
						? track.uuid.slice('discovery:youtube:'.length)
						: undefined
					if (videoId) void this.#prefetchRadioQueue({ ...track, youtubeVideoId: videoId })
				}).catch(() => {})
			}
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

		this.#beginEntryPlayback(this.#queue.setSource(list, start, origin))
	}

	playQueueEntry = (entryId: number): void => {
		this.#beginEntryPlayback(this.#queue.playEntry(entryId))
	}

	/** Plays a track id wherever it lives: jumps in the source queue, else starts fresh. */
	playTrackId = (id: number): void => {
		this.#beginEntryPlayback(this.#queue.playTrackId(id))
	}

	playYouTubeTrack = (
		track: {
			videoId: string
			name: string
			artist: string
			album: string
			artwork: string
			duration: number
			genre: string
			year?: string
		},
		options: { continueRadio?: boolean } = {},
	): void => {
		if (typeof navigator !== 'undefined' && !navigator.onLine) return
		if (!options.continueRadio) {
			this.#radioGeneration += 1
			this.#radioSeenVideoIds.clear()
			this.#radioEnabled = true
			this.#removeRadioRows()
		}
		this.#rememberRadioVideoId(track.videoId)
		const id = this.#registerExternalYouTubeTrack(track)
		this.lastTrackId = null
		this.#beginEntryPlayback(this.#queue.setSource([id], 0))
	}

	playYouTubeQueue = async (
		tracks: readonly {
			videoId: string
			name: string
			artist: string
			album: string
			artwork: string
			duration: number
			genre: string
			year?: string
		}[],
		startIndex = 0,
	): Promise<void> => {
		if (typeof navigator !== 'undefined' && !navigator.onLine) return
		if (tracks.length === 0) return
		this.#radioGeneration += 1
		this.#radioSeenVideoIds.clear()
		this.#radioEnabled = true
		this.#removeRadioRows()
		for (const track of tracks) {
			this.#rememberRadioVideoId(track.videoId)
		}
		// Keep Discovery queue rows transient: they stream on demand and must never
		// be persisted as library downloads just because they are queued.
		const ids = tracks.map((track) => this.#registerExternalYouTubeTrack(track, false))
		const clampedIndex = Math.max(0, Math.min(startIndex, ids.length - 1))
		this.lastTrackId = null
		this.#beginEntryPlayback(this.#queue.setSource(ids, clampedIndex))
	}

	queueYouTubeTrack = async (
		track: {
			videoId: string
			name: string
			artist: string
			album: string
			artwork: string
			duration: number
			genre: string
			year?: string
		},
		position: 'next' | 'end' = 'end',
	): Promise<void> => {
		if (typeof navigator !== 'undefined' && !navigator.onLine) return
		// Queue-only Discovery entries are transient stream tracks, not library items.
		const id = this.#registerExternalYouTubeTrack(track, false)
		this.#queue.enqueue([id], position === 'next' ? 'next' : 'last')
	}

	playExternalTrack = (track: {
		name: string
		artist: string
		album: string
		artwork: string
		duration: number
		genre: string
		streamUrl: string
	}): void => {
		if (typeof navigator !== 'undefined' && !navigator.onLine) return
		this.#radioEnabled = false
		this.#radioGeneration += 1
		this.#radioSeenVideoIds.clear()
		this.#removeRadioRows()
		const id = this.#nextExternalTrackId--
		const external = {
			id,
			name: track.name,
			album: track.album,
			artists: [track.artist],
			year: '',
			duration: Math.max(0, track.duration * 1000),
			genre: [track.genre],
			trackNo: 0,
			trackOf: 0,
			discNo: 0,
			discOf: 0,
			uuid: `stream:${id}`,
			file: new File([], `${track.name}.m4a`),
			scannedAt: Date.now(),
			fileName: `${track.name}.m4a`,
			directory: LEGACY_NO_NATIVE_DIRECTORY,
			format: { codec: 'M4A' },
			metadataVersion: 2,
			streamUrl: track.streamUrl,
			artworkUrl: track.artwork,
		} as unknown as Track & { streamUrl: string; artworkUrl: string }
		this.#externalTracks.set(id, external)
		this.#retainOnlyExternalTrack(id)
		this.lastTrackId = null
		this.#beginEntryPlayback(this.#queue.setSource([id], 0))
	}


	#radioPrefetchGeneration: number | null = null

	/**
	 * Populate the visible upcoming queue while a Discovery radio track is
	 * playing. These are metadata-only library entries: audio is still streamed
	 * when each row starts, never downloaded in the background.
	 */
	#prefetchRadioQueue = async (current: Track & { youtubeVideoId?: string }): Promise<void> => {
		const generation = this.#radioGeneration
		const currentVideoId = current.youtubeVideoId
		if (
			!this.#radioEnabled ||
			!currentVideoId ||
			this.#radioPrefetchGeneration === generation ||
			this.#queue.count('manual') > 2 ||
			this.#queue.count('source') > 0
		) return

		this.#radioPrefetchGeneration = generation
		const artist = current.artists?.filter(Boolean).join(', ') || 'Music'
		const genre = current.genre?.filter(Boolean)[0] || ''
		const title = current.name || ''
		const queries = [
			[artist, genre, 'songs'].filter(Boolean).join(' '),
			['songs like', title, artist].filter(Boolean).join(' '),
			[genre, 'popular songs'].filter(Boolean).join(' '),
		].filter((query, index, all) => query.trim() && all.indexOf(query) === index)

		try {
			const results = await Promise.allSettled(queries.map(query => searchInnerTube(query)))
			if (generation !== this.#radioGeneration) return
			const candidates = new Map<string, Awaited<ReturnType<typeof searchInnerTube>>[number]>()
			for (const result of results) {
				if (result.status !== 'fulfilled') continue
				for (const candidate of result.value) {
					if (!candidate.videoId || !candidate.title || this.#radioSeenVideoIds.has(candidate.videoId)) continue
					if (candidate.videoId === currentVideoId) continue
					candidates.set(candidate.videoId, candidate)
					if (candidates.size >= 5) break
				}
				if (candidates.size >= 5) break
			}
			if (candidates.size === 0 || generation !== this.#radioGeneration) return

			const selected = [...candidates.values()]
			// Radio recommendations also remain transient and stream only on playback.
			const ids = selected.map(candidate => this.#registerExternalYouTubeTrack({
				videoId: candidate.videoId,
				name: candidate.title,
				artist: candidate.artist || 'Unknown artist',
				album: candidate.album || 'Single',
				artwork: candidate.thumbnail || '',
				duration: candidate.duration.split(':').reduce((total, part) => total * 60 + Number(part || 0), 0),
				genre: candidate.genre || genre || 'Music',
				year: candidate.year,
			}, false))
			if (generation !== this.#radioGeneration || this.#queue.count('manual') > 2) return
			for (const candidate of selected) this.#rememberRadioVideoId(candidate.videoId)
			for (const id of ids) this.#radioQueuedIds.add(id)
			this.#queue.enqueue(ids, 'last')
		} catch {
			// Keep the current stream playing if recommendations are unavailable.
		} finally {
			if (this.#radioPrefetchGeneration === generation) this.#radioPrefetchGeneration = null
		}
	}

	#playRadioNext = async (current: Track & { youtubeVideoId?: string; artworkUrl: string }): Promise<void> => {
		const generation = this.#radioGeneration
		const currentVideoId = current.youtubeVideoId
		if (!currentVideoId) {
			this.pause()
			return
		}

		const artist = current.artists?.filter(Boolean).join(', ') || 'Music'
		const genre = current.genre?.filter(Boolean)[0] || ''
		const title = current.name || ''
		const queries = [
			[artist, genre, 'songs'].filter(Boolean).join(' '),
			['songs like', title, artist].filter(Boolean).join(' '),
			[genre, 'popular songs'].filter(Boolean).join(' '),
		].filter((query, index, all) => query.trim() && all.indexOf(query) === index)

		try {
			// One failed recommendation query must not kill the entire radio queue.
			const settledResults = await Promise.allSettled(
				queries.map((query) => searchInnerTube(query)),
			)
			if (generation !== this.#radioGeneration) return
			if (this.#queue.count('manual') > 0 || this.#queue.count('source') > 0) {
				this.#beginEntryPlayback(this.#queue.advance(false))
				return
			}
			const resultSets = settledResults.flatMap((result) =>
				result.status === 'fulfilled' ? [result.value] : [],
			)
			if (resultSets.length === 0) {
				this.pause()
				return
			}

			const candidates = new Map<string, { videoId: string; title: string; artist: string; album: string; thumbnail: string; duration: string; genre?: string; year?: string; score: number }>()
			for (const [queryIndex, results] of resultSets.entries()) {
				for (const [rank, candidate] of results.entries()) {
					if (!candidate.videoId || !candidate.title) continue
					if (this.#radioSeenVideoIds.has(candidate.videoId) || candidate.videoId === currentVideoId) continue
					const normalizedTitle = candidate.title.toLowerCase().replace(/[^a-z0-9]/g, '')
					const normalizedCurrentTitle = title.toLowerCase().replace(/[^a-z0-9]/g, '')
					const normalizedArtist = candidate.artist.toLowerCase().replace(/[^a-z0-9]/g, '')
					const normalizedCurrentArtist = artist.toLowerCase().replace(/[^a-z0-9]/g, '')
					if (normalizedTitle === normalizedCurrentTitle && normalizedArtist === normalizedCurrentArtist) continue

					const sameArtist = normalizedArtist === normalizedCurrentArtist
					const sameGenre = Boolean(genre && candidate.genre?.toLowerCase().includes(genre.toLowerCase()))
					const durationSeconds = candidate.duration.split(':').reduce((total, part) => total * 60 + Number(part || 0), 0)
					const reasonableDuration = durationSeconds >= 75 && durationSeconds <= 600
					// Blend query relevance, genre affinity, artist variety, and track length.
					// The rank bonus is deliberately small so one search endpoint cannot dominate.
					const score =
						(queryIndex === 0 ? 0.12 : queryIndex === 1 ? 0.2 : 0.08) +
						(sameGenre ? 0.34 : genre ? 0 : 0.12) +
						(sameArtist ? 0.08 : 0.22) +
						(reasonableDuration ? 0.12 : 0) +
						Math.max(0, 0.08 - rank * 0.008)
					const existing = candidates.get(candidate.videoId)
					if (!existing || score > existing.score) candidates.set(candidate.videoId, { ...candidate, score })
				}
			}

			const ranked = [...candidates.values()].sort((a, b) => b.score - a.score)
			// Keep the strongest matches, then add a little variety instead of
			// repeatedly choosing the exact same highest-ranked search result.
			const shortlist = ranked.slice(0, 5)
			const totalWeight = shortlist.reduce(
				(total, candidate, index) => total + Math.max(0.05, candidate.score) / (1 + index * 0.2),
				0,
			)
			let roll = Math.random() * totalWeight
			const next = shortlist.find((candidate, index) => {
				roll -= Math.max(0.05, candidate.score) / (1 + index * 0.2)
				return roll <= 0
			}) ?? shortlist[0]
			if (!next || generation !== this.#radioGeneration) {
				this.pause()
				return
			}

			this.#rememberRadioVideoId(next.videoId)
			this.playYouTubeTrack({
				videoId: next.videoId,
				name: next.title,
				artist: next.artist || 'Unknown artist',
				album: next.album || 'Single',
				artwork: next.thumbnail || '',
				duration: next.duration.split(':').reduce((total, part) => total * 60 + Number(part || 0), 0),
				genre: next.genre || genre || 'Music',
				year: next.year,
			}, { continueRadio: true })
		} catch {
			if (generation === this.#radioGeneration) this.pause()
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
		const name = truncate(this.activeTrack?.name ?? 'Unknown', 30)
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

	#setupOfflinePlaybackGuard(): void {
		if (typeof window === 'undefined') return
		const handleOffline = () => {
			const currentExternal = this.#currentExternalTrack()
			if (currentExternal?.youtubeVideoId || currentExternal?.streamUrl) {
				this.pause()
			}
		}
		window.addEventListener('offline', handleOffline)
		this.#removeOfflineListener = () => window.removeEventListener('offline', handleOffline)
	}

	#publishDiscordPresence(
		track: Track | undefined | null,
		playing: boolean,
		positionSeconds: number,
		durationSeconds: number,
	): void {
		if (!isDesktopApp()) return
		if (this.#disposed || !isDiscordPresenceEnabled() || !track) {
			try {
				void clearDiscordPresence().catch(() => {})
			} catch {
				// The player can be disposed while the desktop bridge is shutting down.
			}
			return
		}

		const externalTrack = track.id < 0 ? this.#externalTracks.get(track.id) : undefined
		const candidateArtworkUrl = externalTrack?.artworkUrl || track.artworkUrl
		const isVideoThumbnail = (url: string): boolean => {
			try {
				const host = new URL(url).hostname.toLowerCase()
				return (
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
				)
			} catch {
				return true
			}
		}
		// Discord must receive the album cover, not a YouTube video frame.
		// Keep a valid cover for this track across frequent position updates.
		if (candidateArtworkUrl?.startsWith('https://') && !isVideoThumbnail(candidateArtworkUrl)) {
			this.#discordArtworkByTrack.set(track.id, candidateArtworkUrl)
			while (this.#discordArtworkByTrack.size > 100) {
				const oldestTrackId = this.#discordArtworkByTrack.keys().next().value
				if (oldestTrackId === undefined) break
				this.#discordArtworkByTrack.delete(oldestTrackId)
			}
		}

		let artworkUrl = this.#discordArtworkByTrack.get(track.id)
		const videoId = externalTrack?.youtubeVideoId ??
			(track.uuid.startsWith('discovery:youtube:') ? track.uuid.slice('discovery:youtube:'.length) : undefined)
		if (!artworkUrl && videoId && !this.#discordArtworkLookupAttempted.has(track.id)) {
			this.#discordArtworkLookupAttempted.add(track.id)
			while (this.#discordArtworkLookupAttempted.size > 100) {
				const oldestTrackId = this.#discordArtworkLookupAttempted.values().next().value
				if (oldestTrackId === undefined) break
				this.#discordArtworkLookupAttempted.delete(oldestTrackId)
			}
			void resolveInnerTubeMetadata(videoId, track.name, track.artists?.filter(Boolean).join(', ') || '')
				.then((metadata) => {
					const albumCover = metadata.thumbnail
					if (albumCover?.startsWith('https://') && albumCover.includes('mzstatic.com')) {
						this.#discordArtworkByTrack.set(track.id, albumCover)
						if (!this.#disposed && this.activeTrack?.id === track.id) {
							this.#publishDiscordPresence(this.activeTrack, this.playing, this.currentTime, this.duration)
						}
					}
				})
				.catch(() => {})
		}
		void updateDiscordPresence({
			title: track.name || 'Unknown title',
			artist: track.artists?.filter(Boolean).join(', ') || 'Unknown artist',
			album: track.album || undefined,
			// Saved Discovery tracks retain their public YouTube/iTunes cover URL in IndexedDB.
			// This remains available even when the audio itself is played fully offline.
			artworkUrl,
			durationSeconds: durationSeconds || track.duration / 1000,
			positionSeconds: Math.max(0, positionSeconds),
			playing,
		}).catch(() => {})
	}

	#setupDiscordPresenceEffect(): void {
		if (typeof window !== 'undefined') {
			const handleSettingChange = () => {
				this.#publishDiscordPresence(this.activeTrack, this.playing, this.currentTime, this.duration)
			}
			window.addEventListener('adi-discord-presence-setting-change', handleSettingChange)
			this.#removeDiscordSettingListener = () =>
				window.removeEventListener('adi-discord-presence-setting-change', handleSettingChange)
		}

		$effect(() => {
			const track = this.activeTrack
			const playing = this.playing
			const duration = this.duration
			untrack(() => this.#publishDiscordPresence(track, playing, this.currentTime, duration))
		})
	}

	dispose(): void {
		this.#disposed = true
		this.#publishDiscordPresence(null, false, 0, 0)
		this.#removeDatabaseListener?.()
		this.#removeOfflineListener?.()
		this.#removeDiscordSettingListener?.()
		this.#ms.dispose()
		this.#controller.abort()
		this.#graph.dispose()
	}
}
