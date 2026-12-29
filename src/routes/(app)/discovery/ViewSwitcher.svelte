<script lang="ts">
	import { ripple } from '#lib/attachments/ripple.ts'
	import Icon from '#lib/components/icon/Icon.svelte'
	import { DISCOVERY_CATEGORY_IDS, getCategoryLabel } from './categories.ts'
	import type { DiscoveryStore } from './discovery-store.svelte.ts'

	const { store }: { store: DiscoveryStore } = $props()

	const isSavedSelected = $derived(store.activeTab === 'saved')
</script>

<div class="flex flex-wrap items-center gap-2" role="group" aria-label={m.discoveryViews()}>
	<button
		type="button"
		aria-pressed={isSavedSelected}
		class={[
			'interactable inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-label-lg font-medium transition-colors',
			isSavedSelected
				? 'bg-secondaryContainer text-onSecondaryContainer'
				: 'bg-surfaceContainerHigh text-onSurfaceVariant hover:bg-surfaceContainerHighest',
		]}
		{@attach ripple()}
		onclick={store.showSaved}
	>
		<Icon type="favorite" class="size-4" />
		{m.discoverySavedTab()}
		{#if store.savedCount > 0}
			<span class="rounded-full bg-surface/60 px-1.5 py-0.5 text-label-sm">{store.savedCount}</span>
		{/if}
	</button>

	{#each DISCOVERY_CATEGORY_IDS as category (category)}
		{@const isSelected = !isSavedSelected && store.category === category}
		<button
			type="button"
			aria-pressed={isSelected}
			class={[
				'interactable rounded-full px-4 py-2 text-label-lg font-medium transition-colors',
				isSelected
					? 'bg-primaryContainer text-onPrimaryContainer'
					: 'bg-surfaceContainerLow text-onSurfaceVariant hover:bg-surfaceContainerHigh',
			]}
			{@attach ripple()}
			onclick={() => store.selectCategory(category)}
		>
			{getCategoryLabel(category)}
		</button>
	{/each}
</div>
