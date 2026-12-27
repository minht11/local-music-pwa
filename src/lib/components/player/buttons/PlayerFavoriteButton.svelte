<script lang="ts">
	import FavoriteButton from '#lib/components/FavoriteButton.svelte'
	import IconButton from '#lib/components/IconButton.svelte'
	import { getDatabase } from '#lib/db/database.ts'
	import { onDatabaseChange } from '#lib/db/events.ts'
		import { discoveryTrackUuid, saveDiscoveryTrack } from '#lib/discovery/save-track.ts'
	import { FAVORITE_PLAYLIST_ID, toggleFavoriteTrack } from '#lib/library/playlists-actions.ts'

	const player = usePlayer()
	const track = $derived(player.activeTrack)
	const youtubeVideoId = $derived(
		track && track.id < 0 && 'youtubeVideoId' in track ? String(track.youtubeVideoId) : undefined,
	)
	let savedTrackId = $state<number | null>(null)
	let externalFavorite = $state(false)
	let saving = $state(false)

	const refreshFavoriteState = async (videoId: string, cancelled: () => boolean) => {
		try {
			const db = await getDatabase()
			const saved = await db.getFromIndex(
				'tracks',
				'uuid',
				discoveryTrackUuid({ source: 'youtube', id: videoId }),
			)
			if (cancelled()) {
				return
			}
			savedTrackId = saved?.id ?? null
			if (!saved) {
				externalFavorite = false
				return
			}
			const favorite = await db.getFromIndex('playlistEntries', 'playlistTrack', [
				FAVORITE_PLAYLIST_ID,
				saved.id,
			])
			if (!cancelled()) {
				externalFavorite = Boolean(favorite)
			}
		} catch {
			if (!cancelled()) {
				savedTrackId = null
				externalFavorite = false
			}
		}
	}

	$effect(() => {
		const videoId = youtubeVideoId
		if (!videoId) {
			savedTrackId = null
			externalFavorite = false
			return
		}

		let isCancelled = false
		void refreshFavoriteState(videoId, () => isCancelled)

		const unsubscribe = onDatabaseChange((changes) => {
			if (changes.some((c) => c.storeName === 'playlistEntries' || c.storeName === 'tracks')) {
				void refreshFavoriteState(videoId, () => isCancelled)
			}
		})

		return () => {
			isCancelled = true
			unsubscribe()
		}
	})

	const toggleExternalFavorite = async () => {
		if (!youtubeVideoId || saving || !track) {
			return
		}
		saving = true
		try {
			let trackId = savedTrackId
			if (trackId === null) {
				const saved = await saveDiscoveryTrack({
					videoId: youtubeVideoId,
					title: track.name,
					artist: track.artists?.join(', ') || 'Unknown artist',
					album: track.album || 'Single',
					artwork: player.artworkSrc || '',
					duration: track.duration,
					audioData: '',
					mimeType: 'audio/mp4',
					extension: 'm4a',
					year: track.year || undefined,
					genre: track.genre?.[0],
					isExplicit: false,
				})
				trackId = saved.trackId
				savedTrackId = trackId
			}

			const wasFavorite = externalFavorite
			const success = await toggleFavoriteTrack(wasFavorite, trackId)
			if (success) {
				externalFavorite = !wasFavorite
				snackbar({
					id: `discovery-fav-${youtubeVideoId}`,
					message: wasFavorite ? m.discoveryRemovedFromFavorites() : m.discoveryAddedToFavorites(),
					controls: {
						label: m.discoveryUndo(),
						action: () => {
							void toggleFavoriteTrack(!wasFavorite, trackId).then((ok) => {
								if (ok) {
									externalFavorite = wasFavorite
								}
							})
						},
					},
				})
			}
		} catch (error) {
			snackbar.unexpectedError(error)
		} finally {
			saving = false
		}
	}
</script>

{#if track && youtubeVideoId}
	<IconButton
		icon={externalFavorite ? 'favorite' : 'favoriteOutline'}
		tooltip={externalFavorite ? m.trackRemoveFromFavorites() : m.trackAddToFavorites()}
		disabled={saving}
		onclick={toggleExternalFavorite}
	/>
{:else if track}
	<FavoriteButton trackId={track.id} favorite={track.favorite} />
{/if}
