const TRANSLATE_URL = 'https://translate.googleapis.com/translate_a/t'
const AUTO_DETECT = 'auto'
const REQUEST_TIMEOUT_MS = 10_000
const MAX_ATTEMPTS = 3
const RETRY_DELAY_MS = 800
const MAX_BATCH_LINES = 100
const MAX_BATCH_CHARACTERS = 4000
const DETECTION_SAMPLE_CHARACTERS = 1000
const MAX_CACHED_TRANSLATIONS = 50
const TOO_MANY_REQUESTS = 429
const FIRST_SERVER_ERROR = 500
const LETTER = /\p{L}/u

interface TranslatedLine {
	text: string
	/** Language the service recognised, missing when it was told the language. */
	language?: string
}

/** The lyrics are written in the requested language already. */
export class TranslationNotNeededError extends Error {
	override name = 'TranslationNotNeededError'
}

class TranslationRequestError extends Error {
	readonly isRetryable: boolean

	constructor(message: string, isRetryable: boolean) {
		super(message)
		this.isRetryable = isRetryable
	}
}

const delay = (milliseconds: number): Promise<void> =>
	new Promise((resolve) => {
		setTimeout(resolve, milliseconds)
	})

/** `pt-BR` and `pt` are the same to a reader, but Chinese differs in script. */
const isSameLanguage = (a: string, b: string): boolean => {
	const [languageA] = a.toLowerCase().split('-')
	const [languageB] = b.toLowerCase().split('-')

	return languageA === 'zh' ? a.toLowerCase() === b.toLowerCase() : languageA === languageB
}

const normalize = (text: string): string => text.trim().toLocaleLowerCase()

const isUnchanged = (line: string, translation: string): boolean =>
	normalize(line) === normalize(translation)

/** Lines come back as `[text, language]`, or as plain text if the language was given. */
const parseLine = (line: unknown): TranslatedLine | undefined => {
	if (typeof line === 'string') {
		return { text: line }
	}

	if (Array.isArray(line) && typeof line[0] === 'string') {
		return { text: line[0], language: typeof line[1] === 'string' ? line[1] : undefined }
	}

	return undefined
}

const parseResponse = (response: unknown, expectedLines: number): TranslatedLine[] => {
	const lines = Array.isArray(response) ? response.map(parseLine) : []
	if (lines.length !== expectedLines || lines.includes(undefined)) {
		throw new TranslationRequestError('Unexpected translation response', true)
	}

	return lines as TranslatedLine[]
}

const requestOnce = async (
	lines: readonly string[],
	source: string,
	target: string,
): Promise<TranslatedLine[]> => {
	const url = new URL(TRANSLATE_URL)
	url.search = new URLSearchParams({ client: 'gtx', sl: source, tl: target }).toString()

	// Lines are separate parameters, so they cannot be merged or split by the service. As a
	// form body they are not subject to the length limit of urls, which languages outside
	// of the Latin script reach early.
	const body = new URLSearchParams(lines.map((line) => ['q', line]))
	const response = await fetch(url, {
		method: 'POST',
		body,
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
	})
	if (!response.ok) {
		throw new TranslationRequestError(
			`Translation service returned ${response.status}`,
			response.status === TOO_MANY_REQUESTS || response.status >= FIRST_SERVER_ERROR,
		)
	}

	return parseResponse(await response.json(), lines.length)
}

const request = async (
	lines: readonly string[],
	source: string,
	target: string,
): Promise<TranslatedLine[]> => {
	for (let attempt = 1; ; attempt += 1) {
		try {
			return await requestOnce(lines, source, target)
		} catch (error) {
			const isFinal = error instanceof TranslationRequestError && !error.isRetryable
			if (isFinal || attempt === MAX_ATTEMPTS) {
				throw error
			}

			await delay(RETRY_DELAY_MS * 2 ** (attempt - 1))
		}
	}
}

const createBatches = (lines: readonly string[]): string[][] => {
	const batches: string[][] = []
	let characters = 0
	for (const line of lines) {
		const batch = batches.at(-1)
		const isFull =
			batch === undefined ||
			batch.length >= MAX_BATCH_LINES ||
			characters + line.length > MAX_BATCH_CHARACTERS
		if (isFull) {
			batches.push([line])
			characters = 0
		} else {
			batch.push(line)
		}
		characters += line.length
	}

	return batches
}

const requestAll = async (
	lines: readonly string[],
	source: string,
	target: string,
): Promise<Map<string, TranslatedLine>> => {
	const translations = new Map<string, TranslatedLine>()
	for (const batch of createBatches(lines)) {
		const translated = await request(batch, source, target)
		for (const [index, line] of batch.entries()) {
			const translation = translated[index]
			if (translation) {
				translations.set(line, translation)
			}
		}
	}

	return translations
}

const translateLines = async (
	lines: readonly string[],
	target: string,
): Promise<Map<string, string>> => {
	// The service recognises the language of each line by itself. It takes short lines such as
	// "Bonjour" for the target language, romanized ones for any language, and returns them as
	// they are. A longer text is recognised reliably, so one is sent along.
	const sample = lines.join('\n').slice(0, DETECTION_SAMPLE_CHARACTERS)
	const translations = await requestAll([sample, ...lines], AUTO_DETECT, target)
	const language = translations.get(sample)?.language
	const isForeign = language !== undefined && !isSameLanguage(language, target)

	const translated = new Map<string, string>()
	const addTranslations = (found: ReadonlyMap<string, TranslatedLine>): void => {
		for (const line of lines) {
			const text = found.get(line)?.text ?? ''
			if (text.trim() && !isUnchanged(line, text)) {
				translated.set(line, text)
			}
		}
	}
	addTranslations(translations)

	const unchanged = lines.filter((line) => !translated.has(line))
	if (isForeign && unchanged.length > 0) {
		try {
			addTranslations(await requestAll(unchanged, language, target))
		} catch (error) {
			if (translated.size === 0) {
				throw error
			}
			console.warn('Some lyrics lines could not be translated', error)
		}
	}

	if (translated.size === 0) {
		throw isForeign
			? new Error(`The service cannot translate these lyrics from "${language}"`)
			: new TranslationNotNeededError('The lyrics are in the target language already')
	}

	return translated
}

const cache = new Map<string, Promise<Map<string, string>>>()

const getTranslations = (
	lines: readonly string[],
	target: string,
): Promise<Map<string, string>> => {
	const key = JSON.stringify([target, ...lines])
	const cached = cache.get(key)
	if (cached) {
		return cached
	}

	const translations = translateLines(lines, target).catch((error: unknown) => {
		if (!(error instanceof TranslationNotNeededError)) {
			cache.delete(key)
		}
		throw error
	})
	cache.set(key, translations)
	if (cache.size > MAX_CACHED_TRANSLATIONS) {
		const [oldest] = cache.keys()
		if (oldest !== undefined) {
			cache.delete(oldest)
		}
	}

	return translations
}

/**
 * Translates lyrics with Google Translate. The result has one entry per line, missing for
 * lines without words and those already in the target language.
 */
export const translateLyrics = async (
	lines: readonly string[],
	targetLanguage: string,
): Promise<(string | undefined)[]> => {
	const trimmed = lines.map((line) => line.trim())
	const unique = [...new Set(trimmed)].filter((line) => LETTER.test(line))
	if (unique.length === 0) {
		throw new TranslationNotNeededError('The lyrics have no words')
	}

	const translations = await getTranslations(unique, targetLanguage)

	return trimmed.map((line) => translations.get(line))
}
