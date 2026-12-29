<script lang="ts">
	import { formatArtists, formatNameOrUnknown } from '#lib/library/format.ts'
	import LibraryGridListContainer from './library-grid/LibraryGridListContainer.svelte'

	interface Props {
		items: readonly number[]
	}

	const { items }: Props = $props()
</script>

<LibraryGridListContainer type="albums" {items}>
	{#snippet item(album)}
		<div class="truncate text-onSurface">
			{formatNameOrUnknown(album.name)}
		</div>
		<div class="truncate">
			{formatArtists(album.artists)}
		</div>
	{/snippet}
</LibraryGridListContainer>
