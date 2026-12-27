<script lang="ts">
	import IconButton from '#lib/components/IconButton.svelte'
	import type { DiscoverySong } from '#lib/discovery/metadata-cache.ts'
	import { discoveryTrackUuid, saveDiscoveryTrack } from '#lib/discovery/save-track.ts'

	const player = usePlayer()
	const dialogs = useDialogsStore()

	const track = $derived(player.activeTrack)
	const youtubeVideoId = $derived(
		track && track.id < 0 && 'youtubeVideoId' in track ? String(track.youtubeVideoId) : undefined,
	)

	let busyPlaylist = $state(false)

	const toDiscoverySong = (): DiscoverySong | null => {
		if (!(track && youtubeVideoId)) {
			return null
		}
		return {
			trackId: youtubeVideoId,
			videoId: youtubeVideoId,
			title: track.name,
			artist: track.artists?.join(', ') || 'Unknown artist',
			album: track.album || 'Single',
			artwork: player.artworkSrc || '',
			duration: track.duration,
			year: track.year || undefined,
			genre: track.genre?.[0],
			isExplicit: false,
		}
	}


	const handleAddToPlaylist = async () => {
		const song = toDiscoverySong()
		if (!song || busyPlaylist) {
			return
		}
		busyPlaylist = true
		try {
			const trackId = await saveDiscoveryTrack({ ...song, audioData: '', mimeType: 'audio/mp4', extension: 'm4a' })
			dialogs.openDialog('addToPlaylist', [trackId])
		} catch (error) {
			snackbar({
				id: `discovery-pl-err-${song.videoId}`,
				message: error instanceof Error ? error.message : m.errorUnexpected(),
				duration: 6000,
			})
		} finally {
			busyPlaylist = false
		}
	}
</script>

{#if youtubeVideoId}
	<IconButton
		icon="addPlaylist"
		tooltip={m.libraryAddToPlaylist()}
		disabled={busyPlaylist}
		onclick={handleAddToPlaylist}
	/>
{/if}
