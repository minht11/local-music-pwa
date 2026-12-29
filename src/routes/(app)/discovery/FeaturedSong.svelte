<script lang="ts">
	import { ripple } from '#lib/attachments/ripple.ts'
	import Button from '#lib/components/Button.svelte'
	import Icon from '#lib/components/icon/Icon.svelte'
	import type { DiscoverySong } from '#lib/discovery/song.ts'
	import type { DiscoveryStore } from './discovery-store.svelte.ts'
	import ExplicitBadge from './ExplicitBadge.svelte'
	import SongActions from './SongActions.svelte'
	import SongArtwork from './SongArtwork.svelte'

	interface Props {
		song: DiscoverySong
		store: DiscoveryStore
	}

	const { song, store }: Props = $props()

	const isPlaying = $derived(store.isPlaying(song))
	const playIcon = $derived(isPlaying ? 'pause' : 'play')
	const play = () => void store.play(song)
</script>

<div
	class={[
		'group relative flex flex-col gap-5 overflow-hidden rounded-3xl p-5 transition-colors sm:flex-row sm:items-center',
		store.isActive(song)
			? 'bg-secondaryContainer/70 text-onSecondaryContainer'
			: 'bg-surfaceContainerLow hover:bg-surfaceContainer',
	]}
>
	<button
		type="button"
		class="interactable relative size-36 shrink-0 overflow-hidden rounded-2xl bg-surfaceContainerHigh shadow-md sm:size-40"
		aria-label={m.trackPlay({ name: song.title })}
		{@attach ripple()}
		onclick={play}
	>
		<SongArtwork
			src={song.artwork}
			class="transition-transform duration-300 group-hover:scale-105"
			iconClass="size-12"
		/>
		<div
			class="absolute right-2.5 bottom-2.5 flex size-10 items-center justify-center rounded-full bg-primary text-onPrimary shadow-md"
		>
			<Icon type={playIcon} class="size-5" />
		</div>
	</button>

	<div class="flex min-w-0 flex-1 flex-col gap-2">
		<div class="flex flex-wrap items-center gap-2">
			<span
				class="rounded-full bg-primaryContainer px-2.5 py-0.5 text-label-sm font-semibold text-onPrimaryContainer"
			>
				{m.discoverySpotlight()}
			</span>
			{#if song.isExplicit}
				<ExplicitBadge />
			{/if}
			{#if store.getLibraryState(song)?.isDownloaded}
				<span
					class="inline-flex items-center gap-1 rounded-full bg-surfaceContainerHighest px-2.5 py-0.5 text-label-sm text-onSurfaceVariant"
				>
					<Icon type="check" class="size-3.5" />
					{m.discoverySavedOffline()}
				</span>
			{/if}
		</div>

		<button type="button" class="text-left" onclick={play}>
			<h3 class="truncate text-headline-sm font-semibold text-onSurface">{song.title}</h3>
			<p class="mt-0.5 truncate text-body-md text-onSurfaceVariant">
				{[song.artist, song.album, song.year].filter(Boolean).join(' · ')}
			</p>
		</button>

		<div class="mt-2 flex flex-wrap items-center gap-2">
			<Button kind="filled" onclick={play}>
				<Icon type={playIcon} class="size-5" />
				{isPlaying ? m.pause() : m.play()}
			</Button>
			<SongActions {song} {store} />
		</div>
	</div>
</div>
