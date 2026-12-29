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
		if (busy) {
			return
		}

		const formData = new FormData(event.target as HTMLFormElement)
		const value = String(formData.get('playlistUrl') ?? '')
		busy = true
		error = ''

		try {
			const imported = await importYouTubeMusicPlaylist(value)
			snackbar({
				id: `youtube-playlist-import-${imported.playlistId}`,
				message: m.youtubeImportDone({
					count: imported.importedCount,
					name: imported.name,
				}),
			})
			playlistUrl = ''
			open.close()
		} catch (cause) {
			error = cause instanceof Error ? cause.message : m.youtubeImportErrorGeneric()
		} finally {
			busy = false
		}
	}
</script>

<CommonDialog
	{open}
	icon="playlist"
	title={m.youtubeImportTitle()}
	buttons={() => [
		{ title: m.libraryCancel() },
		{
			title: busy ? m.youtubeImportInProgress() : m.youtubeImportSubmit(),
			type: 'submit',
		},
	]}
	onsubmit={onSubmitHandler}
>
	<div class="flex flex-col gap-3">
		<TextField
			bind:value={playlistUrl}
			name="playlistUrl"
			placeholder={m.youtubeImportPlaceholder()}
			required
		/>
		<p class="text-body-sm text-onSurfaceVariant">
			{m.youtubeImportExplanation()}
		</p>
		{#if error}
			<p role="alert" class="text-body-sm text-error">{error}</p>
		{/if}
	</div>
</CommonDialog>
