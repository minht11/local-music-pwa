<script lang="ts" module>
	import { browser } from '$app/env'
	export interface HeaderProps {
		children?: Snippet
		title?: string
		noBackButton?: boolean
		/** @default 'fixed' */
		mode?: 'fixed' | 'sticky'
		class?: (isElevated: boolean) => ClassValue
	}
</script>

<script lang="ts">
	import BackButton from './BackButton.svelte'

	const { children, title, noBackButton, mode = 'fixed', class: className }: HeaderProps = $props()

	const isFixed = $derived(mode === 'fixed')

	let scrollThresholdEl = $state<HTMLDivElement>()
	let isScrolled = $state(false)

	if (browser) {
		const io = new IntersectionObserver(
			([entry]) => {
				isScrolled = !entry?.isIntersecting
			},
			{ threshold: 0 },
		)

		$effect(() => {
			if (scrollThresholdEl) {
				io.observe(scrollThresholdEl)
			}

			return () => {
				io.disconnect()
			}
		})
	}
</script>

<div bind:this={scrollThresholdEl} class="h-0 w-full" inert></div>

{#if isFixed}
	<div class="h-(--app-header-height) shrink-0" aria-hidden="true"></div>
{/if}

<header
	class={[
		'inset-x-0 top-0 z-10 flex h-(--app-header-height) shrink-0 border-b transition-[background-color,border-color] duration-200 ease-in-out pt-(--safe-area-inset-top) safe-area-x',
		isScrolled
			? 'border-outlineVariant/25 bg-surfaceContainer/95 backdrop-blur-md'
			: 'border-transparent bg-surface/85 backdrop-blur-sm',
		isFixed ? 'fixed' : 'sticky',
		className?.(isScrolled),
	]}
>
	<div
		class="relative mx-auto flex w-full max-w-(--app-max-content-width) items-center justify-end gap-2 pr-2 pl-6"
	>
		{#if !noBackButton}
			<BackButton class={[!title && 'mr-auto']} />
		{/if}

		{#if title}
			<div class="mr-auto text-title-lg">{title}</div>
		{/if}

		{@render children?.()}
	</div>
</header>
