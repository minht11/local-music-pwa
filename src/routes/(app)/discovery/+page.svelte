<script lang="ts">
	import { LinearProgress, Search } from 'noph-ui'
	import { onMount } from 'svelte'
	import { goto } from '$app/navigation'
	import { ripple } from '#lib/attachments/ripple.ts'
	import { tooltip } from '#lib/attachments/tooltip.ts'
	import Button from '#lib/components/Button.svelte'
	import IconButton from '#lib/components/IconButton.svelte'
	import Icon from '#lib/components/icon/Icon.svelte'
	import LibraryNavigation from '#lib/components/LibraryNavigation.svelte'
	import { getDatabase } from '#lib/db/database.ts'
	import { onDatabaseChange } from '#lib/db/events.ts'
	import { discoveryDownloads } from '#lib/discovery/download-manager.svelte.ts'
	import {
		isDesktopApp,
		resolveInnerTubeMetadata,
		searchInnerTube,
		type YtdlpAudioFormat,
	} from '#lib/discovery/innertube.ts'
	import {
		cacheSearchResults,
		cacheSongMetadata,
		type DiscoverySong,
		formatDurationMs,
		getCachedSearchResults,
		hasIncompleteMetadata,
		mapInnerTubeSong,
		mergeSongMetadata,
		normalizeSongArtist,
		normalizeSongTitle,
	} from '#lib/discovery/metadata-cache.ts'
	import {
		type DiscoveryTrackLibraryState,
		getDiscoveryTrackStates,
		saveDiscoveryTrack,
	} from '#lib/discovery/save-track.ts'
	import { toggleFavoriteTrack } from '#lib/library/playlists-actions.ts'

	type DiscoveryTab = 'discover' | 'saved'

	const QUICK_CATEGORIES = [
		{ label: 'Trending', query: 'top songs' },
		{ label: 'Pop', query: 'top pop hits' },
		{ label: 'Hip-Hop', query: 'top hip hop songs' },
		{ label: 'Indie', query: 'indie pop songs' },
		{ label: 'Electronic', query: 'electronic dance hits' },
		{ label: 'Lo-Fi', query: 'lofi chill beats' },
		{ label: 'Bollywood', query: 'top bollywood songs' },
	] as const

	const FORMAT_OPTIONS: readonly { value: YtdlpAudioFormat; label: string }[] = [
		{ value: 'm4a', label: 'M4A' },
		{ value: 'mp3', label: 'MP3' },
		{ value: 'opus', label: 'Opus' },
	]

	const player = usePlayer()
	const dialogs = useDialogsStore()
	const menu = useMenu()

	let activeTab = $state<DiscoveryTab>('discover')
	let query = $state('')
	let activeCategory = $state('Trending')
	let expanded = $state(false)
	let songs = $state<DiscoverySong[]>([])
	let savedSongs = $state<DiscoverySong[]>([])
	let libraryStates = $state<Map<string, DiscoveryTrackLibraryState>>(new Map())
	let brokenArtworkIds = $state<Set<string>>(new Set())
	let busyTrackIds = $state<Set<string>>(new Set())
	let enrichingTrackIds = $state<Set<string>>(new Set())
	let loading = $state(false)
	let loadingTrending = $state(true)
	let loadingSaved = $state(false)
	let error = $state('')
	let isOnline = $state(typeof navigator === 'undefined' ? true : navigator.onLine)
	let requestId = 0
	let playbackRequestId = 0

	const ytdlpStatus = $derived(discoveryDownloads.ytdlpStatus)
	const activeVideoId = $derived.by(() => {
		const track = player.activeTrack
		if (!track) {
			return undefined
		}
		if ('youtubeVideoId' in track && track.youtubeVideoId) {
			return String(track.youtubeVideoId)
		}
		if (track.uuid.startsWith('discovery:youtube:')) {
			return track.uuid.slice('discovery:youtube:'.length)
		}
		return undefined
	})

	const setBusy = (videoId: string, busy: boolean) => {
		const next = new Set(busyTrackIds)
		if (busy) {
			next.add(videoId)
		} else {
			next.delete(videoId)
		}
		busyTrackIds = next
	}

	const markArtworkBroken = (videoId: string) => {
		if (brokenArtworkIds.has(videoId)) {
			return
		}
		const next = new Set(brokenArtworkIds)
		next.add(videoId)
		brokenArtworkIds = next
	}

	const refreshLibraryStates = async (items: readonly DiscoverySong[]) => {
		if (items.length === 0) {
			return
		}
		try {
			const next = await getDiscoveryTrackStates(items.map((s) => s.videoId))
			libraryStates = next
		} catch {
			// Keep existing state on transient DB read errors
		}
	}

	const loadSavedDiscoverySongs = async () => {
		loadingSaved = true
		try {
			const db = await getDatabase()
			const allTracks = await db.getAll('tracks')
			const discoveryTracks = allTracks
				.filter((t) => t.uuid.startsWith('discovery:youtube:'))
				.sort((a, b) => b.scannedAt - a.scannedAt)

			const mapped: DiscoverySong[] = discoveryTracks.map((t) => {
				const videoId = t.uuid.slice('discovery:youtube:'.length)
				return {
					trackId: videoId,
					videoId,
					title: t.name,
					artist: t.artists.filter(Boolean).join(', ') || 'Unknown artist',
					album: t.album && !t.album.startsWith('~') ? t.album : 'Single',
					artwork: t.artworkUrl || '',
					duration: t.duration > 1000 ? t.duration : t.duration * 1000,
					year: t.year && !t.year.startsWith('~') ? t.year : undefined,
					genre: t.genre?.[0],
					isExplicit: false,
					metadataResolved: true,
				}
			})
			savedSongs = mapped
			await refreshLibraryStates(mapped)
		} catch {
			error = 'Could not load saved Discovery tracks.'
		} finally {
			loadingSaved = false
		}
	}

	const enrichIncompleteSongs = async (items: readonly DiscoverySong[], currentRequest: number) => {
		const candidates = items
			.filter((s) => hasIncompleteMetadata(s) && !s.metadataResolved)
			.slice(0, 6)
		for (const candidate of candidates) {
			if (currentRequest !== requestId) {
				return
			}
			const nextEnriching = new Set(enrichingTrackIds)
			nextEnriching.add(candidate.videoId)
			enrichingTrackIds = nextEnriching

			try {
				const resolved = await resolveInnerTubeMetadata(
					candidate.videoId,
					candidate.title,
					candidate.artist,
				)
				if (currentRequest !== requestId) {
					return
				}
				const merged = mergeSongMetadata(candidate, {
					title: resolved.title,
					artist: resolved.artist,
					album: resolved.album,
					artwork: resolved.thumbnail,
					year: resolved.year,
					releaseDate: resolved.releaseDate,
					genre: resolved.genre,
					itunesTrackId: resolved.itunesTrackId,
					metadataResolved: true,
				})
				cacheSongMetadata([merged])
				songs = songs.map((s) => (s.videoId === merged.videoId ? merged : s))
			} catch {
				// Leave original metadata intact on failure
			} finally {
				const updated = new Set(enrichingTrackIds)
				updated.delete(candidate.videoId)
				enrichingTrackIds = updated
			}
		}
	}

	const loadSongs = async (term: string, isTrendingLoad = false) => {
		const clean = term.trim()
		if (!clean) {
			return
		}
		if (!isOnline) {
			loading = false
			loadingTrending = false
			error = m.discoveryOfflineMessage()
			return
		}

		requestId += 1
		const current = requestId
		error = ''
		if (isTrendingLoad) {
			loadingTrending = true
		} else {
			loading = true
		}

		const cached = getCachedSearchResults(clean)
		if (cached?.length) {
			songs = cached
			void refreshLibraryStates(cached)
		} else {
			songs = []
		}

		try {
			let tracks = (await searchInnerTube(clean)).map(mapInnerTubeSong)
			const separator = clean.lastIndexOf(' - ')
			if (separator >= 0) {
				const expectedTitle = normalizeSongTitle(clean.slice(0, separator))
				const expectedArtist = normalizeSongArtist(clean.slice(separator + 3))
				const filtered = tracks.filter(
					(track) =>
						normalizeSongTitle(track.title) === expectedTitle &&
						normalizeSongArtist(track.artist) === expectedArtist,
				)
				if (filtered.length > 0) {
					tracks = filtered
				}
			}
			if (current !== requestId) {
				return
			}
			const topTracks = tracks.slice(0, 20)
			songs = topTracks
			cacheSearchResults(clean, topTracks)
			await refreshLibraryStates(topTracks)
			if (topTracks.length > 0) {
				void enrichIncompleteSongs(topTracks, current)
			} else {
				error = m.discoveryEmptySearch()
			}
		} catch (cause) {
			if (current !== requestId) {
				return
			}
			if (songs.length === 0) {
				error = cause instanceof Error ? cause.message : 'Could not search YouTube Music.'
			}
		} finally {
			if (current === requestId) {
				loading = false
				loadingTrending = false
			}
		}
	}

	const search = async (term: string) => {
		const clean = term.trim()
		if (!clean) {
			return
		}
		activeTab = 'discover'
		activeCategory = ''
		query = clean
		await loadSongs(clean, false)
	}

	const selectCategory = (category: (typeof QUICK_CATEGORIES)[number]) => {
		activeTab = 'discover'
		activeCategory = category.label
		query = ''
		void loadSongs(category.query, category.label === 'Trending')
	}

	const playSong = async (song: DiscoverySong, list: readonly DiscoverySong[], index: number) => {
		error = ''
		const playbackRequest = ++playbackRequestId
		const state = libraryStates.get(song.videoId)
		// If already downloaded locally, play directly from IndexedDB (works offline too!)
		if (state?.isDownloaded) {
			const localIds = list
				.map((s) => libraryStates.get(s.videoId))
				.filter((s): s is DiscoveryTrackLibraryState => Boolean(s?.isDownloaded))
				.map((s) => s.trackId)
			const startIdx = localIds.indexOf(state.trackId)
			if (startIdx >= 0 && (!isOnline || activeTab === 'saved')) {
				player.playFrom(startIdx, localIds)
				return
			}
			if (!isOnline) {
				player.playTrackId(state.trackId)
				return
			}
		}

		if (!(isOnline && navigator.onLine)) {
			isOnline = false
			error = m.discoveryOfflineMessage()
			return
		}

		// Resolve Apple's matched album cover before publishing desktop media metadata.
		// YouTube video thumbnails remain available to the in-app artwork UI, but
		// are never used as the operating system's album cover.
		let albumArtwork = song.artwork
		if (isDesktopApp() && !albumArtwork.includes('mzstatic.com')) {
			try {
				const resolved = await resolveInnerTubeMetadata(song.videoId, song.title, song.artist)
				if (playbackRequest !== playbackRequestId) return
				if (resolved.thumbnail.includes('mzstatic.com')) {
					albumArtwork = resolved.thumbnail
					const updated = mergeSongMetadata(song, {
						title: resolved.title,
						artist: resolved.artist,
						album: resolved.album,
						artwork: albumArtwork,
						year: resolved.year,
						releaseDate: resolved.releaseDate,
						genre: resolved.genre,
						itunesTrackId: resolved.itunesTrackId,
						metadataResolved: true,
					})
					cacheSongMetadata([updated])
					songs = songs.map((item) => item.videoId === song.videoId ? updated : item)
				}
			} catch {
				// Keep playback responsive when Apple metadata is unavailable.
			}
		}
		if (playbackRequest !== playbackRequestId) return

		// Selecting a Discovery result starts remote YouTube playback directly.
		// Audio is streamed by the YouTube player engine; only the Download action
		// calls discoveryDownloads.ensureTrackInLibrary and stores audio offline.
		player.playYouTubeTrack({
			videoId: song.videoId,
			name: song.title,
			artist: song.artist,
			album: song.album,
			artwork: albumArtwork,
			duration: song.duration / 1000,
			genre: song.genre || 'Music',
			year: song.year || '',
		})
	}

	const toggleSongFavorite = async (song: DiscoverySong) => {
		if (busyTrackIds.has(song.videoId)) {
			return
		}
		const currentState = libraryStates.get(song.videoId)
		const wasFavorite = currentState?.isFavorite ?? false
		setBusy(song.videoId, true)
		error = ''
		try {
			// A favorite stores its metadata in the local library without forcing an
			// audio download. It must remain unavailable for offline playback until
			// the user explicitly downloads the audio.
			const trackId = await saveDiscoveryTrack({
				id: song.videoId,
				source: 'youtube',
				name: song.title,
				artist: song.artist,
				album: song.album,
				year: song.year,
				genre: song.genre,
				duration: song.duration / 1000,
				artwork: song.artwork.startsWith('https://') ? song.artwork : undefined,
				audioData: '',
				mimeType: 'audio/mp4',
				extension: 'm4a',
			})
			const ok = await toggleFavoriteTrack(wasFavorite, trackId)
			if (!ok) {
				throw new Error('Could not update Favorites.')
			}
			await refreshLibraryStates(activeTab === 'saved' ? savedSongs : songs)
			snackbar({
				id: `discovery-fav-${song.videoId}`,
				message: wasFavorite ? m.discoveryRemovedFromFavorites() : m.discoveryAddedToFavorites(),
				controls: {
					label: m.discoveryUndo(),
					action: () => {
						void toggleFavoriteTrack(!wasFavorite, trackId).then(() =>
							refreshLibraryStates(activeTab === 'saved' ? savedSongs : songs),
						)
					},
				},
			})
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Could not update Favorites.'
		} finally {
			setBusy(song.videoId, false)
		}
	}

	const downloadSong = async (song: DiscoverySong) => {
		if (discoveryDownloads.isDownloading(song.videoId)) {
			return
		}
		error = ''
		try {
			const result = await discoveryDownloads.ensureTrackInLibrary(song)
			await refreshLibraryStates(activeTab === 'saved' ? savedSongs : songs)
			snackbar({
				id: `discovery-dl-${song.videoId}`,
				message: result.alreadyDownloaded
					? m.discoveryAlreadyInLibrary()
					: m.discoveryDownloadedToLibrary(),
			})
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Could not download this song.'
		}
	}

	const addSongToPlaylist = async (song: DiscoverySong) => {
		if (busyTrackIds.has(song.videoId)) {
			return
		}
		setBusy(song.videoId, true)
		error = ''
		try {
			const trackId = await saveDiscoveryTrack({
				id: song.videoId,
				source: 'youtube',
				name: song.title,
				artist: song.artist,
				album: song.album,
				year: song.year,
				genre: song.genre,
				duration: song.duration / 1000,
				artwork: song.artwork.startsWith('https://') ? song.artwork : undefined,
				audioData: '',
				mimeType: 'audio/mp4',
				extension: 'm4a',
			})
			await refreshLibraryStates(activeTab === 'saved' ? savedSongs : songs)
			dialogs.openDialog('addToPlaylist', [trackId])
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Could not prepare this song for a playlist.'
		} finally {
			setBusy(song.videoId, false)
		}
	}

	const refreshSongMetadata = async (song: DiscoverySong) => {
		if (enrichingTrackIds.has(song.videoId)) {
			return
		}
		const nextEnriching = new Set(enrichingTrackIds)
		nextEnriching.add(song.videoId)
		enrichingTrackIds = nextEnriching
		try {
			const resolved = await resolveInnerTubeMetadata(song.videoId, song.title, song.artist)
			const merged = mergeSongMetadata(song, {
				title: resolved.title,
				artist: resolved.artist,
				album: resolved.album,
				artwork: resolved.thumbnail,
				year: resolved.year,
				releaseDate: resolved.releaseDate,
				genre: resolved.genre,
				itunesTrackId: resolved.itunesTrackId,
				metadataResolved: true,
			})
			cacheSongMetadata([merged])
			songs = songs.map((s) => (s.videoId === merged.videoId ? merged : s))
			snackbar({ id: `meta-${song.videoId}`, message: 'Metadata refreshed' })
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Could not refresh metadata.'
		} finally {
			const updated = new Set(enrichingTrackIds)
			updated.delete(song.videoId)
			enrichingTrackIds = updated
		}
	}

	const openTrackMenu = (
		event: MouseEvent,
		song: DiscoverySong,
		list: readonly DiscoverySong[],
		index: number,
	) => {
		const state = libraryStates.get(song.videoId)
		const queueInput = {
			videoId: song.videoId,
			name: song.title,
			artist: song.artist,
			album: song.album,
			artwork: song.artwork,
			duration: song.duration / 1000,
			genre: song.genre || 'Music',
			year: song.year || '',
		}

		menu.showFromEvent(
			event,
			[
				{
					label: m.play(),
					action: () => void playSong(song, list, index),
				},
				{
					label: m.playerPlayNext(),
					action: () => {
						if (state?.isDownloaded && !isOnline) {
							player.queue.enqueue([state.trackId], 'next')
							snackbar({ id: `next-${song.videoId}`, message: `Playing "${song.title}" next` })
						} else {
							void player.queueYouTubeTrack(queueInput, 'next').then(() =>
								snackbar({ id: `next-${song.videoId}`, message: `Playing "${song.title}" next` }),
							).catch((cause) => {
								error = cause instanceof Error ? cause.message : 'Could not add this song to the queue.'
							})
						}
					},
				},
				{
					label: m.playerAddToQueue(),
					action: () => {
						if (state?.isDownloaded && !isOnline) {
							player.queue.enqueue([state.trackId], 'last')
							snackbar({ id: `queue-${song.videoId}`, message: `Added "${song.title}" to queue` })
						} else {
							void player.queueYouTubeTrack(queueInput, 'end').then(() =>
								snackbar({ id: `queue-${song.videoId}`, message: `Added "${song.title}" to queue` }),
							).catch((cause) => {
								error = cause instanceof Error ? cause.message : 'Could not add this song to the queue.'
							})
						}
					},
				},
				{ separator: true },
				{
					label: state?.isFavorite ? m.trackRemoveFromFavorites() : m.trackAddToFavorites(),
					action: () => void toggleSongFavorite(song),
				},
				{
					label: m.libraryAddToPlaylist(),
					action: () => void addSongToPlaylist(song),
				},
				{
					label: state?.isDownloaded ? m.discoverySavedOffline() : m.discoveryDownload(),
					action: () => void downloadSong(song),
				},
				{ separator: true },
				{
					label: 'Refresh metadata',
					action: () => void refreshSongMetadata(song),
				},
			],
			{ anchor: true, preferredAlignment: { horizontal: 'right', vertical: 'bottom' } },
		)
	}

	const handleOnline = () => {
		isOnline = true
		if (activeTab === 'discover' && songs.length === 0) {
			void loadSongs(query || 'top songs', !query)
		}
	}

	const handleOffline = () => {
		isOnline = false
		requestId += 1
		loading = false
		loadingTrending = false
		if (activeTab === 'discover') {
			error = m.discoveryOfflineMessage()
		}
	}

	onMount(() => {
		if (!isDesktopApp()) {
			void goto('/library/tracks', { replaceState: true })
			return
		}
		void discoveryDownloads.checkStatus()
		void discoveryDownloads.ensureListener()
		void loadSavedDiscoverySongs()

		window.addEventListener('online', handleOnline)
		window.addEventListener('offline', handleOffline)

		const unsubscribeDb = onDatabaseChange((changes) => {
			if (changes.some((c) => c.storeName === 'tracks' || c.storeName === 'playlistEntries')) {
				void refreshLibraryStates(activeTab === 'saved' ? savedSongs : songs)
				if (activeTab === 'saved') {
					void loadSavedDiscoverySongs()
				}
			}
		})

		if (isOnline) {
			void loadSongs('top songs', true)
		} else {
			loadingTrending = false
			activeTab = 'saved'
			error = m.discoveryOfflineMessage()
		}

		return () => {
			window.removeEventListener('online', handleOnline)
			window.removeEventListener('offline', handleOffline)
			unsubscribeDb()
		}
	})

	const displayedSongs = $derived(activeTab === 'saved' ? savedSongs : songs)
	const featuredSong = $derived(
		activeTab === 'discover' && !query && displayedSongs.length > 0 ? displayedSongs[0] : null,
	)
	const listSongs = $derived(featuredSong ? displayedSongs.slice(1) : displayedSongs)
</script>

<svelte:head>
	<title>{m.discoveryTitle()} • {m.appName()}</title>
	<meta name="description" content="Discover music and add songs to your library.">
</svelte:head>

<LibraryNavigation variant="rail" activeSlug="discovery" layoutMode="list" isWideLayout={false} />

<main
	class="mx-auto flex w-full max-w-(--app-max-content-width) grow flex-col px-4 pt-(--safe-area-inset-top) pb-[calc(var(--bottom-overlay-height)+3rem)] sm:pl-24 sm:pr-8"
>
	<header class="flex flex-col gap-5 pt-5 pb-6 sm:pt-8">
		<div class="flex flex-wrap items-center justify-between gap-3">
			<div class="flex items-center gap-3">
				<h1 class="text-headline-lg font-semibold tracking-tight text-onSurface">
					{m.discoveryTitle()}
				</h1>
				{#if !isOnline}
					<span
						class="rounded-full bg-errorContainer px-3 py-1 text-label-sm font-medium text-onErrorContainer"
					>
						Offline
					</span>
				{/if}
			</div>

			<div class="flex items-center gap-2">
				{#if ytdlpStatus?.available}
					<div
						class="flex items-center gap-1 rounded-full bg-surfaceContainerHigh p-1"
						role="group"
						aria-label="Download format"
					>
						{#each FORMAT_OPTIONS as opt (opt.value)}
							<button
								type="button"
								class={[
									'interactable rounded-full px-3 py-1 text-label-sm font-medium transition-colors',
									discoveryDownloads.preferredFormat === opt.value
										? 'bg-primary text-onPrimary'
										: 'text-onSurfaceVariant hover:text-onSurface',
								]}
								onclick={() => (discoveryDownloads.preferredFormat = opt.value)}
							>
								{opt.label}
							</button>
						{/each}
					</div>
				{/if}
			</div>
		</div>

		<div class="discovery-search w-full max-w-2xl">
			<Search
				bind:value={query}
				bind:expanded
				placeholder={m.discoverySearchPlaceholder()}
				onsearch={(term) => void search(term)}
			/>
		</div>

		<div class="flex flex-wrap items-center gap-2" role="tablist" aria-label="Discovery views">
			<button
				type="button"
				role="tab"
				aria-selected={activeTab === 'saved'}
				class={[
					'interactable inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-label-lg font-medium transition-colors',
					activeTab === 'saved'
						? 'bg-secondaryContainer text-onSecondaryContainer'
						: 'bg-surfaceContainerHigh text-onSurfaceVariant hover:bg-surfaceContainerHighest',
				]}
				{@attach ripple()}
				onclick={() => {
					activeTab = 'saved'
					void loadSavedDiscoverySongs()
				}}
			>
				<Icon type="favorite" class="size-4" />
				{m.discoverySavedTab()}
				{#if savedSongs.length > 0}
					<span class="rounded-full bg-surface/60 px-1.5 py-0.5 text-label-sm"
						>{savedSongs.length}</span
					>
				{/if}
			</button>

			{#each QUICK_CATEGORIES as category (category.label)}
				{@const selected = activeTab === 'discover' && !query && activeCategory === category.label}
				<button
					type="button"
					class={[
						'interactable rounded-full px-4 py-2 text-label-lg font-medium transition-colors',
						selected
							? 'bg-primaryContainer text-onPrimaryContainer'
							: 'bg-surfaceContainerLow text-onSurfaceVariant hover:bg-surfaceContainerHigh',
					]}
					{@attach ripple()}
					onclick={() => selectCategory(category)}
				>
					{category.label}
				</button>
			{/each}
		</div>
	</header>

	{#if !isOnline && activeTab === 'discover'}
		<div
			class="mb-5 flex items-center justify-between gap-4 rounded-3xl bg-surfaceContainerLow px-5 py-4 text-body-md text-onSurfaceVariant"
			role="status"
		>
			<span>{m.discoveryOfflineMessage()}</span>
			<Button kind="toned" onclick={() => { activeTab = 'saved'; void loadSavedDiscoverySongs() }}>
				{m.discoverySavedTab()}
			</Button>
		</div>
	{/if}

	<section aria-labelledby="discovery-section-heading" class="flex flex-col gap-5">
		<div class="flex items-center justify-between gap-3">
			<h2 id="discovery-section-heading" class="text-title-lg font-semibold text-onSurface">
				{#if activeTab === 'saved'}
					{m.discoverySavedTab()}
				{:else if query}
					{m.discoveryTopResults()}
				{:else}
					{activeCategory || m.discoveryTopTen()}
				{/if}
			</h2>

			{#if query && activeTab === 'discover'}
				<Button
					kind="flat"
					onclick={() => {
						query = ''
						activeCategory = 'Trending'
						void loadSongs('top songs', true)
					}}
				>
					Clear
				</Button>
			{/if}
		</div>

		{#if (activeTab === 'discover' && (loading || loadingTrending)) || (activeTab === 'saved' && loadingSaved)}
			<div class="flex flex-col gap-3" aria-busy="true">
				<div class="h-36 w-full animate-pulse rounded-3xl bg-surfaceContainerHigh"></div>
				{#each Array.from({ length: 6 }) as _, index (index)}
					<div class="flex items-center gap-4 rounded-2xl bg-surfaceContainerLow p-3">
						<div class="size-14 shrink-0 animate-pulse rounded-xl bg-surfaceContainerHigh"></div>
						<div class="flex flex-1 flex-col gap-2">
							<div class="h-4 w-48 animate-pulse rounded-md bg-surfaceContainerHigh"></div>
							<div class="h-3 w-32 animate-pulse rounded-md bg-surfaceContainerHigh"></div>
						</div>
					</div>
				{/each}
			</div>
		{:else if displayedSongs.length}
			{#if featuredSong}
				{@const featuredState = libraryStates.get(featuredSong.videoId)}
				{@const featuredDl = discoveryDownloads.getState(featuredSong.videoId)}
				{@const featuredDownloading = discoveryDownloads.isDownloading(featuredSong.videoId)}
				{@const isFeaturedPlaying = activeVideoId === featuredSong.videoId}
				<div
					class={[
						'group relative flex flex-col gap-5 overflow-hidden rounded-3xl p-5 transition-colors sm:flex-row sm:items-center',
						isFeaturedPlaying
							? 'bg-secondaryContainer/70 text-onSecondaryContainer'
							: 'bg-surfaceContainerLow hover:bg-surfaceContainer',
					]}
				>
					<button
						type="button"
						class="interactable relative size-36 shrink-0 overflow-hidden rounded-2xl bg-surfaceContainerHigh shadow-md sm:size-40"
						aria-label={m.trackPlay({ name: featuredSong.title })}
						{@attach ripple()}
						onclick={() => void playSong(featuredSong, displayedSongs, 0)}
					>
						{#if featuredSong.artwork && !brokenArtworkIds.has(featuredSong.videoId)}
							<img
								src={featuredSong.artwork}
								alt=""
								class="size-full object-cover transition-transform duration-300 group-hover:scale-105"
								onerror={() => markArtworkBroken(featuredSong.videoId)}
							>
						{:else}
							<div class="flex size-full items-center justify-center text-onSurfaceVariant">
								<Icon type="musicNote" class="size-12 opacity-60" />
							</div>
						{/if}
						<div
							class="absolute right-2.5 bottom-2.5 flex size-10 items-center justify-center rounded-full bg-primary text-onPrimary shadow-md"
						>
							<Icon type={isFeaturedPlaying && player.playing ? 'pause' : 'play'} class="size-5" />
						</div>
					</button>

					<div class="flex min-w-0 flex-1 flex-col gap-2">
						<div class="flex flex-wrap items-center gap-2">
							<span
								class="rounded-full bg-primaryContainer px-2.5 py-0.5 text-label-sm font-semibold text-onPrimaryContainer"
							>
								#1 Spotlight
							</span>
							{#if featuredSong.isExplicit}
								<span
									class="rounded-md bg-surfaceContainerHighest px-1.5 py-0.5 text-label-sm font-semibold text-onSurface"
									title={m.discoveryExplicit()}
								>
									E
								</span>
							{/if}
							{#if featuredState?.isDownloaded}
								<span
									class="inline-flex items-center gap-1 rounded-full bg-surfaceContainerHighest px-2.5 py-0.5 text-label-sm text-onSurfaceVariant"
								>
									<Icon type="check" class="size-3.5" />
									{m.discoverySavedOffline()}
								</span>
							{/if}
						</div>

						<button
							type="button"
							class="text-left"
							onclick={() => void playSong(featuredSong, displayedSongs, 0)}
						>
							<h3 class="truncate text-headline-sm font-semibold text-onSurface">
								{featuredSong.title}
							</h3>
							<p class="mt-0.5 truncate text-body-md text-onSurfaceVariant">
								{[featuredSong.artist, featuredSong.album, featuredSong.year].filter(Boolean).join(' · ')}
							</p>
						</button>

						{#if featuredDownloading && featuredDl}
							<div class="mt-1 flex max-w-sm flex-col gap-1">
								<LinearProgress value={featuredDl.progress} max={100} />
								<span class="text-label-sm text-onSurfaceVariant">
									{featuredDl.stage === 'embedding'
										? 'Embedding metadata & artwork…'
										: `${Math.round(featuredDl.progress)}%${featuredDl.speed ? ` · ${featuredDl.speed}` : ''}`}
								</span>
							</div>
						{/if}

						<div class="mt-2 flex flex-wrap items-center gap-2">
							<Button kind="filled" onclick={() => void playSong(featuredSong, displayedSongs, 0)}>
								<Icon
									type={isFeaturedPlaying && player.playing ? 'pause' : 'play'}
									class="size-5"
								/>
								{isFeaturedPlaying && player.playing ? m.pause() : m.play()}
							</Button>
							<IconButton
								icon={featuredState?.isFavorite ? 'favorite' : 'favoriteOutline'}
								tooltip={featuredState?.isFavorite ? m.trackRemoveFromFavorites() : m.trackAddToFavorites()}
								disabled={busyTrackIds.has(featuredSong.videoId)}
								onclick={() => void toggleSongFavorite(featuredSong)}
							/>
							<IconButton
								icon={featuredDownloading ? 'cached' : featuredState?.isDownloaded ? 'check' : 'download'}
								tooltip={featuredState?.isDownloaded ? m.discoverySavedOffline() : m.discoveryDownload()}
								disabled={featuredDownloading}
								class={featuredDownloading ? '[&_svg]:animate-spin' : undefined}
								onclick={() => void downloadSong(featuredSong)}
							/>
							<IconButton
								icon="addPlaylist"
								tooltip={m.libraryAddToPlaylist()}
								disabled={busyTrackIds.has(featuredSong.videoId)}
								onclick={() => void addSongToPlaylist(featuredSong)}
							/>
							<IconButton
								icon="moreVertical"
								tooltip={m.moreOptions()}
								onclick={(e: MouseEvent) => openTrackMenu(e, featuredSong, displayedSongs, 0)}
							/>
						</div>
					</div>
				</div>
			{/if}

			<div class="flex flex-col gap-1.5" role="list">
				{#each listSongs as song, idx (song.videoId)}
					{@const realIndex = featuredSong ? idx + 1 : idx}
					{@const state = libraryStates.get(song.videoId)}
					{@const dlState = discoveryDownloads.getState(song.videoId)}
					{@const isDownloading = discoveryDownloads.isDownloading(song.videoId)}
					{@const isPlayingThis = activeVideoId === song.videoId}
					{@const isEnriching = enrichingTrackIds.has(song.videoId)}
					<div
						role="listitem"
						class={[
							'group flex items-center gap-3 rounded-2xl px-3 py-2.5 transition-colors',
							isPlayingThis
								? 'bg-secondaryContainer/70 text-onSecondaryContainer'
								: 'bg-surfaceContainerLow/70 hover:bg-surfaceContainer',
						]}
					>
						<span
							class="hidden w-6 shrink-0 text-center text-label-md font-medium text-onSurfaceVariant tabular-nums sm:block"
						>
							{realIndex + 1}
						</span>

						<button
							type="button"
							class="interactable relative size-13 shrink-0 overflow-hidden rounded-xl bg-surfaceContainerHigh"
							aria-label={m.trackPlay({ name: song.title })}
							{@attach ripple()}
							onclick={() => void playSong(song, displayedSongs, realIndex)}
						>
							{#if song.artwork && !brokenArtworkIds.has(song.videoId)}
								<img
									src={song.artwork}
									alt=""
									loading="lazy"
									class="size-full object-cover"
									onerror={() => markArtworkBroken(song.videoId)}
								>
							{:else}
								<div class="flex size-full items-center justify-center text-onSurfaceVariant">
									<Icon type="musicNote" class="size-6 opacity-60" />
								</div>
							{/if}
							<div
								class={[
									'absolute inset-0 flex items-center justify-center bg-scrim/40 text-white transition-opacity',
									isPlayingThis ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
								]}
							>
								<Icon type={isPlayingThis && player.playing ? 'pause' : 'play'} class="size-6" />
							</div>
						</button>

						<button
							type="button"
							class="flex min-w-0 flex-1 flex-col text-left"
							onclick={() => void playSong(song, displayedSongs, realIndex)}
						>
							<div class="flex items-center gap-2">
								<span class="truncate text-body-lg font-medium text-onSurface">
									{song.title}
								</span>
								{#if song.isExplicit}
									<span
										class="shrink-0 rounded bg-surfaceContainerHighest px-1.5 py-0.5 text-label-sm font-semibold text-onSurfaceVariant"
										title={m.discoveryExplicit()}
									>
										E
									</span>
								{/if}
								{#if isEnriching}
									<Icon
										type="cached"
										class="size-3.5 shrink-0 animate-spin text-onSurfaceVariant"
									/>
								{/if}
							</div>

							<div class="flex items-center gap-1.5 truncate text-body-sm text-onSurfaceVariant">
								<span class="truncate">
									{[song.artist, song.album, song.year].filter(Boolean).join(' · ')}
								</span>
							</div>

							{#if isDownloading && dlState}
								<div class="mt-1.5 flex items-center gap-2">
									<div class="w-32 sm:w-44">
										<LinearProgress value={dlState.progress} max={100} />
									</div>
									<span class="text-label-sm text-onSurfaceVariant tabular-nums">
										{dlState.stage === 'embedding'
											? 'Tagging…'
											: `${Math.round(dlState.progress)}%`}
									</span>
								</div>
							{/if}
						</button>

						<div class="hidden items-center gap-2 sm:flex">
							{#if state?.isDownloaded}
								<span
									class="inline-flex items-center gap-1 rounded-full bg-surfaceContainerHigh px-2.5 py-1 text-label-sm text-onSurfaceVariant"
									{@attach tooltip(m.discoverySavedOffline())}
								>
									<Icon type="check" class="size-3.5 text-primary" />
									Offline
								</span>
							{/if}
							{#if song.duration > 0}
								<span class="w-11 text-right text-label-md text-onSurfaceVariant tabular-nums">
									{formatDurationMs(song.duration)}
								</span>
							{/if}
						</div>

						<div class="flex shrink-0 items-center gap-0.5">
							<IconButton
								icon={state?.isFavorite ? 'favorite' : 'favoriteOutline'}
								tooltip={state?.isFavorite ? m.trackRemoveFromFavorites() : m.trackAddToFavorites()}
								disabled={busyTrackIds.has(song.videoId)}
								class={state?.isFavorite ? 'text-primary!' : undefined}
								onclick={() => void toggleSongFavorite(song)}
							/>
							<IconButton
								icon={isDownloading ? 'cached' : state?.isDownloaded ? 'check' : 'download'}
								tooltip={isDownloading
									? `${Math.round(dlState?.progress ?? 0)}%`
									: state?.isDownloaded
										? m.discoverySavedOffline()
										: m.discoveryDownload()}
								disabled={isDownloading}
								class={isDownloading ? '[&_svg]:animate-spin' : undefined}
								onclick={() => void downloadSong(song)}
							/>
							<IconButton
								icon="addPlaylist"
								tooltip={m.libraryAddToPlaylist()}
								disabled={busyTrackIds.has(song.videoId)}
								onclick={() => void addSongToPlaylist(song)}
							/>
							<IconButton
								icon="moreVertical"
								tooltip={m.moreOptions()}
								onclick={(e: MouseEvent) => openTrackMenu(e, song, displayedSongs, realIndex)}
							/>
						</div>
					</div>
				{/each}
			</div>
		{:else if error}
			<div
				class="flex flex-col items-start gap-3 rounded-3xl bg-surfaceContainerLow p-6"
				role="status"
			>
				<p class="text-body-md text-onSurfaceVariant">{error}</p>
				{#if isOnline && activeTab === 'discover'}
					<Button kind="toned" onclick={() => void loadSongs(query || 'top songs', !query)}>
						{m.discoveryRetry()}
					</Button>
				{/if}
			</div>
		{:else if activeTab === 'saved'}
			<div class="rounded-3xl bg-surfaceContainerLow p-6 text-body-md text-onSurfaceVariant">
				{m.discoveryEmptySaved()}
			</div>
		{/if}
	</section>

	{#if error && displayedSongs.length > 0}
		<p
			class="mt-4 rounded-2xl bg-errorContainer px-4 py-3 text-body-sm text-onErrorContainer"
			role="status"
		>
			{error}
		</p>
	{/if}
</main>

<LibraryNavigation variant="bottom" activeSlug="discovery" />

<style>
	.discovery-search :global(:focus),
	.discovery-search :global(:focus-visible),
	.discovery-search :global(:focus-within) {
		outline: none !important;
		box-shadow: none !important;
	}
</style>
