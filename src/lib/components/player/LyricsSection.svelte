<script lang="ts">
	import { onMount } from 'svelte'
	import { formatArtists } from '#lib/helpers/utils/text.ts'
	import { getInnerTubeLyrics, isDesktopApp } from '#lib/discovery/innertube.ts'
	import Loading from '../Loading.svelte'

	const player = usePlayer()
	const track = $derived(player.activeTrack)

	type LyricsElement = HTMLElement & {
		currentTime: number
		duration: number
		paused: boolean
		songTitle: string
		songArtist: string
		songAlbum?: string
		songDurationMs?: number
		ttml: string
	}

	type LyricsResponse = {
		found?: boolean
		lyrics?: {
			track?: string
			artist?: string
			plainLyrics?: string | null
			syncedLyrics?: string | null
			ttml?: string | null
			provider?: string
			syncLevel?: string
		} | null
		sources?: string[]
		providerStatuses?: Array<{ provider: string; status?: string; ok?: boolean }>
	}

	let lyricsElement = $state<LyricsElement | null>(null)
	let componentReady = $state(false)
	let lyricsData = $state<LyricsResponse | null>(null)
	let loading = $state(false)
	let error = $state(false)

	onMount(() => {
		let active = true
		void import('@uimaxbai/am-lyrics/am-lyrics.js').then(() => {
			if (active) componentReady = true
		}).catch((cause: unknown) => {
			console.error('The bundled lyrics renderer could not be loaded:', cause)
			error = true
		})
		return () => { active = false }
	})

	function lyricsSourceLabel(data: LyricsResponse | null): string | null {
		const isStorageLabel = (value: string) =>
			['local', 'cache', 'cached', 'unknown'].includes(value.trim().toLowerCase())
		const displayName = (value: string) => {
			const normalized = value.trim().toLowerCase()
			if (normalized === 'adi-lyrics') return 'Adi Lyrics'
			if (normalized === 'lrcmux') return 'LRCMUX'
			if (normalized === 'lrc-red') return 'LRC Red'
			if (normalized === 'lrclib') return 'LRCLIB'
			if (normalized === 'youtube-music') return 'YouTube Music'
			return value.trim()
		}

		// A storage/cache label is not a lyric source. Prefer the actual provider,
		// including Adi Lyrics community submissions, when the API supplies it.
		const provider = data?.lyrics?.provider?.trim()
		if (provider && !isStorageLabel(provider)) return displayName(provider)

		const source = data?.sources?.find(value => value.trim() && !isStorageLabel(value))
		if (source) return displayName(source)

		const successfulProvider = data?.providerStatuses?.find(status =>
			status.ok && status.provider.trim() && !isStorageLabel(status.provider)
		)
		return successfulProvider ? displayName(successfulProvider.provider) : null
	}

	function escapeXml(value: string) {
		return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;').replace(/'/g, '&apos;')
	}

	function timeToTtml(milliseconds: number) {
		const ms = Math.max(0, Math.floor(milliseconds))
		const hours = Math.floor(ms / 3600000)
		const minutes = Math.floor((ms % 3600000) / 60000)
		const seconds = ((ms % 60000) / 1000).toFixed(3).padStart(6, '0')
		return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${seconds}`
	}

	function toTtml(lyrics: NonNullable<LyricsResponse['lyrics']>, durationMs: number) {
		if (lyrics.ttml) return lyrics.ttml
		const lrc = lyrics.syncedLyrics
		if (lrc) {
			const lines = [...lrc.matchAll(/^\s*\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]\s*(.*)$/gm)]
				.map(match => ({
					time: (Number(match[1]) * 60 + Number(match[2])) * 1000 +
						Number((match[3] || '0').padEnd(3, '0').slice(0, 3)),
					text: (match[4] ?? '').trim()
				})).filter(line => line.text)
			if (lines.length) return `<tt xmlns="http://www.w3.org/ns/ttml"><body><div>${lines.map((line, index) =>
				`<p begin="${timeToTtml(line.time)}" end="${timeToTtml(lines[index + 1]?.time ?? durationMs)}">${escapeXml(line.text)}</p>`
				).join('')}</div></body></tt>`
		}
		const plain = lyrics.plainLyrics?.trim()
		if (!plain) return ''
		const lines = plain.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
		const interval = Math.max(2500, durationMs / Math.max(lines.length, 1))
		return `<tt xmlns="http://www.w3.org/ns/ttml"><body><div>${lines.map((line, index) =>
			`<p begin="${timeToTtml(index * interval)}" end="${timeToTtml((index + 1) * interval)}">${escapeXml(line)}</p>`
		).join('')}</div></body></tt>`
	}

	const durationSeconds = (activeTrack: NonNullable<typeof track>) => {
		// Discovery tracks store duration in milliseconds; library tracks store seconds.
		const isYouTubeTrack = Boolean((activeTrack as typeof activeTrack & { youtubeVideoId?: string }).youtubeVideoId)
		return isYouTubeTrack ? activeTrack.duration / 1000 : activeTrack.duration
	}

	const toLrcTimestamp = (milliseconds: number) => {
		const centiseconds = Math.max(0, Math.floor(milliseconds / 10))
		const minutes = Math.floor(centiseconds / 6000)
		const seconds = Math.floor((centiseconds % 6000) / 100)
		const fraction = centiseconds % 100
		return `[${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(fraction).padStart(2, '0')}]`
	}

	$effect(() => {
		const activeTrack = track
		if (!activeTrack) {
			lyricsData = null
			return
		}

		let cancelled = false
		const youtubeVideoId = (activeTrack as typeof activeTrack & { youtubeVideoId?: string }).youtubeVideoId
		const seconds = durationSeconds(activeTrack)
		const params = new URLSearchParams({
			track: activeTrack.name,
			artist: formatArtists(activeTrack.artists),
			prefer: 'word'
		})
		// "Single" is only a Discovery placeholder, not a useful album match.
		if (activeTrack.album && !activeTrack.album.startsWith('~') && activeTrack.album.toLowerCase() !== 'single') {
			params.set('album', activeTrack.album)
		}
		if (seconds > 0) params.set('duration', String(Math.round(seconds)))

		loading = true
		error = false
		lyricsData = null

		void (async () => {
			try {
				let data: LyricsResponse | null = null
				try {
					const response = await fetch(`https://lyrics.adi.rest/api/lyrics?${params.toString()}`)
					if (!response.ok) throw new Error(`Lyrics API returned ${response.status}`)
					const result = await response.json() as LyricsResponse
					if (result.lyrics && (result.found !== false)) data = result
				} catch (cause) {
					console.warn('Adi Lyrics lookup failed; trying the YouTube Music transcript:', cause)
				}

				// Discovery is a YouTube stream, so use its native transcript endpoint as a fallback.
				if (!data?.lyrics && youtubeVideoId && isDesktopApp()) {
					const result = await getInnerTubeLyrics(youtubeVideoId) as {
						cues?: Array<{ startOffsetMs?: number; text?: string }>
					}
					const cues = (result.cues ?? []).filter(cue =>
						typeof cue.startOffsetMs === 'number' && typeof cue.text === 'string' && cue.text.trim()
					)
					if (cues.length) {
						data = {
							found: true,
							lyrics: {
								track: activeTrack.name,
								artist: formatArtists(activeTrack.artists),
								syncedLyrics: cues.map(cue => `${toLrcTimestamp(cue.startOffsetMs!)}${cue.text!.trim()}`).join('\n'),
								provider: 'YouTube Music'
							},
							sources: ['YouTube Music']
						}
					}
				}
				if (!cancelled) {
					lyricsData = data
					error = !data?.lyrics
				}
			} catch (cause) {
				if (!cancelled) {
					console.error('Lyrics lookup failed:', cause)
					lyricsData = null
					error = true
				}
			} finally {
				if (!cancelled) loading = false
			}
		})()

		return () => { cancelled = true }
	})


	$effect(() => {
		const root = lyricsElement?.shadowRoot
		if (!root) return
		let style = root.querySelector<HTMLStyleElement>('[data-player-lyrics-custom-css]')
		if (!style) {
			style = document.createElement('style')
			style.dataset.playerLyricsCustomCss = 'true'
			root.append(style)
		}
		const customCss = localStorage.getItem('adi-music-custom-css-enabled') !== 'false'
			? localStorage.getItem('adi-music-custom-css') ?? ''
			: ''
		style.textContent = `.version-info { display: none !important; }\\n${customCss}`
		const refresh = () => {
			const enabled = localStorage.getItem('adi-music-custom-css-enabled') !== 'false'
			style!.textContent = `.version-info { display: none !important; }\\n${enabled ? localStorage.getItem('adi-music-custom-css') ?? '' : ''}`
		}
		window.addEventListener('adi-music-custom-css-change', refresh)
		return () => window.removeEventListener('adi-music-custom-css-change', refresh)
	})

	$effect(() => {
		const element = lyricsElement
		const activeTrack = track
		const data = lyricsData?.lyrics
		const currentTime = player.currentTime
		const playing = player.playing
		if (!element || !activeTrack || !data) return

		const durationMs = durationSeconds(activeTrack) * 1000
		const ttml = toTtml(data, durationMs)
		element.songTitle = activeTrack.name
		element.songArtist = formatArtists(activeTrack.artists)
		element.songAlbum = activeTrack.album
		element.songDurationMs = durationMs
		element.duration = durationMs
		element.currentTime = currentTime * 1000
		element.paused = !playing
		element.ttml = ttml
	})

	$effect(() => {
		const element = lyricsElement
		if (!element) return
		const handleLineClick = (event: Event) => {
			const timestamp = (event as CustomEvent<{ timestamp?: number }>).detail?.timestamp
			if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return
			player.seek(timestamp / 1000)
			if (!player.playing) player.play()
		}
		element.addEventListener('line-click', handleLineClick)
		return () => element.removeEventListener('line-click', handleLineClick)
	})
</script>

<section class="relative flex h-full min-h-0 w-full flex-col overflow-hidden">
	{#if !track}
		<div class="grid min-h-0 flex-1 place-items-center text-body-md text-onSecondaryContainer">
			<span>{m.libraryNoResults()}</span>
		</div>
	{:else if loading || !componentReady}
		<div class="flex min-h-0 flex-1 items-center justify-center text-onSecondaryContainer">
			<Loading size={32} />
		</div>
	{:else if error || !lyricsData?.lyrics}
		<div class="grid min-h-0 flex-1 place-items-center text-body-md text-onSecondaryContainer">
			<span>{m.playerLyricsNotFound()}</span>
		</div>
	{:else}
		<div class="relative min-h-0 flex-1">
			<am-lyrics
				bind:this={lyricsElement}
				class="block size-full overflow-hidden"
				ttml={toTtml(lyricsData.lyrics, durationSeconds(track) * 1000)}
				song-title={track.name}
				song-artist={formatArtists(track.artists)}
				current-time={player.currentTime * 1000}
				duration={durationSeconds(track) * 1000}
				paused={!player.playing}
				highlight-color="var(--color-primary)"
				font-family="var(--font-sans)"
				autoscroll
				interpolate
			></am-lyrics>
			{#if lyricsSourceLabel(lyricsData)}
				<div class="pointer-events-none absolute bottom-2 right-3 z-10 text-label-sm text-onSurface/60">
					{lyricsSourceLabel(lyricsData)}
				</div>
			{/if}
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
