import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TranslationNotNeededError, translateLyrics } from '../translate-lyrics.ts'

interface TranslateRequest {
	source: string | null
	target: string | null
	lines: string[]
}

type Reply = (request: TranslateRequest) => unknown

const requests: TranslateRequest[] = []

const stubService = (reply: Reply) => {
	vi.stubGlobal(
		'fetch',
		vi.fn((url: URL, init: RequestInit) => {
			const request = {
				source: url.searchParams.get('sl'),
				target: url.searchParams.get('tl'),
				lines: (init.body as URLSearchParams).getAll('q'),
			}
			requests.push(request)
			const result = reply(request)

			return Promise.resolve(
				result instanceof Response ? result : new Response(JSON.stringify(result)),
			)
		}),
	)
}

/** Settles a call that waits between attempts. */
const settle = async <T>(call: Promise<T>): Promise<PromiseSettledResult<T>> => {
	const settled = Promise.allSettled([call])
	await vi.runAllTimersAsync()

	return (await settled)[0]
}

describe('translateLyrics', () => {
	beforeEach(() => {
		vi.useFakeTimers()
		requests.length = 0
	})

	afterEach(() => {
		vi.useRealTimers()
		vi.unstubAllGlobals()
		vi.restoreAllMocks()
	})

	it.each([
		['fr', 'Je ne regrette rien'],
		['es', 'Te quiero mucho'],
		['ja', '君の名は希望'],
		['ko', '내 마음을 받아줘'],
		['ar', 'أنا قلبي دليلي'],
		['pt', 'Eu sei que vou te amar'],
	])('translates %s without touching the original', async (language, line) => {
		stubService(({ lines }) => lines.map((text) => [`en:${text}`, language]))
		const lyrics = Object.freeze([line, '♪', '', `${line} `])

		await expect(translateLyrics(lyrics, 'en')).resolves.toEqual([
			`en:${line}`,
			undefined,
			undefined,
			`en:${line}`,
		])
		expect(requests).toEqual([{ source: 'auto', target: 'en', lines: [line, line] }])
	})

	it('repeats lines that were not recognised with the language of the song', async () => {
		const detected: Record<string, [string, string]> = {
			Sahiba: ['Sahiba', 'ha'],
			'Aaye ghar kaahe na': ['Aaye ghar kaahe na', 'en'],
			'Tere bina jeena mushkil hai': ['It is difficult to live without you', 'hi'],
		}
		const lines = Object.keys(detected)
		stubService((request) =>
			request.source === 'hi'
				? request.lines.map((line) =>
						line === 'Sahiba' ? line : "Why don't you come home",
					)
				: request.lines.map((line) => detected[line] ?? ['Sample', 'hi']),
		)

		await expect(translateLyrics(lines, 'en')).resolves.toEqual([
			undefined,
			"Why don't you come home",
			'It is difficult to live without you',
		])
		expect(requests[0]?.lines).toEqual([lines.join('\n'), ...lines])
		expect(requests[1]).toEqual({
			source: 'hi',
			target: 'en',
			lines: ['Sahiba', 'Aaye ghar kaahe na'],
		})
	})

	it('does not claim that foreign lyrics are in the target language', async () => {
		stubService(({ source, lines }) =>
			lines.map((line) => (source === 'auto' ? [line, 'hi'] : line)),
		)

		await expect(translateLyrics(['Kaise tujhe samjhaun'], 'en')).rejects.not.toBeInstanceOf(
			TranslationNotNeededError,
		)
	})

	it('keeps lines of a mixed song that are in the target language', async () => {
		stubService(({ source, lines }) =>
			lines.map((line) => {
				const isEnglish = line === 'Oh baby'
				const text = isEnglish ? line : 'Accept my heart'

				return source === 'auto' ? [text, isEnglish ? 'en' : 'ko'] : text
			}),
		)

		await expect(translateLyrics(['내 마음을 받아줘', 'Oh baby'], 'en')).resolves.toEqual([
			'Accept my heart',
			undefined,
		])
	})

	it('reports lyrics that are in the target language already', async () => {
		stubService(({ lines }) => lines.map((line) => [line, 'en']))

		const result = await settle(translateLyrics(['I love only you'], 'en'))

		expect(result).toMatchObject({ reason: expect.any(TranslationNotNeededError) })
	})

	it('translates between Chinese scripts', async () => {
		stubService(({ lines }) => lines.map(() => ['愛', 'zh-CN']))

		await expect(translateLyrics(['爱'], 'zh-TW')).resolves.toEqual(['愛'])
	})

	it('requests the same lyrics once per language', async () => {
		stubService(({ target, lines }) => lines.map(() => [`${target}`, 'de']))

		await Promise.all([
			translateLyrics(['Zwischenspeicher'], 'en'),
			translateLyrics(['Zwischenspeicher'], 'en'),
		])
		await translateLyrics(['Zwischenspeicher'], 'en')
		expect(requests).toHaveLength(1)

		await expect(translateLyrics(['Zwischenspeicher'], 'fr')).resolves.toEqual(['fr'])
	})

	it('retries rate limits and malformed responses', async () => {
		const replies = [
			new Response('', { status: 429 }),
			{ error: 'x' },
			[
				['Again', 'de'],
				['Again', 'de'],
			],
		]
		stubService(() => replies.shift())

		await expect(settle(translateLyrics(['Nochmal'], 'en'))).resolves.toMatchObject({
			value: ['Again'],
		})
		expect(requests).toHaveLength(3)
	})

	it('fails after repeated errors and can be tried again', async () => {
		let isOffline = true
		stubService(() =>
			isOffline
				? new Response('', { status: 503 })
				: [
						['Later', 'de'],
						['Later', 'de'],
					],
		)

		await expect(settle(translateLyrics(['Später'], 'en'))).resolves.toMatchObject({
			status: 'rejected',
		})
		expect(requests).toHaveLength(3)

		isOffline = false
		await expect(translateLyrics(['Später'], 'en')).resolves.toEqual(['Later'])
	})

	it('does not repeat rejected requests', async () => {
		stubService(() => new Response('', { status: 400 }))

		await expect(settle(translateLyrics(['Ungültig'], 'en'))).resolves.toMatchObject({
			status: 'rejected',
		})
		expect(requests).toHaveLength(1)
	})

	it('splits long lyrics without losing the order', async () => {
		stubService(({ lines }) => lines.map((line) => [line.replace('Zeile', 'Line'), 'de']))
		const lines = Array.from({ length: 250 }, (_, index) => `Zeile ${index}`)

		const result = await translateLyrics(lines, 'en')

		expect(requests).toHaveLength(3)
		expect(result[0]).toBe('Line 0')
		expect(result[249]).toBe('Line 249')
	})
})
