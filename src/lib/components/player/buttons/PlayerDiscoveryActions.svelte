<script lang="ts">
	import IconButton from '#lib/components/IconButton.svelte'
	import { saveDiscoverySong } from '#lib/discovery/save-track.ts'
	import { songFromTrack } from '#lib/discovery/song.ts'

	const player = usePlayer()
	const dialogs = useDialogsStore()

	const track = $derived(player.activeTrack)

	let isSaving = $state(false)

	const addToPlaylist = async () => {
		if (!track || isSaving) {
			return
		}

		isSaving = true
		try {
			// Playlists reference library tracks, so the metadata of a streamed one is saved first.
			const trackId =
				'youtubeVideoId' in track
					? await saveDiscoverySong(songFromTrack(track, track.youtubeVideoId))
					: track.id
			dialogs.openDialog('addToPlaylist', [trackId])
		} catch (error) {
			snackbar.unexpectedError(error)
		} finally {
			isSaving = false
		}
	}
</script>

{#if track}
	<IconButton
		icon="addPlaylist"
		tooltip={m.libraryAddToPlaylist()}
		disabled={isSaving}
		onclick={addToPlaylist}
	/>
{/if}
