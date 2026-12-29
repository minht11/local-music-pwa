<script lang="ts">
	import { flip } from 'svelte/animate'
	import { snackbarItems } from '#lib/notifications/store.svelte.ts'
	import Snackbar from './Snackbar.svelte'

	const dismissHandler = (id: string) => {
		const index = snackbarItems.findIndex((item) => item.id === id)

		if (index !== -1) {
			snackbarItems.splice(index, 1)
		}
	}
</script>

{#if snackbarItems.length > 0}
	{#each snackbarItems as item (item.id)}
		<div class="pointer-events-auto top-auto col-3" animate:flip={{ duration: 140 }}>
			<Snackbar {...item} ondismiss={dismissHandler} />
		</div>
	{/each}
{/if}
