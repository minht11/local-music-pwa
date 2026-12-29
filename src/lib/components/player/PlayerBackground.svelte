<script lang="ts">
	import { onMount } from 'svelte'

	const player = usePlayer()
	const { class: className }: { class?: ClassValue } = $props()

	interface KawarpRenderer {
		loadImage: (source: string) => Promise<void>
		start: () => void
		dispose: () => void
	}

	let canvas: HTMLCanvasElement
	let renderer = $state<KawarpRenderer | null>(null)
	let lastSource = ''

	onMount(() => {
		let disposed = false
		let instance: KawarpRenderer | undefined

		void (async () => {
			const { Kawarp } = await import('@kawarp/core')
			if (disposed) {
				return
			}

			instance = new Kawarp(canvas, {
				warpIntensity: 1.0,
				blurPasses: 8,
				animationSpeed: 1.0,
				transitionDuration: 1000,
				saturation: 1.5,
				tintIntensity: 0.15,
				dithering: 0.008,
				scale: 1.0,
			})
			renderer = instance
			instance.start()
		})().catch((error: unknown) => {
			console.warn('Kawarp background could not be initialized:', error)
		})

		return () => {
			disposed = true
			instance?.dispose()
			renderer = null
		}
	})

	$effect(() => {
		const source = player.artworkSrc
		const current = renderer

		if (!(current && source) || source === lastSource) {
			return
		}

		lastSource = source
		void current.loadImage(source).catch((error: unknown) => {
			console.warn('Kawarp artwork could not be loaded:', error)
		})
	})
</script>

<div class={['pointer-events-none absolute inset-0 overflow-hidden', className]} aria-hidden="true">
	<canvas bind:this={canvas} class="size-full opacity-100"></canvas>
</div>
