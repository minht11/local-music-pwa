<script lang="ts">
	import { Search } from 'noph-ui'
	import { onMount } from 'svelte'
	import Button from '#lib/components/Button.svelte'
	import IconButton from '#lib/components/IconButton.svelte'
	import LibraryNavigation from '#lib/components/LibraryNavigation.svelte'
	import { DEFAULT_CATEGORY, getCategoryLabel } from './categories.ts'
	import { DiscoveryStore } from './discovery-store.svelte.ts'
	import FeaturedSong from './FeaturedSong.svelte'
	import SongRow from './SongRow.svelte'
	import SongsPlaceholder from './SongsPlaceholder.svelte'
	import ViewSwitcher from './ViewSwitcher.svelte'

	const store = new DiscoveryStore(usePlayer())
	onMount(() => store.mount())

	let searchTerm = $derived(store.query)
	let isSearchExpanded = $state(false)

	const isDiscoverTab = $derived(store.activeTab === 'discover')
	const featuredSong = $derived(isDiscoverTab && store.category ? store.songs[0] : undefined)
	const listSongs = $derived(featuredSong ? store.songs.slice(1) : store.songs)
	const heading = $derived.by(() => {
		if (!isDiscoverTab) {
			return m.discoverySavedTab()
		}

		return store.category ? getCategoryLabel(store.category) : m.discoveryTopResults()
	})
</script>

<svelte:head>
	<title>{m.discoveryTitle()} • {m.appName()}</title>
	<meta name="description" content={m.discoveryPageDescription()}>
</svelte:head>

<LibraryNavigation variant="rail" activeSlug="discovery" layoutMode="list" isWideLayout={false} />

<main
	class="mx-auto flex w-full max-w-(--app-max-content-width) grow flex-col px-4 pt-(--safe-area-inset-top) pb-[calc(var(--bottom-overlay-height)+3rem)] sm:pr-8 sm:pl-24"
>
	<header class="flex flex-col gap-5 pt-5 pb-6 sm:pt-8">
		<div class="flex flex-wrap items-center gap-3">
			<h1 class="text-headline-lg font-semibold tracking-tight text-onSurface">
				{m.discoveryTitle()}
			</h1>
			{#if !store.isOnline}
				<span
					class="rounded-full bg-errorContainer px-3 py-1 text-label-sm font-medium text-onErrorContainer"
				>
					{m.discoveryOffline()}
				</span>
			{/if}
		</div>

		<div class="discovery-search w-full max-w-2xl">
			<Search
				bind:value={searchTerm}
				bind:expanded={isSearchExpanded}
				placeholder={m.discoverySearchPlaceholder()}
				onsearch={store.search}
			/>
		</div>

		<ViewSwitcher {store} />
	</header>

	{#if !store.isOnline}
		<div
			class="mb-5 flex items-center justify-between gap-4 rounded-3xl bg-surfaceContainerLow px-5 py-4 text-body-md text-onSurfaceVariant"
			role="status"
		>
			<span>{m.discoveryOfflineMessage()}</span>
			{#if isDiscoverTab}
				<Button kind="toned" onclick={store.showSaved}>{m.discoverySavedTab()}</Button>
			{/if}
		</div>
	{/if}

	<section aria-labelledby="discovery-section-heading" class="flex flex-col gap-5">
		<div class="flex items-center justify-between gap-3">
			<h2 id="discovery-section-heading" class="text-title-lg font-semibold text-onSurface">
				{heading}
			</h2>

			{#if isDiscoverTab}
				<div class="flex items-center gap-1">
					<IconButton
						icon="restore"
						tooltip={m.discoveryRefresh()}
						disabled={!store.isOnline || store.isLoading}
						onclick={store.refresh}
					/>
					{#if !store.category}
						<Button kind="flat" onclick={() => store.selectCategory(DEFAULT_CATEGORY)}>
							{m.discoveryClearSearch()}
						</Button>
					{/if}
				</div>
			{/if}
		</div>

		{#if store.songs.length > 0}
			{#if featuredSong}
				<FeaturedSong song={featuredSong} {store} />
			{/if}

			<div class="flex flex-col gap-1.5" role="list">
				{#each listSongs as song, index (song.videoId)}
					<SongRow {song} {store} position={index + (featuredSong ? 2 : 1)} />
				{/each}
			</div>
		{:else if store.isLoading}
			<SongsPlaceholder />
		{:else if !(isDiscoverTab || store.error)}
			<div class="rounded-3xl bg-surfaceContainerLow p-6 text-body-md text-onSurfaceVariant">
				{m.discoveryEmptySaved()}
			</div>
		{/if}
	</section>

	{#if store.error}
		<div
			class="mt-4 flex flex-col items-start gap-3 rounded-2xl bg-errorContainer px-4 py-3 text-body-sm text-onErrorContainer"
			role="status"
		>
			<p>{store.error}</p>
			{#if store.isOnline && isDiscoverTab && store.songs.length === 0}
				<Button kind="toned" onclick={store.refresh}>{m.discoveryRetry()}</Button>
			{/if}
		</div>
	{/if}
</main>

<style>
	.discovery-search :global(:focus),
	.discovery-search :global(:focus-visible),
	.discovery-search :global(:focus-within) {
		outline: none !important;
		box-shadow: none !important;
	}
</style>
