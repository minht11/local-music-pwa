<script lang="ts">
	import 'noph-ui/defaultTheme'
	import { page } from '$app/state'
	import { setupAppViewTransitions } from '#lib/components/view-transitions.svelte.ts'
	import { MainStore } from '#lib/stores/main/store.svelte.ts'
	import { setMainStoreContext } from '#lib/stores/main/use-store.ts'

	const { children } = $props()

	const mainStore = setMainStoreContext(new MainStore())
	setupAppViewTransitions(() => mainStore.isReducedMotion)

	$effect(() => {
		if (page.data.htmlOverflow === 'auto') {
			document.documentElement.style.overflowY = 'auto'
		} else {
			document.documentElement.style.overflowY = ''
		}
	})
</script>

{@render children()}
