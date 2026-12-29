<script lang="ts">
	import Icon from '#lib/components/icon/Icon.svelte'
	import { importLegacyFiles } from '#lib/library/scan-actions/directories.ts'
	import { isSupportedFile } from '#lib/platform/file-system.ts'

	/** Moving over nested elements fires enter and leave events for each one of them. */
	let depth = $state(0)

	/** Dragging text or links within the page is none of our business. */
	const forFiles = (handler: (transfer: DataTransfer) => void) => (event: DragEvent) => {
		const { dataTransfer } = event
		if (!dataTransfer?.types.includes('Files')) {
			return
		}

		event.preventDefault()
		handler(dataTransfer)
	}

	const handleDrop = (transfer: DataTransfer) => {
		depth = 0
		const files = Array.from(transfer.files).filter((file) => isSupportedFile(file.name))
		if (files.length > 0) {
			void importLegacyFiles(files)
		} else {
			snackbar(m.libraryDropUnsupported())
		}
	}
</script>

<svelte:window
	ondragenter={forFiles(() => {
		depth += 1
	})}
	ondragover={forFiles((transfer) => {
		transfer.dropEffect = 'copy'
	})}
	ondragleave={forFiles(() => {
		depth = Math.max(0, depth - 1)
	})}
	ondrop={forFiles(handleDrop)}
/>

{#if depth > 0}
	<div
		class="pointer-events-none fixed inset-0 z-50 grid place-items-center bg-surface/75 p-6 backdrop-blur-sm"
	>
		<div
			class="flex w-full max-w-md flex-col items-center gap-3 rounded-3xl border-2 border-dashed border-primary bg-surfaceContainerHigh px-8 py-12 text-center shadow-xl"
		>
			<Icon type="folder" class="size-12 text-primary" />
			<div class="text-title-lg">{m.libraryDropTitle()}</div>
			<div class="text-body-md text-onSurfaceVariant">{m.libraryDropDescription()}</div>
		</div>
	</div>
{/if}
