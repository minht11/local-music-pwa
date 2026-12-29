<script lang="ts">
	import { formatArtists } from '#lib/library/format.ts'
	import AnimatedArtwork from '../AnimatedArtwork.svelte'
	import type { IconType } from '../icon/Icon.svelte'

	interface Props {
		fallbackIcon?: IconType | null
		class?: ClassValue
		children?: Snippet
	}

	const { fallbackIcon, class: className, children }: Props = $props()
	const player = usePlayer()
	const track = $derived(player.activeTrack)
	const artist = $derived(track && formatArtists(track.artists))
</script>

<AnimatedArtwork
	{artist}
	album={track?.album}
	title={track?.name}
	src={player.artworkSrc}
	alt={track?.name}
	fallbackIcon={fallbackIcon ?? (track ? undefined : false)}
	class={className}
>
	{@render children?.()}
</AnimatedArtwork>
