<script lang="ts">
	import { getAnimatedArtwork } from '#lib/library/artwork/animated-artwork.ts'
	import Artwork from './Artwork.svelte'
	import type { IconType } from './icon/Icon.svelte'

	interface Props {
		artist?: string
		album?: string
		title?: string
		src?: string
		alt?: string
		fallbackIcon?: IconType | false
		class?: ClassValue
		children?: Snippet
	}

	const {
		artist,
		album,
		title,
		src,
		alt,
		fallbackIcon,
		class: className,
		children,
	}: Props = $props()

	const HLS_MIME_TYPE = 'application/vnd.apple.mpegurl'

	const mainStore = useMainStore()

	let video = $state<HTMLVideoElement | null>(null)
	let isPlaying = $state(false)

	/** Safari plays HLS natively, other browsers need a library. */
	const attachStream = async (
		element: HTMLVideoElement,
		url: string,
		signal: AbortSignal,
	): Promise<void> => {
		if (element.canPlayType(HLS_MIME_TYPE)) {
			element.src = url

			return
		}

		const { default: Hls } = await import('hls.js')
		if (signal.aborted || !Hls.isSupported()) {
			return
		}

		const hls = new Hls()
		hls.loadSource(url)
		hls.attachMedia(element)
		signal.addEventListener('abort', () => hls.destroy())
	}

	const start = async (element: HTMLVideoElement, signal: AbortSignal): Promise<void> => {
		if (!(artist && album) || album.startsWith('~')) {
			return
		}

		try {
			const artwork = await getAnimatedArtwork(artist, album, title)
			if (artwork && !signal.aborted) {
				await attachStream(element, artwork.url, signal)
			}
		} catch (error) {
			console.warn('Animated artwork is unavailable', error)
		}
	}

	$effect(() => {
		if (!video) {
			return
		}

		const element = video
		const controller = new AbortController()
		void start(element, controller.signal)

		return () => {
			controller.abort()
			isPlaying = false
			element.pause()
			element.removeAttribute('src')
			element.load()
		}
	})
</script>

<div class={['relative overflow-hidden', className]}>
	<Artwork {src} {alt} {fallbackIcon} class="size-full">
		{#if mainStore.animatedArtworkEnabled && !mainStore.isReducedMotion}
			<video
				bind:this={video}
				class={[
					'absolute inset-0 size-full object-cover transition-opacity duration-300',
					isPlaying ? 'opacity-100' : 'opacity-0',
				]}
				muted
				autoplay
				loop
				playsinline
				preload="none"
				aria-hidden="true"
				onplaying={() => {
					isPlaying = true
				}}
			></video>
		{/if}
		{@render children?.()}
	</Artwork>
</div>
