import { getDatabase } from '#lib/db/database.ts'

const API_URL = 'https://artwork.m8tec.top/api/v1/artwork/search'
const CACHE_MAX_AGE = 7 * 24 * 60 * 60 * 1000
const WHITESPACE = /\s+/g

interface AnimatedArtwork {
	/** Playlist of an HLS stream. */
	url: string
}

interface ArtworkApiResponse {
	url?: string | null
	url_tall?: string | null
}

const normalize = (value: string): string =>
	value.trim().toLocaleLowerCase().replace(WHITESPACE, ' ')

const fetchArtwork = async (params: URLSearchParams): Promise<ArtworkApiResponse | undefined> => {
	const response = await fetch(`${API_URL}?${params.toString()}`, {
		signal: AbortSignal.timeout(15_000),
	})
	if (response.status === 404) {
		return undefined
	}

	if (!response.ok) {
		throw new Error(`Animated artwork API returned ${response.status}`)
	}

	return (await response.json()) as ArtworkApiResponse
}

/** Discloses its arguments to a third party, only call this if the user agreed to it. */
export const getAnimatedArtwork = async (
	artist: string,
	album: string,
	title?: string,
): Promise<AnimatedArtwork | undefined> => {
	const key = [artist, album, title ?? ''].map(normalize).join('|')
	const db = await getDatabase()
	const cached = await db.get('animatedArtworks', key)
	if (cached && Date.now() - cached.fetchedAt < CACHE_MAX_AGE) {
		return { url: cached.url }
	}

	const params = new URLSearchParams({ artist, album })
	if (title) {
		params.set('title', title)
	}

	let result: ArtworkApiResponse | undefined
	try {
		result = await fetchArtwork(params)
	} catch (error) {
		if (cached) {
			return { url: cached.url }
		}

		throw error
	}

	const url = result?.url ?? result?.url_tall
	if (!url) {
		return undefined
	}

	// A cache that no query reads, so there is nobody to notify about the change.
	await db.put('animatedArtworks', {
		key,
		url,
		urlTall: result?.url_tall,
		fetchedAt: Date.now(),
	})

	return { url }
}
