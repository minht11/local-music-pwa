<script lang="ts">
	import { goto } from '$app/navigation'
	import { resolve } from '$app/paths'
	import IconButton from './IconButton.svelte'

	interface Props {
		class?: ClassValue
	}

	const { class: className }: Props = $props()

	const canGoBack = () => {
		if (window.navigation !== undefined) {
			return window.navigation.canGoBack
		}

		// This will not be a reliable check, but better than nothing
		return window.history.length > 1
	}

	const handleBackClick = () => {
		if (canGoBack()) {
			window.history.back()
		} else {
			void goto(resolve('/(app)/library/[[slug=libraryEntities]]', { slug: 'tracks' }))
		}
	}
</script>

<IconButton tooltip={m.goBack()} icon="backArrow" class={className} onclick={handleBackClick} />
