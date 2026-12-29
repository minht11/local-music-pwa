<script lang="ts">
	import FavoriteButton from '#lib/components/FavoriteButton.svelte'
	import IconButton from '#lib/components/IconButton.svelte'
	import { onDatabaseChange } from '#lib/db/events.ts'
	import { getDiscoveryTrackStates, saveDiscoverySong } from '#lib/discovery/save-track.ts'
	import { songFromTrack } from '#lib/discovery/song.ts'
	import { toggleFavoriteTrack } from '#lib/library/playlists-actions.ts'

	const player = usePlayer()
	const track = $derived(player.activeTrack)
	const externalTrack = $derived(track && 'youtubeVideoId' in track ? track : undefined)
	const videoId = $derived(externalTrack?.youtubeVideoId)

	let isExternalFavorite = $state(false)
	let isSaving = $state(false)

	$effect(() => {
		const id = videoId
		isExternalFavorite = false
		if (!id) {
			return
		}

		let isCancelled = false
		const refresh = async () => {
			try {
				const states = await getDiscoveryTrackStates([id])
				if (!isCancelled) {
					isExternalFavorite = states.get(id)?.isFavorite ?? false
				}
			} catch (error) {
				console.warn('Failed to read the favorite state of a streamed track', error)
			}
		}

		void refresh()
		const unsubscribe = onDatabaseChange((changes) => {
			if (
				changes.some(({ storeName }) => storeName === 'playlistEntries' || storeName === 'tracks')
			) {
				void refresh()
			}
		})

		return () => {
			isCancelled = true
			unsubscribe()
		}
	})

	const toggleExternalFavorite = async () => {
		if (!externalTrack || isSaving) {
			return
		}

		const { youtubeVideoId } = externalTrack
		const wasFavorite = isExternalFavorite
		isSaving = true
		try {
			const trackId = await saveDiscoverySong(songFromTrack(externalTrack, youtubeVideoId))
			if (!(await toggleFavoriteTrack(wasFavorite, trackId))) {
				return
			}

			snackbar({
				id: `discovery-fav-${youtubeVideoId}`,
				message: wasFavorite ? m.discoveryRemovedFromFavorites() : m.discoveryAddedToFavorites(),
				controls: {
					label: m.discoveryUndo(),
					action: () => void toggleFavoriteTrack(!wasFavorite, trackId),
				},
			})
		} catch (error) {
			snackbar.unexpectedError(error)
		} finally {
			isSaving = false
		}
	}
</script>

{#if externalTrack}
	<IconButton
		icon={isExternalFavorite ? 'favorite' : 'favoriteOutline'}
		tooltip={isExternalFavorite ? m.trackRemoveFromFavorites() : m.trackAddToFavorites()}
		disabled={isSaving}
		onclick={toggleExternalFavorite}
	/>
{:else if track}
	<FavoriteButton trackId={track.id} favorite={track.favorite} />
{/if}
