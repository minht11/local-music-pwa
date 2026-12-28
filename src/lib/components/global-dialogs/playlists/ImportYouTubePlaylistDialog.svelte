<script lang="ts" module>
	import CommonDialog from '#lib/components/dialog/CommonDialog.svelte'
	import type { DialogOpenAccessor } from '#lib/components/dialog/Dialog.svelte'

	export interface ImportYouTubePlaylistDialogProps {
		open: DialogOpenAccessor<boolean>
	}
</script>

<script lang="ts">
	import TextField from '#lib/components/TextField.svelte'
	import { importYouTubeMusicPlaylist } from '#lib/discovery/playlist-import.ts'

	let { open }: ImportYouTubePlaylistDialogProps = $props()
	let playlistUrl = $state('')
	let busy = $state(false)
	let error = $state('')

	const onSubmitHandler = async (event: SubmitEvent) => {
		if (busy) return

		const formData = new FormData(event.target as HTMLFormElement)
		const value = String(formData.get('playlistUrl') ?? '')
		busy = true
		error = ''

		try {
			const imported = await importYouTubeMusicPlaylist(value)
			snackbar({
				id: `youtube-playlist-import-${imported.playlistId}`,
				message: `Imported ${imported.importedCount} tracks into "${imported.name}".`,
			})
			playlistUrl = ''
			open.close()
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Could not import this playlist.'
		} finally {
			busy = false
		}
	}
</script>

<CommonDialog
	{open}
	icon="playlist"
	title="Import from YouTube Music"
	buttons={() => [
		{ title: m.libraryCancel() },
		{
			title: busy ? 'Importing…' : 'Import playlist',
			type: 'submit',
		},
	]}
	onsubmit={onSubmitHandler}
>
	<div class="flex flex-col gap-3">
		<TextField
			bind:value={playlistUrl}
			name="playlistUrl"
			placeholder="Paste a public YouTube Music playlist link"
			required
		/>
		<p class="text-body-sm text-onSurfaceVariant">
			Tracks are added to your Library with their metadata and can be streamed online. Audio is only saved offline when you choose Download playlist.
		</p>
		{#if busy}
			<p class="text-body-sm text-onSurfaceVariant">Importing playlist metadata…</p>
		{/if}
		{#if error}
			<p role="alert" class="text-body-sm text-error">{error}</p>
		{/if}
	</div>
</CommonDialog>
