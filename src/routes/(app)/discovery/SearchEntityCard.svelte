<script lang="ts">
	import { ripple } from '#lib/attachments/ripple.ts'
	import Button from '#lib/components/Button.svelte'
	import Icon from '#lib/components/icon/Icon.svelte'
	import type { InnerTubeSearchEntity } from '#lib/discovery/innertube.ts'
	import type { DiscoverySearchKind, DiscoveryStore } from './discovery-store.svelte.ts'

	interface Props {
		entity: InnerTubeSearchEntity
		kind: Exclude<DiscoverySearchKind, 'songs'>
		store: DiscoveryStore
	}

	const { entity, kind, store }: Props = $props()

	const runRelatedSearch = () => store.searchRelated(entity.title)
</script>

{#if kind === 'playlists'}
	<article
		class="flex min-w-0 flex-col gap-4 rounded-3xl border border-outlineVariant/35 bg-surfaceContainerLow p-4 sm:p-5"
	>
		<div class="flex min-w-0 items-center gap-4">
			<div class="size-16 shrink-0 overflow-hidden rounded-2xl bg-surfaceContainerHighest">
				{#if entity.thumbnail}
					<img src={entity.thumbnail} alt="" loading="lazy" class="size-full object-cover">
				{:else}
					<div class="flex size-full items-center justify-center text-onSurfaceVariant">
						<Icon type="playlist" />
					</div>
				{/if}
			</div>
			<div class="min-w-0">
				<h3 class="truncate text-title-md font-semibold text-onSurface">{entity.title}</h3>
				{#if entity.subtitle}
					<p class="mt-1 truncate text-body-sm text-onSurfaceVariant">{entity.subtitle}</p>
				{/if}
			</div>
		</div>
		<Button
			kind="toned"
			class="w-full"
			disabled={store.isImportingPlaylist(entity)}
			onclick={() => void store.importPlaylist(entity)}
		>
			{store.isImportingPlaylist(entity) ? m.discoveryImportingPlaylist() : m.discoveryImportPlaylist()}
		</Button>
	</article>
{:else}
	<button
		type="button"
		aria-label={m.discoverySearchRelated({ name: entity.title })}
		class="interactable flex min-w-0 items-center gap-4 rounded-3xl border border-outlineVariant/35 bg-surfaceContainerLow p-4 text-left transition-colors hover:bg-surfaceContainerHigh sm:p-5"
		{@attach ripple()}
		onclick={runRelatedSearch}
	>
		<div
			class={[
				'size-16 shrink-0 overflow-hidden bg-surfaceContainerHighest',
				kind === 'artists' ? 'rounded-full' : 'rounded-2xl',
			]}
		>
			{#if entity.thumbnail}
				<img src={entity.thumbnail} alt="" loading="lazy" class="size-full object-cover">
			{:else}
				<div class="flex size-full items-center justify-center text-onSurfaceVariant">
					<Icon type={kind === 'artists' ? 'person' : 'album'} />
				</div>
			{/if}
		</div>
		<div class="min-w-0">
			<h3 class="truncate text-title-md font-semibold text-onSurface">{entity.title}</h3>
			{#if entity.subtitle}
				<p class="mt-1 truncate text-body-sm text-onSurfaceVariant">{entity.subtitle}</p>
			{/if}
		</div>
	</button>
{/if}
