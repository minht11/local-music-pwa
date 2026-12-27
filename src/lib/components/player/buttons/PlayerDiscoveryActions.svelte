<script lang="ts">
	import IconButton from '#lib/components/IconButton.svelte'
	import type { DiscoverySong } from '#lib/discovery/metadata-cache.ts'
	import { saveDiscoveryTrack } from '#lib/discovery/save-track.ts'

	const player = usePlayer()
	const dialogs = useDialogsStore()

	const track = $derived(player.activeTrack)
	const youtubeVideoId = $derived.by(() => {
		if (!track) return undefined

		if ('youtubeVideoId' in track && typeof track.youtubeVideoId === 'string') {
			return track.youtubeVideoId
		}

		const prefix = 'discovery:youtube:'
		return track.uuid.startsWith(prefix) ? track.uuid.slice(prefix.length) : undefined
	})

	let busyPlaylist = $state(false)

	const toDiscoverySong = (): DiscoverySong | null => {
		if (!track || !youtubeVideoId) return null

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
		if (!track || busyPlaylist) return

		// Library tracks already have a stable database ID. Use it directly so
		// local files and previously saved Discovery tracks open the same picker.
		if (track.id > 0) {
			dialogs.openDialog('addToPlaylist', [track.id])
			return
		}

		const song = toDiscoverySong()
		if (!song) return

		busyPlaylist = true
		try {
			// A live YouTube result has no library ID yet. Save metadata only; the
			// playlist action must never download or cache its audio.
			const trackId = await saveDiscoveryTrack({
				id: song.videoId,
				source: 'youtube',
				name: song.title,
				artist: song.artist,
				album: song.album,
				artwork: song.artwork || undefined,
				duration: song.duration / 1000,
				year: song.year,
				genre: song.genre,
				audioData: '',
				mimeType: 'audio/mp4',
				extension: 'm4a',
			})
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

{#if track && (track.id > 0 || youtubeVideoId)}
	<IconButton
		icon="addPlaylist"
		tooltip={m.libraryAddToPlaylist()}
		disabled={busyPlaylist}
		onclick={handleAddToPlaylist}
	/>
{/if}
