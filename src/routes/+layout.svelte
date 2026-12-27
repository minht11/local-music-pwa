
<script lang="ts">
	import 'noph-ui/defaultTheme'
	import { page } from '$app/state'
	import { MainStore } from '#lib/stores/main/store.svelte.ts'
	import { setMainStoreContext } from '#lib/stores/main/use-store.ts'
	import { setupAppViewTransitions } from '#lib/view-transitions.svelte.ts'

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
