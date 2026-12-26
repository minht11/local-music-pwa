<script lang="ts">
	import IconButton from '#lib/components/IconButton.svelte'
	import { getDatabase } from '#lib/db/database.ts'
	import { onDatabaseChange } from '#lib/db/events.ts'
	import { discoveryDownloads } from '#lib/discovery/download-manager.svelte.ts'
	import type { DiscoverySong } from '#lib/discovery/metadata-cache.ts'
	import { discoveryTrackUuid } from '#lib/discovery/save-track.ts'

	const player = usePlayer()
	const dialogs = useDialogsStore()

	const track = $derived(player.activeTrack)
	const youtubeVideoId = $derived(
		track && track.id < 0 && 'youtubeVideoId' in track ? String(track.youtubeVideoId) : undefined,
	)

	let isDownloaded = $state(false)
	let busyPlaylist = $state(false)

	const downloadState = $derived(
		youtubeVideoId ? discoveryDownloads.getState(youtubeVideoId) : undefined,
	)
	const isDownloading = $derived(
		youtubeVideoId ? discoveryDownloads.isDownloading(youtubeVideoId) : false,
	)

	const refreshDownloadedState = async (videoId: string, cancelled: () => boolean) => {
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
			// IndexedDB may deserialize a stored File as a Blob. A metadata-only
			// placeholder is therefore a zero-byte Blob, not necessarily a File.
			isDownloaded = Boolean(saved?.file instanceof Blob && saved.file.size > 0)
		} catch {
			if (!cancelled()) {
				isDownloaded = false
			}
		}
	}

	$effect(() => {
		const videoId = youtubeVideoId
		if (!videoId) {
			isDownloaded = false
			return
		}
		let cancelled = false
		void refreshDownloadedState(videoId, () => cancelled)
		const unsubscribe = onDatabaseChange((changes) => {
			if (changes.some((c) => c.storeName === 'tracks')) {
				void refreshDownloadedState(videoId, () => cancelled)
			}
		})
		return () => {
			cancelled = true
			unsubscribe()
		}
	})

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

	const handleDownload = async () => {
		const song = toDiscoverySong()
		if (!song || isDownloading) {
			return
		}
		try {
			const res = await discoveryDownloads.ensureTrackInLibrary(song)
			await refreshDownloadedState(song.videoId, () => false)
			snackbar({
				id: `discovery-dl-${song.videoId}`,
				message: res.alreadyDownloaded
					? m.discoveryAlreadyInLibrary()
					: m.discoveryDownloadedToLibrary(),
			})
		} catch (error) {
			snackbar({
				id: `discovery-dl-err-${song.videoId}`,
				message: error instanceof Error ? error.message : m.errorUnexpected(),
				duration: 6000,
			})
		}
	}

	const handleAddToPlaylist = async () => {
		const song = toDiscoverySong()
		if (!song || busyPlaylist) {
			return
		}
		busyPlaylist = true
		try {
			const res = await discoveryDownloads.ensureTrackInLibrary(song)
			await refreshDownloadedState(song.videoId, () => false)
			dialogs.openDialog('addToPlaylist', [res.trackId])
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
	<IconButton
		icon={isDownloading ? 'cached' : isDownloaded ? 'check' : 'download'}
		tooltip={isDownloading
			? `${Math.round(downloadState?.progress ?? 0)}%`
			: isDownloaded
				? m.discoverySavedOffline()
				: m.discoveryDownload()}
		disabled={isDownloading}
		class={isDownloading ? '[&_svg]:animate-spin' : undefined}
		onclick={handleDownload}
	/>
{/if}
