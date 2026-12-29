import { knownOrUndefined } from '#lib/library/format.ts'
import { isDesktopApp } from '#lib/platform/desktop.ts'
import { getInnerTubeLyrics, type InnerTubeTranscript } from './innertube.ts'
import { UNKNOWN_ALBUM } from './song.ts'

const LYRICS_API_URL = 'https://lyrics.adi.rest/api/lyrics'
const MIN_PLAIN_LINE_DURATION_MS = 2500
const LRC_LINE = /^[^\S\r\n]*\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\](.*)$/gm
const LINE_BREAK = /\r?\n/
const XML_SPECIAL_CHARACTERS = /[&<>"']/g
const XML_ENTITIES: Record<string, string> = {
	'&': '&amp;',
	'<': '&lt;',
	'>': '&gt;',
	'"': '&quot;',
	"'": '&apos;',
}

/** Labels describing where the API stored the lyrics rather than who provided them. */
const STORAGE_LABELS = new Set(['local', 'cache', 'cached', 'unknown'])
const PROVIDER_NAMES: Record<string, string> = {
	'adi-lyrics': 'Adi Lyrics',
	lrcmux: 'LRCMUX',
	'lrc-red': 'LRC Red',
	lrclib: 'LRCLIB',
	'youtube-music': 'YouTube Music',
}

interface LyricsApiResponse {
	found?: boolean
	lyrics?: {
		plainLyrics?: string | null
		syncedLyrics?: string | null
		ttml?: string | null
		provider?: string
	} | null
	sources?: string[]
	providerStatuses?: { provider: string; ok?: boolean }[]
}

export interface LyricsQuery {
	title: string
	artist: string
	album?: string
	durationSeconds: number
	youtubeVideoId?: string
}

export interface Lyrics {
	ttml: string
	source: string | undefined
}

interface TimedLine {
	startMs: number
	endMs: number
	text: string
}

const escapeXml = (value: string): string =>
	value.replace(XML_SPECIAL_CHARACTERS, (character) => XML_ENTITIES[character] ?? character)

const formatTtmlTime = (milliseconds: number): string => {
	const ms = Math.max(0, Math.floor(milliseconds))
	const hours = String(Math.floor(ms / 3_600_000)).padStart(2, '0')
	const minutes = String(Math.floor((ms % 3_600_000) / 60_000)).padStart(2, '0')
	const seconds = ((ms % 60_000) / 1000).toFixed(3).padStart(6, '0')

	return `${hours}:${minutes}:${seconds}`
}

const linesToTtml = (lines: readonly TimedLine[]): string => {
	const paragraphs = lines.map(
		({ startMs, endMs, text }) =>
			`<p begin="${formatTtmlTime(startMs)}" end="${formatTtmlTime(endMs)}">${escapeXml(text)}</p>`,
	)

	return `<tt xmlns="http://www.w3.org/ns/ttml"><body><div>${paragraphs.join('')}</div></body></tt>`
}

/** Each line lasts until the next one starts. */
const startTimesToTtml = (
	lines: readonly { startMs: number; text: string }[],
	durationMs: number,
): string | undefined => {
	const visible = lines.filter((line) => line.text.trim())
	if (visible.length === 0) {
		return undefined
	}

	return linesToTtml(
		visible.map(({ startMs, text }, index) => ({
			startMs,
			endMs: visible[index + 1]?.startMs ?? Math.max(durationMs, startMs),
			text: text.trim(),
		})),
	)
}

export const lrcToTtml = (lrc: string, durationMs: number): string | undefined =>
	startTimesToTtml(
		[...lrc.matchAll(LRC_LINE)].map(([, minutes, seconds, fraction = '0', text = '']) => ({
			startMs:
				(Number(minutes) * 60 + Number(seconds)) * 1000 + Number(fraction.padEnd(3, '0')),
			text,
		})),
		durationMs,
	)

/** Untimed lyrics are spread evenly so that they still scroll with the song. */
export const plainLyricsToTtml = (plain: string, durationMs: number): string | undefined => {
	const lines = plain
		.split(LINE_BREAK)
		.map((line) => line.trim())
		.filter(Boolean)
	const interval = Math.max(MIN_PLAIN_LINE_DURATION_MS, durationMs / Math.max(lines.length, 1))

	return lines.length === 0
		? undefined
		: linesToTtml(
				lines.map((text, index) => ({
					startMs: index * interval,
					endMs: (index + 1) * interval,
					text,
				})),
			)
}

export const getLyricsSource = (response: LyricsApiResponse): string | undefined => {
	const names = [
		response.lyrics?.provider,
		...(response.sources ?? []),
		...(response.providerStatuses ?? [])
			.filter((status) => status.ok)
			.map((status) => status.provider),
	]
	const name = names
		.map((value) => value?.trim())
		.find((value) => value && !STORAGE_LABELS.has(value.toLowerCase()))

	return name && (PROVIDER_NAMES[name.toLowerCase()] ?? name)
}

const fetchFromApi = async (query: LyricsQuery): Promise<Lyrics | undefined> => {
	const params = new URLSearchParams({ track: query.title, artist: query.artist, prefer: 'word' })
	const album = knownOrUndefined(query.album)
	if (album && album !== UNKNOWN_ALBUM) {
		params.set('album', album)
	}
	if (query.durationSeconds > 0) {
		params.set('duration', String(Math.round(query.durationSeconds)))
	}

	const response = await fetch(`${LYRICS_API_URL}?${params.toString()}`)
	if (!response.ok) {
		throw new Error(`Lyrics API returned ${response.status}`)
	}

	const result = (await response.json()) as LyricsApiResponse
	const { lyrics } = result
	if (!lyrics || result.found === false) {
		return undefined
	}

	const durationMs = query.durationSeconds * 1000
	const ttml =
		lyrics.ttml ||
		lrcToTtml(lyrics.syncedLyrics ?? '', durationMs) ||
		plainLyricsToTtml(lyrics.plainLyrics ?? '', durationMs)

	return ttml ? { ttml, source: getLyricsSource(result) } : undefined
}

const transcriptToLyrics = (
	transcript: InnerTubeTranscript,
	durationMs: number,
): Lyrics | undefined => {
	const ttml = startTimesToTtml(
		transcript.cues.map((cue) => ({ startMs: cue.startOffsetMs, text: cue.text })),
		durationMs,
	)

	return ttml ? { ttml, source: PROVIDER_NAMES['youtube-music'] } : undefined
}

/** Looks up lyrics online, streamed songs fall back to their YouTube transcript. */
export const findLyrics = async (query: LyricsQuery): Promise<Lyrics | undefined> => {
	try {
		const lyrics = await fetchFromApi(query)
		if (lyrics) {
			return lyrics
		}
	} catch (error) {
		console.warn('Lyrics API lookup failed', error)
	}

	if (!(query.youtubeVideoId && isDesktopApp())) {
		return undefined
	}

	try {
		const transcript = await getInnerTubeLyrics(query.youtubeVideoId)

		return transcriptToLyrics(transcript, query.durationSeconds * 1000)
	} catch (error) {
		console.warn('YouTube transcript lookup failed', error)

		return undefined
	}
}
