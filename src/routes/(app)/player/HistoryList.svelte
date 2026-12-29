<script lang="ts">
	import Button from '#lib/components/Button.svelte'
	import Icon from '#lib/components/icon/Icon.svelte'
	import TracksListContainer from '#lib/components/tracks/TracksListContainer.svelte'
	import { createTrackRowsSource, trackIdRows } from '#lib/components/tracks/track-rows.svelte.ts'
	import type { PlayHistoryEntry } from '#lib/db/entities.ts'
	import { dbRemoveFromPlayHistory } from '#lib/library/play-history-actions.ts'
	import EmptyListMessage from './EmptyListMessage.svelte'

	interface Props {
		items: readonly PlayHistoryEntry[]
	}

	const { items }: Props = $props()
	const player = usePlayer()
	const localTrackIds = $derived(
		items.filter((item) => item.trackId > 0).map((item) => item.trackId),
	)
	const externalItems = $derived(items.filter((item) => item.snapshot !== undefined))

	// Local tracks continue using the normal track list. External tracks render
	// from their saved metadata and never need a fake library entry.
	const rows = trackIdRows(() => localTrackIds)
	const source = createTrackRowsSource(() => rows, {
		onItemClick: ({ track }) => player.playTrackId(track.id),
	})

	const playExternal = (entry: PlayHistoryEntry) => {
		const { snapshot } = entry
		const videoId = snapshot?.youtubeVideoId
		if (!videoId) {
			return
		}

		player.playDiscoverySong({
			trackId: videoId,
			videoId,
			title: snapshot.name,
			artist: snapshot.artist,
			album: snapshot.album,
			artwork: snapshot.artworkUrl,
			duration: snapshot.duration,
			isExplicit: false,
		})
	}
</script>

{#if items.length === 0}
	<EmptyListMessage title={m.playerHistoryEmpty()} />
{:else}
	<div class="flex w-full flex-col gap-3">
		{#each externalItems as entry (entry.id)}
			{#if entry.snapshot}
				<div class="flex items-center gap-3 rounded-2xl px-2 py-2 hover:bg-surfaceContainerLow">
					<img
						src={entry.snapshot.artworkUrl}
						alt=""
						class="size-14 rounded-xl bg-surfaceContainerHigh object-cover"
					>
					<div class="min-w-0 flex-1">
						<div class="truncate text-body-md font-medium text-onSurface">
							{entry.snapshot.name}
						</div>
						<div class="truncate text-body-sm text-onSurfaceVariant">
							{entry.snapshot.artist}
							· {entry.snapshot.album}
						</div>
						<div class="text-label-sm text-onSurfaceVariant">
							{#if entry.snapshot.source === 'youtube'}
								YouTube Music ·
							{/if}
							{new Date(entry.playedAt).toLocaleString()}
						</div>
					</div>
					{#if entry.snapshot.youtubeVideoId}
						<Button
							kind="toned-low"
							class="size-10 !min-w-10 !rounded-full !p-0"
							ariaLabel={m.playerPlayAgain()}
							onclick={() => playExternal(entry)}
						>
							<Icon type="play" class="size-5" />
						</Button>
					{/if}
					<Button
						kind="flat"
						class="size-10 !min-w-10 !rounded-full !p-0"
						ariaLabel={m.playerRemoveFromHistory()}
						onclick={() => void dbRemoveFromPlayHistory(entry.trackId)}
					>
						<Icon type="close" class="size-5" />
					</Button>
				</div>
			{/if}
		{/each}
		{#if localTrackIds.length > 0}
			<TracksListContainer
				{source}
				menuItems={(item) => [
					{
						label: m.playerRemoveFromHistory(),
						action: () => void dbRemoveFromPlayHistory(item.id),
					},
				]}
			/>
		{/if}
	</div>
{/if}
