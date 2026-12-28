<script lang="ts">
	import { MediaQuery } from 'svelte/reactivity'
	import Artwork from '#lib/components/Artwork.svelte'
	import AnimatedArtwork from '#lib/components/AnimatedArtwork.svelte'
	import Button from '#lib/components/Button.svelte'
	import Header from '#lib/components/Header.svelte'
	import Icon from '#lib/components/icon/Icon.svelte'
	import MenuButton from '#lib/components/MenuButton.svelte'
	import TracksListContainer from '#lib/components/tracks/TracksListContainer.svelte'
	import {
		createTrackRowsSource,
		playlistEntryRows,
		type TrackRows,
		trackIdRows,
	} from '#lib/components/tracks/track-rows.svelte.ts'
	import type { TrackRowLocator } from '#lib/components/tracks/use-track-menu-items.ts'
	import { downloadYouTubeMusicPlaylistOffline } from '#lib/discovery/playlist-import.ts'
	import { initPageQueries } from '#lib/db/query/page-query.svelte.ts'
	import {
		createManagedArtwork,
		getAlbumManagedArtworkSource,
	} from '#lib/helpers/create-managed-artwork.svelte.ts'
	import { formatArtists, formatNameOrUnknown } from '#lib/helpers/utils/text.ts'
	import type { AlbumData, TrackData } from '#lib/library/get/value.ts'
	import {
		FAVORITE_PLAYLIST_ID,
		removeTrackEntryFromPlaylist,
	} from '#lib/library/playlists-actions.ts'
	import { type Playlist, UNKNOWN_ITEM } from '#lib/library/types.ts'
	import { getPlaylistMenuItems } from '#lib/menu-actions/playlists.ts'
	import type { QueueOrigin } from '#lib/stores/player/queue.svelte.ts'

	const { data } = $props()

	const main = useMainStore()
	const dialogs = useDialogsStore()
	const player = usePlayer()

	let downloadingPlaylist = $state(false)
	let playlistDownloadProgress = $state({ completed: 0, total: 0 })

	initPageQueries(() => data)

	const item = $derived(data.itemQuery.value)
	const tracks = $derived(data.tracksQuery.value)
	const slug = $derived(data.slug)

	const isFavoritesView = $derived(slug === 'playlists' && item.id === FAVORITE_PLAYLIST_ID)
	const isYouTubeMusicPlaylist = $derived(
		slug === 'playlists' &&
			(item as Playlist).description.includes('Imported from YouTube Music'),
	)

	const downloadPlaylistOffline = async () => {
		if (downloadingPlaylist || !isYouTubeMusicPlaylist) return
		downloadingPlaylist = true
		playlistDownloadProgress = { completed: 0, total: rows.count }
		try {
			const result = await downloadYouTubeMusicPlaylistOffline(
				item.id,
				(completed, total) => {
					playlistDownloadProgress = { completed, total }
				},
			)
			if (result.failed > 0) {
				snackbar({
					id: `youtube-playlist-download-${item.id}`,
					message: `Downloaded ${result.downloaded} tracks. ${result.failed} failed.`,
				})
			} else {
				snackbar({
					id: `youtube-playlist-download-${item.id}`,
					message: result.downloaded > 0
						? `Downloaded ${result.downloaded} tracks for offline play.`
						: 'All playlist tracks are already available offline.',
				})
			}
		} catch (error) {
			snackbar.unexpectedError(error)
		} finally {
			downloadingPlaylist = false
		}
	}


	const artworkSrc = createManagedArtwork(() => {
		if (slug !== 'playlists') {
			const album = item as AlbumData
			return getAlbumManagedArtworkSource(album)
		}

		return null
	})

	const isWideLayout = new MediaQuery('(min-width: 1154px)')

	// Only used on playlist views, where a row's `entryId` is the `PlaylistEntry` id.
	const playlistTrackMenuItems = (_track: TrackData, { entryId }: TrackRowLocator) => {
		if (isFavoritesView) {
			return []
		}

		return [
			{
				label: m.libraryTrackRemoveFromPlaylist(),
				action: () => {
					void removeTrackEntryFromPlaylist(entryId)
				},
			},
		]
	}

	const getMenuItems = () => {
		const addToQueueMenuItem =
			rows.count === 0
				? null
				: {
						label: m.playerAddToQueue(),
						action: () => {
							player.queue.enqueue(rows.trackIds(), 'last')
						},
					}

		if (slug === 'playlists') {
			if (isFavoritesView) {
				return [addToQueueMenuItem]
			}

			return [addToQueueMenuItem, ...getPlaylistMenuItems(dialogs, item as Playlist)]
		}

		return [
			addToQueueMenuItem,
			{
				label: m.libraryAddToPlaylist(),
				action: () => {
					dialogs.openDialog('addToPlaylist', rows.trackIds())
				},
			},
			{
				label: m.libraryRemoveFromLibrary(),
				action: () => {
					dialogs.openDialog('removeFromLibrary', {
						type: 'single',
						id: item.id,
						name: item.name,
						storeName: slug,
					})
				},
			},
		]
	}

	const menuItems = $derived.by(() => {
		const items = getMenuItems().filter((item) => item !== null)

		return items.length > 0 ? items : null
	})

	const description = $derived(slug === 'playlists' && (item as Playlist).description)

	const artists = $derived(slug === 'albums' && formatArtists((item as AlbumData).artists))

	const queueOriginTypes = {
		albums: 'album',
		artists: 'artist',
		playlists: 'playlist',
	} as const

	const queueOrigin: QueueOrigin = $derived({
		type: queueOriginTypes[slug],
		name: formatNameOrUnknown(item.name),
	})

	// Playlists key rows by `PlaylistEntry.id`, exact under duplicate tracks; every
	// other view has one row per track, so the track id stands in. Branching here
	// rather than per row, since only a refetch can change the shape.
	const rows = $derived.by((): TrackRows => {
		const value = tracks

		return 'entries' in value
			? playlistEntryRows(() => value.entries)
			: trackIdRows(() => value.trackIds)
	})

	const tracksSource = createTrackRowsSource(() => rows, {
		queueOrigin: () => queueOrigin,
	})
</script>

{#if !(isWideLayout.current && main.librarySplitLayoutEnabled)}
	<Header title={data.singularTitle()} />
{/if}

<div class="@container flex grow flex-col px-4 pb-4">
	<section
		class={[
			'flex w-full flex-col gap-5 py-5 @2xl:flex-row @2xl:items-center',
			slug === 'artists' ? 'artist-header' : '',
		]}
	>
		{#if slug === 'albums'}
			<AnimatedArtwork
				artist={(item as AlbumData).artists.filter((value) => value && !value.startsWith('~') && !value.includes('unknown')).join(', ')}
				album={(item as AlbumData).name}
				src={artworkSrc()}
				alt={item.name}
				fallbackIcon="album"
				class="mx-auto aspect-square w-full max-w-64 shrink-0 rounded-2xl @2xl:mx-0 @2xl:w-56"
			/>
		{:else if slug === 'artists'}
			<div class="mx-auto grid aspect-square w-40 shrink-0 place-items-center rounded-full bg-surfaceContainerHigh @2xl:mx-0 @2xl:size-48">
				<Icon type="person" class="size-20 text-onSurfaceVariant" />
			</div>
		{:else}
			<Artwork
				src={artworkSrc()}
				fallbackIcon="playlist"
				class="mx-auto h-49 shrink-0 rounded-2xl"
			/>
		{/if}

		<div class="flex min-w-0 grow flex-col justify-center gap-2 text-center @2xl:text-left">
			<div class="text-label-md font-medium uppercase tracking-wide text-onSurfaceVariant">
				{slug === 'artists' ? 'Artist' : slug === 'albums' ? 'Album' : 'Playlist'}
			</div>
			<h1 class="text-headline-large font-semibold tracking-tight text-onSurface">
				{formatNameOrUnknown(item.name)}
			</h1>
			{#if description}
				<div class="text-body-md text-onSurfaceVariant">{description}</div>
			{/if}
			{#if artists}
				<div class="text-body-lg text-onSurfaceVariant">{artists}</div>
			{/if}
			<div class="text-body-sm text-onSurfaceVariant">
				{#if slug === 'albums' && (item as AlbumData).year !== UNKNOWN_ITEM}
					{(item as AlbumData).year} ·
				{/if}
				{m.libraryTracksCount({ count: rows.count })}
			</div>

			<div class="mt-3 flex flex-wrap items-center justify-center gap-2 @2xl:justify-start">
				<Button
					kind="filled"
					class="min-w-28"
					disabled={rows.count === 0}
					onclick={() => player.playFrom(0, rows.trackIds(), queueOrigin)}
				>
					<Icon type="play" />
					{m.play()}
				</Button>
				<Button
					kind="outlined"
					disabled={rows.count === 0}
					onclick={() => player.playFrom('shuffle', rows.trackIds(), queueOrigin)}
				>
					<Icon type="shuffle" />
					{m.shuffle()}
				</Button>
				{#if isYouTubeMusicPlaylist}
					<Button
						kind="outlined"
						disabled={downloadingPlaylist || rows.count === 0}
						onclick={downloadPlaylistOffline}
					>
						<Icon type="download" />
						{downloadingPlaylist
							? `Downloading ${playlistDownloadProgress.completed}/${playlistDownloadProgress.total}`
							: 'Download playlist'}
					</Button>
				{/if}
				{#if menuItems}
					<MenuButton tooltip={m.more()} menuItems={() => menuItems} />
				{/if}
			</div>
		</div>
	</section>

	<TracksListContainer
		source={tracksSource}
		predefinedMenuItems={{
			viewAlbum: slug !== 'albums',
			viewArtist: slug !== 'artists',
			addToFavorites: !isFavoritesView,
			removeFromFavorites: isFavoritesView,
		}}
		menuItems={slug === 'playlists' ? playlistTrackMenuItems : undefined}
	/>
</div>
