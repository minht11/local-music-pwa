<script lang="ts">
	import { findLyrics, type Lyrics } from '#lib/discovery/lyrics.ts'
	import { TranslationNotNeededError, translateLyrics } from '#lib/discovery/translate-lyrics.ts'
	import { formatArtists } from '#lib/library/format.ts'
	import { watchCustomCss } from '#lib/platform/custom-css.ts'
	import { getYouTubeVideoId } from '#lib/stores/player/external-tracks.ts'
	import { getLocale } from '#i18n/runtime'
	import Loading from '../Loading.svelte'

	type LyricsElement = HTMLElement & {
		currentTime: number
		duration: number
		paused: boolean
		translator: typeof translateLyrics
	}

	interface AlternateError {
		kind: 'translation' | 'romanization'
		error?: unknown
	}

	const HIDE_COMPONENT_SOURCE_CSS =
		'.lyrics-footer .source-info, .version-info { display: none !important; }'

	const player = usePlayer()
	const track = $derived(player.activeTrack)

	let element = $state<LyricsElement | null>(null)
	let lyrics = $state.raw<Lyrics | undefined>()
	let isLoading = $state(false)

	const loadLyrics = async (activeTrack: NonNullable<typeof track>, isStale: () => boolean) => {
		isLoading = true
		lyrics = undefined
		try {
			// The renderer registers the custom element and is only needed here.
			const [found] = await Promise.all([
				findLyrics({
					title: activeTrack.name,
					artist: formatArtists(activeTrack.artists),
					album: activeTrack.album,
					durationSeconds: activeTrack.duration,
					youtubeVideoId: getYouTubeVideoId(activeTrack),
				}),
				import('@uimaxbai/am-lyrics/am-lyrics.js'),
			])
			if (!isStale()) {
				lyrics = found
			}
		} catch (error) {
			console.error('Failed to load lyrics', error)
		} finally {
			if (!isStale()) {
				isLoading = false
			}
		}
	}

	// Only a different track needs new lyrics, not every update of its library record.
	const trackId = $derived(track?.id)

	$effect(() => {
		if (trackId === undefined) {
			return
		}

		let isStale = false
		untrack(() => {
			if (track) {
				void loadLyrics(track, () => isStale)
			}
		})

		return () => {
			isStale = true
		}
	})

	$effect(() => {
		const root = element?.shadowRoot
		if (!root) {
			return
		}

		// The document's styles do not reach into the shadow root.
		const style = document.createElement('style')
		root.append(style)
		const unwatch = watchCustomCss((css) => {
			style.textContent = `${HIDE_COMPONENT_SOURCE_CSS}\n${css}`
		})

		return () => {
			unwatch()
			style.remove()
		}
	})

	$effect(() => {
		if (!element) {
			return
		}

		element.duration = player.duration * 1000
		element.currentTime = player.currentTime * 1000
		element.paused = !player.playing
	})

	$effect(() => {
		const current = element
		if (!current) {
			return
		}

		const handleLineClick = (event: Event) => {
			const { timestamp } = (event as CustomEvent<{ timestamp: number }>).detail
			player.seek(timestamp / 1000)
			player.play()
		}
		const handleAlternateError = (event: Event) => {
			const { kind, error } = (event as CustomEvent<AlternateError>).detail
			let message = m.playerLyricsRomanizationError()
			if (kind === 'translation') {
				message =
					error instanceof TranslationNotNeededError
						? m.playerLyricsTranslationNotNeeded()
						: m.playerLyricsTranslationError()
			}
			snackbar({ id: `player-lyrics-${kind}-error`, message })
		}
		current.translator = translateLyrics
		current.addEventListener('line-click', handleLineClick)
		current.addEventListener('lyrics-alternate-error', handleAlternateError)

		return () => {
			current.removeEventListener('line-click', handleLineClick)
			current.removeEventListener('lyrics-alternate-error', handleAlternateError)
		}
	})
</script>

<section class="relative flex h-full min-h-0 w-full flex-col overflow-hidden">
	{#if track && isLoading}
		<div class="flex min-h-0 flex-1 items-center justify-center text-onSecondaryContainer">
			<Loading size={32} />
		</div>
	{:else if track && lyrics}
		<div class="relative min-h-0 flex-1">
			<am-lyrics
				bind:this={element}
				class="block size-full overflow-hidden"
				ttml={lyrics.ttml}
				song-title={track.name}
				song-artist={formatArtists(track.artists)}
				song-album={track.album}
				song-duration={track.duration * 1000}
				translation-language={getLocale()}
				highlight-color="var(--color-primary)"
				font-family="var(--font-sans)"
				autoscroll
				interpolate
			></am-lyrics>
			{#if lyrics.source}
				<div
					class="pointer-events-none absolute right-3 bottom-2 z-10 text-label-sm text-onSurface/60"
				>
					{lyrics.source}
				</div>
			{/if}
		</div>
	{:else}
		<div class="grid min-h-0 flex-1 place-items-center text-body-md text-onSecondaryContainer">
			{m.playerLyricsNotFound()}
		</div>
	{/if}
</section>

<style lang="postcss">
	@reference '../../../app.css';

	am-lyrics {
		display: block;
		width: 100%;
		height: 100%;
		min-height: 0;
		color: var(--color-onSurface);
		font-family: var(--font-sans);
		--am-lyrics-highlight-color: var(--color-onSurface);
		--highlight-color: var(--color-onSurface);
		--am-lyrics-highlight-surface: transparent;
		--am-lyrics-highlight-radius: 0px;
		--am-lyrics-inline-padding: 0px;
		--lyplus-font-size-base: clamp(30px, 2.35vw, 48px);
		--am-lyrics-wide-font-size: clamp(30px, 2.35vw, 48px);
		--am-lyrics-line-height: 1.35;
		--am-lyrics-line-spacing: clamp(18px, 1.6vw, 32px);
		--am-lyrics-wide-line-spacing: clamp(18px, 1.6vw, 32px);
		--am-lyrics-wide-selected-position: 20%;
		--lyrics-scroll-padding-top: 20%;
	}

	@media (max-width: 900px) {
		am-lyrics {
			--lyplus-font-size-base: clamp(24px, 4vw, 32px);
			--am-lyrics-compact-font-size: clamp(24px, 4vw, 32px);
			--am-lyrics-compact-line-spacing: 20px;
		}
	}
</style>
