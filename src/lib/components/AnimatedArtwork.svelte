<script lang="ts">
	import { getAnimatedArtwork } from '#lib/helpers/animated-artwork.ts'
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

	interface HlsInstance {
		loadSource(source: string): void
		attachMedia(media: HTMLVideoElement): void
		on(event: string, callback: () => void): void
		destroy(): void
	}

	interface HlsConstructor {
		new (config?: unknown): HlsInstance
		isSupported(): boolean
		Events: { MANIFEST_PARSED: string }
	}

	interface WindowWithHls extends Window {
		Hls?: HlsConstructor
	}

	const { artist, album, title, src, alt, fallbackIcon, class: className, children }: Props = $props()
	let videoElement: HTMLVideoElement
	let animatedArtwork = $state(false)
	let hlsInstance: HlsInstance | undefined
	let hlsLoader: Promise<HlsConstructor | undefined> | undefined

	const loadHls = async (): Promise<HlsConstructor | undefined> => {
		const target = window as WindowWithHls
		if (target.Hls) return target.Hls

		hlsLoader ??= new Promise((resolve) => {
			const script = document.createElement('script')
			script.src = 'https://cdn.jsdelivr.net/npm/hls.js@1.6.15/dist/hls.min.js'
			script.async = true
			script.onload = () => resolve(target.Hls)
			script.onerror = () => resolve(undefined)
			document.head.append(script)
		})
		return hlsLoader
	}

	$effect(() => {
		const currentArtist = artist?.trim()
		const currentAlbum = album?.trim()
		const currentTitle = title?.trim()
		let cancelled = false

		animatedArtwork = false
		videoElement?.pause()
		videoElement?.removeAttribute('src')
		videoElement?.load()
		hlsInstance?.destroy()
		hlsInstance = undefined

		if (!currentArtist || !currentAlbum || currentAlbum.startsWith('~')) return

		void (async () => {
			try {
				const result = await getAnimatedArtwork(currentArtist, currentAlbum, currentTitle)
				if (cancelled || !result || !videoElement) return

				const video = videoElement
				const startPlayback = () => {
					if (cancelled) return
					void video.play().then(() => {
						if (!cancelled) animatedArtwork = true
					}).catch(() => {
						if (!cancelled) animatedArtwork = false
					})
				}

				if (video.canPlayType('application/vnd.apple.mpegurl')) {
					video.addEventListener('loadedmetadata', startPlayback, { once: true })
					video.src = result.url
				} else {
					const Hls = await loadHls()
					if (cancelled || !Hls?.isSupported()) return
					const instance = new Hls({ enableWorker: true })
					instance.on(Hls.Events.MANIFEST_PARSED, startPlayback)
					instance.attachMedia(video)
					instance.loadSource(result.url)
					hlsInstance = instance
				}
			} catch {
				if (!cancelled) animatedArtwork = false
			}
		})()

		return () => {
			cancelled = true
			hlsInstance?.destroy()
			hlsInstance = undefined
			videoElement?.pause()
		}
	})
</script>

<div class={['relative overflow-hidden', className]}>
	<Artwork {src} {alt} {fallbackIcon} class="size-full">
		<video
			bind:this={videoElement}
			class={['absolute inset-0 size-full object-cover transition-opacity duration-300', animatedArtwork ? 'opacity-100' : 'opacity-0']}
			muted
			autoplay
			loop
			playsinline
			preload="none"
			aria-hidden="true"
		/>
		{#if children}
			{@render children()}
		{/if}
	</Artwork>
</div>
