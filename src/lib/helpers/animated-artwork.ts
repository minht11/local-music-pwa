import { getDatabase } from '#lib/db/database.ts'

const API_URL = 'https://artwork.m8tec.top/api/v1/artwork/search'
const CACHE_MAX_AGE = 7 * 24 * 60 * 60 * 1000

export interface AnimatedArtworkResult {
	url: string
	urlTall?: string | null
}

const normalize = (value: string) => value.trim().toLocaleLowerCase().replace(/\s+/g, ' ')

export const getAnimatedArtwork = async (
	artist: string,
	album: string,
	title?: string,
): Promise<AnimatedArtworkResult | undefined> => {
	const key = [artist, album].map(normalize).join('|')
	const db = await getDatabase()
	const cached = await db.get('animatedArtworks', key)

	if (cached && Date.now() - cached.fetchedAt < CACHE_MAX_AGE) {
		return { url: cached.url, urlTall: cached.urlTall }
	}

	const params = new URLSearchParams({ artist, album })
	if (title) params.set('title', title)

	let response: Response
	try {
		response = await fetch(`${API_URL}?${params.toString()}`)
	} catch (error) {
		if (cached) return { url: cached.url, urlTall: cached.urlTall }
		throw error
	}
	if (response.status === 404) return undefined
	if (!response.ok) {
		if (cached) return { url: cached.url, urlTall: cached.urlTall }
		throw new Error(`Animated artwork API returned ${response.status}`)
	}

	const result = (await response.json()) as {
		url?: string | null
		url_tall?: string | null
	}

	if (!result.url && !result.url_tall) return undefined

	const entry = {
		key,
		url: result.url ?? result.url_tall!,
		urlTall: result.url_tall,
		fetchedAt: Date.now(),
	}
	await db.put('animatedArtworks', entry)

	return { url: entry.url, urlTall: entry.urlTall }
}
