<script lang="ts">
	import { ripple } from '#lib/attachments/ripple.ts'
	import { tooltip } from '#lib/attachments/tooltip.ts'
	import Icon from '#lib/components/icon/Icon.svelte'
	import type { DiscoverySong } from '#lib/discovery/song.ts'
	import { formatDuration } from '#lib/helpers/utils/format-duration.ts'
	import type { DiscoveryStore } from './discovery-store.svelte.ts'
	import ExplicitBadge from './ExplicitBadge.svelte'
	import SongActions from './SongActions.svelte'
	import SongArtwork from './SongArtwork.svelte'

	interface Props {
		song: DiscoverySong
		position: number
		store: DiscoveryStore
	}

	const { song, position, store }: Props = $props()

	const isActive = $derived(store.isActive(song))
	const play = () => void store.play(song)
</script>

<div
	role="listitem"
	class={[
		'group flex items-center gap-3 rounded-2xl px-3 py-2.5 transition-colors',
		isActive
			? 'bg-secondaryContainer/70 text-onSecondaryContainer'
			: 'bg-surfaceContainerLow/70 hover:bg-surfaceContainer',
	]}
>
	<span
		class="hidden w-6 shrink-0 text-center text-label-md font-medium text-onSurfaceVariant tabular-nums sm:block"
	>
		{position}
	</span>

	<button
		type="button"
		class="interactable relative size-13 shrink-0 overflow-hidden rounded-xl bg-surfaceContainerHigh"
		aria-label={m.trackPlay({ name: song.title })}
		{@attach ripple()}
		onclick={play}
	>
		<SongArtwork src={song.artwork} iconClass="size-6" />
		<div
			class={[
				'absolute inset-0 flex items-center justify-center bg-scrim/40 text-white transition-opacity',
				isActive ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
			]}
		>
			<Icon type={store.isPlaying(song) ? 'pause' : 'play'} class="size-6" />
		</div>
	</button>

	<button type="button" class="flex min-w-0 flex-1 flex-col text-left" onclick={play}>
		<div class="flex items-center gap-2">
			<span class="truncate text-body-lg font-medium text-onSurface">{song.title}</span>
			{#if song.isExplicit}
				<ExplicitBadge />
			{/if}
			{#if store.isEnriching(song)}
				<Icon type="cached" class="size-3.5 shrink-0 animate-spin text-onSurfaceVariant" />
			{/if}
		</div>
		<div class="truncate text-body-sm text-onSurfaceVariant">
			{[song.artist, song.album, song.year].filter(Boolean).join(' · ')}
		</div>
	</button>

	<div class="hidden items-center gap-2 sm:flex">
		{#if store.getLibraryState(song)?.isDownloaded}
			<span
				class="inline-flex items-center gap-1 rounded-full bg-surfaceContainerHigh px-2.5 py-1 text-label-sm text-onSurfaceVariant"
				{@attach tooltip(m.discoverySavedOffline())}
			>
				<Icon type="check" class="size-3.5 text-primary" />
				{m.discoveryOffline()}
			</span>
		{/if}
		{#if song.duration > 0}
			<span class="w-11 text-right text-label-md text-onSurfaceVariant tabular-nums">
				{formatDuration(song.duration / 1000)}
			</span>
		{/if}
	</div>

	<div class="flex shrink-0 items-center gap-0.5">
		<SongActions {song} {store} />
	</div>
</div>
