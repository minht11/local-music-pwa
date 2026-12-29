<script lang="ts">
	import IconButton from '#lib/components/IconButton.svelte'
	import type { DiscoverySong } from '#lib/discovery/song.ts'
	import type { DiscoveryStore } from './discovery-store.svelte.ts'

	interface Props {
		song: DiscoverySong
		store: DiscoveryStore
	}

	const { song, store }: Props = $props()

	const dialogs = useDialogsStore()
	const menu = useMenu()

	const isFavorite = $derived(store.getLibraryState(song)?.isFavorite ?? false)
	const favoriteLabel = $derived(
		isFavorite ? m.trackRemoveFromFavorites() : m.trackAddToFavorites(),
	)

	const addToPlaylist = async () => {
		const trackId = await store.saveForPlaylist(song)
		if (trackId !== undefined) {
			dialogs.openDialog('addToPlaylist', [trackId])
		}
	}

	const openMenu = (event: MouseEvent) => {
		menu.showFromEvent(
			event,
			[
				{ label: m.play(), action: () => void store.play(song) },
				{ label: m.playerPlayNext(), action: () => store.enqueue(song, 'next') },
				{ label: m.playerAddToQueue(), action: () => store.enqueue(song, 'last') },
				{ separator: true },
				{ label: favoriteLabel, action: () => void store.toggleFavorite(song) },
				{ label: m.libraryAddToPlaylist(), action: () => void addToPlaylist() },
				{ separator: true },
				{
					label: m.discoveryRefreshMetadata(),
					action: () => void store.refreshMetadata(song),
				},
			],
			{ anchor: true, preferredAlignment: { horizontal: 'right', vertical: 'bottom' } },
		)
	}
</script>

<IconButton
	icon={isFavorite ? 'favorite' : 'favoriteOutline'}
	tooltip={favoriteLabel}
	disabled={store.isBusy(song)}
	class={isFavorite ? 'text-primary!' : undefined}
	onclick={() => void store.toggleFavorite(song)}
/>
<IconButton
	icon="addPlaylist"
	tooltip={m.libraryAddToPlaylist()}
	disabled={store.isBusy(song)}
	onclick={() => void addToPlaylist()}
/>
<IconButton icon="moreVertical" tooltip={m.moreOptions()} onclick={openMenu} />
