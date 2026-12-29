import { resolveInnerTubeMetadata } from './innertube.ts'
import { cacheSongMetadata } from './metadata-cache.ts'
import { type DiscoverySong, mergeSongMetadata, parseDurationMs } from './song.ts'

const APPLE_ARTWORK_HOST = 'mzstatic.com'

export const isAppleArtworkUrl = (url: string): boolean =>
	url.startsWith('https://') && url.includes(APPLE_ARTWORK_HOST)

interface ResolvedSong {
	song: DiscoverySong
	/** Album cover verified against Apple's catalogue, if a match was found. */
	appleArtwork: string | undefined
}

/** Looks up missing metadata of a song and remembers the result for later searches. */
export const resolveSongMetadata = async (song: DiscoverySong): Promise<ResolvedSong> => {
	const resolved = await resolveInnerTubeMetadata(song.videoId, song.title, song.artist)
	const merged = mergeSongMetadata(song, {
		title: resolved.title,
		artist: resolved.artist,
		artists: resolved.artists,
		album: resolved.album,
		artwork: resolved.thumbnail,
		duration: parseDurationMs(resolved.duration),
		year: resolved.year,
		releaseDate: resolved.releaseDate,
		genre: resolved.genre,
		itunesTrackId: resolved.itunesTrackId,
		metadataResolved: resolved.isFinal,
	})
	cacheSongMetadata([merged])

	return {
		song: merged,
		appleArtwork: isAppleArtworkUrl(resolved.thumbnail) ? resolved.thumbnail : undefined,
	}
}
