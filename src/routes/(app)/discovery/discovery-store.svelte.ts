import { onDatabaseChange } from '#lib/db/events.ts'
import {
	type InnerTubeEntitySearchKind,
	type InnerTubeSearchEntity,
	searchInnerTube,
	searchInnerTubeEntities,
} from '#lib/discovery/innertube.ts'
import {
	cacheSearchResults,
	getCachedSearchResults,
	mapInnerTubeSong,
} from '#lib/discovery/metadata-cache.ts'
import { importYouTubeMusicPlaylist } from '#lib/discovery/playlist-import.ts'
import { isAppleArtworkUrl, resolveSongMetadata } from '#lib/discovery/resolve-metadata.ts'
import {
	type DiscoveryTrackLibraryState,
	getDiscoveryTrackStates,
	getSavedDiscoveryTracks,
	saveDiscoverySong,
} from '#lib/discovery/save-track.ts'
import {
	type DiscoverySong,
	hasIncompleteMetadata,
	normalizeSongArtist,
	normalizeSongTitle,
	songFromSavedTrack,
} from '#lib/discovery/song.ts'
import { toggleFavoriteTrack } from '#lib/library/playlists-actions.ts'
import { getYouTubeVideoId } from '#lib/stores/player/external-tracks.ts'
import type { PlayerStore } from '#lib/stores/player/player.svelte.ts'
import {
	DEFAULT_CATEGORY,
	type DiscoveryCategoryId,
	getCategoryQuery,
	isDiscoveryCategoryId,
} from './categories.ts'

export type DiscoveryTab = 'discover' | 'saved'
export type DiscoverySearchKind = 'songs' | InnerTubeEntitySearchKind

const SESSION_KEY = 'adi-discovery.session.v1'
const MAX_RESULTS = 20
const MAX_ENRICHED_SONGS = 6
const TITLE_ARTIST_SEPARATOR = ' - '

interface DiscoverySession {
	query?: string
	activeCategory?: string
	activeTab?: DiscoveryTab
	searchKind?: DiscoverySearchKind
	scrollY?: number
}

const readSession = (): DiscoverySession => {
	try {
		return JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? '{}') as DiscoverySession
	} catch {
		return {}
	}
}

/** A `title - artist` query asks for one song, so only its exact matches are kept. */
const narrowToExactMatches = (query: string, songs: DiscoverySong[]): DiscoverySong[] => {
	const separator = query.lastIndexOf(TITLE_ARTIST_SEPARATOR)
	if (separator < 0) {
		return songs
	}

	const title = normalizeSongTitle(query.slice(0, separator))
	const artist = normalizeSongArtist(query.slice(separator + TITLE_ARTIST_SEPARATOR.length))
	const matches = songs.filter(
		(song) =>
			normalizeSongTitle(song.title) === title && normalizeSongArtist(song.artist) === artist,
	)

	return matches.length > 0 ? matches : songs
}

const errorMessage = (error: unknown, fallback: string): string => {
	console.warn(fallback, error)

	// Native commands reject with plain strings.
	return typeof error === 'string' && error ? error : fallback
}

export class DiscoveryStore {
	readonly #player: PlayerStore

	activeTab: DiscoveryTab = $state('discover')
	searchKind: DiscoverySearchKind = $state('songs')
	/** Null while showing the results of a search. */
	category: DiscoveryCategoryId | null = $state(DEFAULT_CATEGORY)
	query = $state('')
	error = $state('')
	isOnline = $state(navigator.onLine)

	#results: DiscoverySong[] = $state.raw([])
	#entities: InnerTubeSearchEntity[] = $state.raw([])
	#saved: DiscoverySong[] = $state.raw([])
	#libraryStates: ReadonlyMap<string, DiscoveryTrackLibraryState> = $state.raw(new Map())
	#busyIds: ReadonlySet<string> = $state.raw(new Set())
	#busyPlaylistIds: ReadonlySet<string> = $state.raw(new Set())
	#enrichingIds: ReadonlySet<string> = $state.raw(new Set())
	#isSearching = $state(false)
	#isSearchingEntities = $state(false)
	#isLoadingSaved = $state(false)

	/** Changes with every search, results of an older one are discarded. */
	#searchId = 0
	#playbackId = 0

	readonly songs = $derived(this.activeTab === 'saved' ? this.#saved : this.#results)
	readonly entities = $derived(this.#entities)
	readonly savedCount = $derived(this.#saved.length)
	readonly isLoading = $derived(
		this.activeTab === 'saved'
			? this.#isLoadingSaved
			: this.searchKind === 'songs'
				? this.#isSearching
				: this.#isSearchingEntities,
	)

	get #activeVideoId(): string | undefined {
		const { activeTrack } = this.#player

		return activeTrack && getYouTubeVideoId(activeTrack)
	}

	constructor(player: PlayerStore) {
		this.#player = player
	}

	getLibraryState = (song: DiscoverySong) => this.#libraryStates.get(song.videoId)
	isActive = (song: DiscoverySong): boolean => this.#activeVideoId === song.videoId
	isPlaying = (song: DiscoverySong): boolean => this.isActive(song) && this.#player.playing
	isBusy = (song: DiscoverySong): boolean => this.#busyIds.has(song.videoId)
	isEnriching = (song: DiscoverySong): boolean => this.#enrichingIds.has(song.videoId)

	/** Restores the previous visit and keeps the lists current until the returned cleanup runs. */
	mount(): () => void {
		const session = readSession()
		this.query = session.query ?? ''
		this.activeTab = session.activeTab === 'saved' ? 'saved' : 'discover'
		this.searchKind =
			session.searchKind === 'artists' ||
			session.searchKind === 'albums' ||
			session.searchKind === 'playlists'
				? session.searchKind
				: 'songs'
		if (this.query) {
			this.category = null
		} else if (isDiscoveryCategoryId(session.activeCategory)) {
			this.category = session.activeCategory
		}

		window.addEventListener('online', this.#handleOnline)
		window.addEventListener('offline', this.#handleOffline)
		const unsubscribe = onDatabaseChange((changes) => {
			if (
				changes.some(
					({ storeName }) => storeName === 'tracks' || storeName === 'playlistEntries',
				)
			) {
				void this.#loadSaved()
				void this.#refreshLibraryStates()
			}
		})

		void this.#loadSaved()
		if (this.isOnline) {
			if (this.activeTab === 'discover') {
				void this.#loadSearch()
			}
			const top = Math.max(0, session.scrollY ?? 0)
			requestAnimationFrame(() => window.scrollTo({ top, behavior: 'instant' }))
		} else {
			this.activeTab = 'saved'
		}

		return () => {
			this.#searchId += 1
			this.#playbackId += 1
			this.#saveSession()
			window.removeEventListener('online', this.#handleOnline)
			window.removeEventListener('offline', this.#handleOffline)
			unsubscribe()
		}
	}

	search = (term: string): void => {
		const query = term.trim()
		if (!query) {
			return
		}

		this.activeTab = 'discover'
		this.category = null
		this.query = query
		void this.#loadSearch()
	}

	selectSearchKind = (kind: DiscoverySearchKind): void => {
		this.searchKind = kind
		if (this.query) {
			void this.#loadSearch()
		}
	}

	selectCategory = (category: DiscoveryCategoryId): void => {
		this.activeTab = 'discover'
		this.category = category
		this.query = ''
		this.searchKind = 'songs'
		void this.#load()
	}

	searchRelated = (term: string): void => {
		this.searchKind = 'songs'
		this.search(term)
	}

	isImportingPlaylist = (entity: InnerTubeSearchEntity): boolean =>
		this.#busyPlaylistIds.has(entity.id)

	importPlaylist = async (entity: InnerTubeSearchEntity): Promise<void> => {
		if (this.#busyPlaylistIds.has(entity.id)) {
			return
		}

		this.error = ''
		this.#busyPlaylistIds = new Set([...this.#busyPlaylistIds, entity.id])
		try {
			const imported = await importYouTubeMusicPlaylist(entity.id)
			snackbar({
				id: `discovery-import-${entity.id}`,
				message: m.discoveryPlaylistImportComplete({
					name: imported.name,
					count: imported.importedCount,
				}),
			})
		} catch (error) {
			this.error = errorMessage(error, m.discoveryErrorImportPlaylist())
		} finally {
			this.#busyPlaylistIds = new Set(
				[...this.#busyPlaylistIds].filter((id) => id !== entity.id),
			)
		}
	}

	showSaved = (): void => {
		this.activeTab = 'saved'
		this.error = ''
		void this.#loadSaved()
	}

	refresh = (): void => {
		if (this.query && this.searchKind !== 'songs') {
			void this.#loadEntities()
		} else {
			void this.#load({ force: true })
		}
	}

	play = async (song: DiscoverySong): Promise<void> => {
		this.error = ''
		if (this.isActive(song)) {
			this.#player.togglePlay()

			return
		}

		this.#playbackId += 1
		const playbackId = this.#playbackId
		if (this.#playDownloaded(song)) {
			return
		}

		if (!navigator.onLine) {
			this.error = m.discoveryOfflineMessage()

			return
		}

		const withCover = await this.#withAlbumCover(song)
		if (playbackId === this.#playbackId) {
			this.#player.playDiscoverySong(withCover)
		}
	}

	enqueue = (song: DiscoverySong, position: 'next' | 'last'): void => {
		const state = this.getLibraryState(song)
		if (state?.isDownloaded) {
			this.#player.queue.enqueue([state.trackId], position)
		} else {
			this.#player.queueDiscoverySong(song, position)
		}

		const { title } = song
		snackbar({
			id: `discovery-queue-${song.videoId}`,
			message:
				position === 'next'
					? m.discoveryPlayingNext({ title })
					: m.discoveryAddedToQueue({ title }),
		})
	}

	toggleFavorite = (song: DiscoverySong): Promise<void> =>
		this.#runBusy(song, m.discoveryErrorFavorites(), async () => {
			const wasFavorite = this.getLibraryState(song)?.isFavorite ?? false
			const trackId = await saveDiscoverySong(song)
			if (!(await toggleFavoriteTrack(wasFavorite, trackId))) {
				throw new Error('Favorites were not updated')
			}

			snackbar({
				id: `discovery-fav-${song.videoId}`,
				message: wasFavorite
					? m.discoveryRemovedFromFavorites()
					: m.discoveryAddedToFavorites(),
				controls: {
					label: m.discoveryUndo(),
					action: () => void toggleFavoriteTrack(!wasFavorite, trackId),
				},
			})
		})

	/** Saves the metadata of a song, so that it can be referenced by a playlist. */
	saveForPlaylist = async (song: DiscoverySong): Promise<number | undefined> => {
		let trackId: number | undefined
		await this.#runBusy(song, m.discoveryErrorPlaylist(), async () => {
			trackId = await saveDiscoverySong(song)
		})

		return trackId
	}

	refreshMetadata = async (song: DiscoverySong): Promise<void> => {
		if (this.isEnriching(song)) {
			return
		}

		try {
			await this.#enrich(song)
			snackbar({ id: `meta-${song.videoId}`, message: m.discoveryMetadataRefreshed() })
		} catch (error) {
			this.error = errorMessage(error, m.discoveryErrorMetadata())
		}
	}

	/**
	 * Plays the stored audio, followed by the other downloaded songs of the list. Search results
	 * stream while online instead, because only streams continue with similar songs.
	 */
	#playDownloaded(song: DiscoverySong): boolean {
		const state = this.getLibraryState(song)
		const isStreamPreferred = this.isOnline && this.activeTab === 'discover'
		if (!state?.isDownloaded || isStreamPreferred) {
			return false
		}

		const downloadedIds = this.songs
			.map(this.getLibraryState)
			.filter((other) => other !== undefined)
			.filter((other) => other.isDownloaded)
			.map((other) => other.trackId)
		this.#player.playFrom(downloadedIds.indexOf(state.trackId), downloadedIds)

		return true
	}

	/**
	 * The operating system shows the cover of what is playing, for which a video
	 * thumbnail is a poor fit.
	 */
	async #withAlbumCover(song: DiscoverySong): Promise<DiscoverySong> {
		if (isAppleArtworkUrl(song.artwork)) {
			return song
		}

		try {
			const { song: resolved, appleArtwork } = await resolveSongMetadata(song)
			this.#replaceSong(resolved)

			return appleArtwork ? { ...resolved, artwork: appleArtwork } : resolved
		} catch {
			// Playback matters more than its cover.
			return song
		}
	}

	async #runBusy(
		song: DiscoverySong,
		failureMessage: string,
		action: () => Promise<void>,
	): Promise<void> {
		const { videoId } = song
		if (this.#busyIds.has(videoId)) {
			return
		}

		this.error = ''
		this.#busyIds = new Set([...this.#busyIds, videoId])
		try {
			await action()
			await this.#refreshLibraryStates()
		} catch (error) {
			this.error = errorMessage(error, failureMessage)
		} finally {
			this.#busyIds = new Set([...this.#busyIds].filter((id) => id !== videoId))
		}
	}

	#replaceSong(song: DiscoverySong): void {
		const replace = (songs: DiscoverySong[]) =>
			songs.map((other) => (other.videoId === song.videoId ? song : other))
		this.#results = replace(this.#results)
	}

	async #enrich(song: DiscoverySong): Promise<void> {
		const { videoId } = song
		this.#enrichingIds = new Set([...this.#enrichingIds, videoId])
		try {
			this.#replaceSong((await resolveSongMetadata(song)).song)
		} finally {
			this.#enrichingIds = new Set([...this.#enrichingIds].filter((id) => id !== videoId))
		}
	}

	async #enrichIncomplete(songs: readonly DiscoverySong[], searchId: number): Promise<void> {
		const incomplete = songs
			.filter((song) => !song.metadataResolved && hasIncompleteMetadata(song))
			.slice(0, MAX_ENRICHED_SONGS)
		// One by one, as this is a background task that should not slow down playback.
		for (const song of incomplete) {
			if (searchId !== this.#searchId) {
				return
			}

			try {
				await this.#enrich(song)
			} catch {
				// The song stays usable with what is already known about it.
			}
		}
	}

	async #load({ force = false } = {}): Promise<void> {
		const query = this.query || getCategoryQuery(this.category ?? DEFAULT_CATEGORY)
		this.#searchId += 1
		const searchId = this.#searchId
		this.error = ''
		this.#entities = []
		this.#isSearchingEntities = false
		if (!this.isOnline) {
			this.#isSearching = false

			return
		}

		const cached = getCachedSearchResults(query)
		this.#results = cached ?? []
		void this.#refreshLibraryStates()
		if (cached && !force) {
			this.#isSearching = false
			void this.#enrichIncomplete(cached, searchId)

			return
		}

		this.#isSearching = true
		try {
			const found = (await searchInnerTube(query)).map(mapInnerTubeSong)
			if (searchId !== this.#searchId) {
				return
			}

			const songs = narrowToExactMatches(query, found).slice(0, MAX_RESULTS)
			this.#results = songs
			if (songs.length === 0) {
				this.error = m.discoveryEmptySearch()
			}
			cacheSearchResults(query, songs)
			void this.#refreshLibraryStates()
			void this.#enrichIncomplete(songs, searchId)
		} catch (error) {
			if (searchId === this.#searchId) {
				this.error = errorMessage(error, m.discoveryErrorSearch())
			}
		} finally {
			if (searchId === this.#searchId) {
				this.#isSearching = false
			}
		}
	}

	#loadSearch(): Promise<void> {
		return this.searchKind === 'songs' ? this.#load() : this.#loadEntities()
	}

	async #loadEntities(): Promise<void> {
		const query = this.query
		const kind = this.searchKind
		if (!query || kind === 'songs') {
			this.#entities = []
			return
		}

		this.#searchId += 1
		const searchId = this.#searchId
		this.error = ''
		this.#entities = []
		this.#isSearching = false
		if (!this.isOnline) {
			this.#isSearchingEntities = false
			return
		}

		this.#isSearchingEntities = true
		try {
			const entities = await searchInnerTubeEntities(query, kind)
			if (searchId !== this.#searchId) {
				return
			}

			this.#entities = entities.slice(0, MAX_RESULTS)
			if (this.#entities.length === 0) {
				this.error = m.discoveryEmptySearch()
			}
		} catch (error) {
			if (searchId === this.#searchId) {
				this.error = errorMessage(error, m.discoveryErrorSearch())
			}
		} finally {
			if (searchId === this.#searchId) {
				this.#isSearchingEntities = false
			}
		}
	}

	async #loadSaved(): Promise<void> {
		// Only the first load shows a placeholder, later ones update the visible list.
		this.#isLoadingSaved = this.#saved.length === 0
		try {
			this.#saved = (await getSavedDiscoveryTracks())
				.map(songFromSavedTrack)
				.filter((song) => song !== undefined)
			await this.#refreshLibraryStates()
		} catch (error) {
			this.error = errorMessage(error, m.discoveryErrorLoadSaved())
		} finally {
			this.#isLoadingSaved = false
		}
	}

	async #refreshLibraryStates(): Promise<void> {
		const songs = [...this.#results, ...this.#saved]
		try {
			this.#libraryStates = await getDiscoveryTrackStates(songs.map((song) => song.videoId))
		} catch (error) {
			console.warn('Failed to read the library state of Discovery songs', error)
		}
	}

	#handleOnline = (): void => {
		this.isOnline = true
		if (
			this.activeTab === 'discover' &&
			(this.searchKind === 'songs' ? this.#results.length === 0 : this.#entities.length === 0)
		) {
			void this.#loadSearch()
		}
	}

	#handleOffline = (): void => {
		this.isOnline = false
		this.#searchId += 1
		this.#isSearching = false
		this.#isSearchingEntities = false
	}

	#saveSession(): void {
		const session: DiscoverySession = {
			query: this.query,
			activeCategory: this.category ?? undefined,
			activeTab: this.activeTab,
			searchKind: this.searchKind,
			scrollY: window.scrollY,
		}
		try {
			sessionStorage.setItem(SESSION_KEY, JSON.stringify(session))
		} catch {
			// Restoring the visit is only a convenience.
		}
	}
}
