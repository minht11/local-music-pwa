import { afterEach, describe, expect, it, vi } from 'vitest'
import '@uimaxbai/am-lyrics/am-lyrics.js'

interface LyricsLine {
	text: { text: string; romanizedText?: string }[]
	translation?: string
	romanizedText?: string
}

interface TestAmLyrics extends HTMLElement {
	lyrics?: LyricsLine[]
	translationLanguage: string
	translator?: (lines: string[], targetLanguage: string) => Promise<(string | undefined)[]>
	showTranslation: boolean
	showRomanization: boolean
	toggleTranslation: () => Promise<void>
	toggleRomanization: () => Promise<void>
}

const createLyricsElement = (text: string): TestAmLyrics => {
	const element = document.createElement('am-lyrics') as TestAmLyrics
	element.translationLanguage = 'fr'
	element.lyrics = [{ text: [{ text }] }]
	return element
}

const response = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })

afterEach(() => {
	vi.restoreAllMocks()
	vi.unstubAllGlobals()
	vi.useRealTimers()
})

describe('lyrics translation and romanization', () => {
	it('uses the selected target language for translation', async () => {
		const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response([[['Bonjour']]]))
		vi.stubGlobal('fetch', fetch)

		const element = createLyricsElement('Hello')
		await element.toggleTranslation()

		expect(fetch).toHaveBeenCalledOnce()
		expect(String(fetch.mock.calls[0]?.[0])).toContain('tl=fr')
		expect(element.lyrics?.at(0)?.translation).toBe('Bonjour')
	})

	it('translates with the service of the app and keeps the original lines', async () => {
		const element = createLyricsElement('Bonjour')
		element.translator = vi.fn(() => Promise.resolve(['Hello']))
		await element.toggleTranslation()

		expect(element.translator).toHaveBeenCalledWith(['Bonjour'], 'fr')
		expect(element.lyrics).toEqual([{ text: [{ text: 'Bonjour' }], translation: 'Hello' }])
	})

	it('passes on why a translation failed', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {})
		const element = createLyricsElement('Hello')
		const reason = new Error('Not needed')
		element.translator = () => Promise.reject(reason)
		const errors: unknown[] = []
		element.addEventListener('lyrics-alternate-error', (event) => {
			errors.push((event as CustomEvent<{ error: unknown }>).detail.error)
		})
		await element.toggleTranslation()

		expect(errors).toEqual([reason])
		expect(element.showTranslation).toBe(false)
	})

	it('does not put a translation on lyrics loaded meanwhile', async () => {
		const element = createLyricsElement('Bonjour')
		let finish: (lines: string[]) => void = () => {}
		element.translator = () =>
			new Promise((resolve) => {
				finish = resolve
			})
		const translation = element.toggleTranslation()
		element.lyrics = [{ text: [{ text: 'Another song' }] }]
		finish(['Hello'])
		await translation

		expect(element.lyrics[0]?.translation).toBeUndefined()
	})

	it('does not cache failed translations and permits retry', async () => {
		vi.useFakeTimers()
		vi.spyOn(console, 'error').mockImplementation(() => {})
		const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new Error('offline'))
		vi.stubGlobal('fetch', fetch)

		const element = createLyricsElement('Hello')
		const errorKinds: string[] = []
		element.addEventListener('lyrics-alternate-error', (event) => {
			errorKinds.push((event as CustomEvent<{ kind: string }>).detail.kind)
		})

		const failedTranslation = element.toggleTranslation()
		await vi.runAllTimersAsync()
		await failedTranslation

		expect(element.showTranslation).toBe(false)
		expect(element.lyrics?.at(0)?.translation).toBeUndefined()
		expect(errorKinds).toEqual(['translation'])

		fetch.mockResolvedValue(response([[['Bonjour']]]))
		await element.toggleTranslation()
		expect(element.showTranslation).toBe(true)
		expect(element.lyrics?.at(0)?.translation).toBe('Bonjour')
	})

	it('does not cache failed romanization and permits retry', async () => {
		vi.useFakeTimers()
		vi.spyOn(console, 'error').mockImplementation(() => {})
		const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new Error('offline'))
		vi.stubGlobal('fetch', fetch)

		const element = createLyricsElement('你好')
		const errorKinds: string[] = []
		element.addEventListener('lyrics-alternate-error', (event) => {
			errorKinds.push((event as CustomEvent<{ kind: string }>).detail.kind)
		})

		const failedRomanization = element.toggleRomanization()
		await vi.runAllTimersAsync()
		await failedRomanization

		expect(element.showRomanization).toBe(false)
		expect(element.lyrics?.at(0)?.romanizedText).toBeUndefined()
		expect(errorKinds).toEqual(['romanization'])

		fetch.mockResolvedValue(response([[['你好', '你好', null, 'nǐ hǎo']]]))
		await element.toggleRomanization()
		expect(element.showRomanization).toBe(true)
		expect(element.lyrics?.at(0)?.romanizedText).toBe('nǐ hǎo')
		expect(String(fetch.mock.calls.at(-1)?.[0])).toContain('tl=en&dt=rm')
	})
})
