import { blobToBase64, canDecodeImage } from '#lib/platform/image.ts'

export interface YouTubeMetadata {
	title: string
	artist: string
	album: string
	artwork?: string
}

/** On macOS, WebKit's card for the YouTube video is the only Now Playing entry. */
export const usesWebKitNowPlaying = (): boolean =>
	typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')

const MAX_CACHED_ARTWORKS = 20

interface Publication {
	videoId: string
	metadata: YouTubeMetadata
}

let requested: Publication | undefined
let published: Publication | undefined
const listeners = new Map<() => void, string>()
/** Artwork that decoded, as a url the YouTube frame can load. */
const loadedArtwork = new Map<string, string | undefined>()

/** Metadata of the video, or nothing if another track has been published since. */
export const getYouTubeMetadata = (videoId: string): YouTubeMetadata | undefined =>
	published?.videoId === videoId ? published.metadata : undefined

const publish = (publication: Publication): void => {
	const source = publication.metadata.artwork
	published = {
		...publication,
		metadata: {
			...publication.metadata,
			artwork: source ? loadedArtwork.get(source) : undefined,
		},
	}
	for (const [listener, videoId] of listeners) {
		if (videoId === publication.videoId) {
			listener()
		}
	}
}

/** The YouTube frame has another origin and therefore cannot read `blob:` urls of the app. */
const toFrameUrl = async (source: string): Promise<string | undefined> => {
	if (!(await canDecodeImage(source))) {
		return undefined
	}

	if (!source.startsWith('blob:')) {
		return source
	}

	const blob = await (await fetch(source)).blob()

	return `data:${blob.type || 'image/jpeg'};base64,${await blobToBase64(blob)}`
}

const loadArtwork = async (publication: Publication, source: string): Promise<void> => {
	const url = await toFrameUrl(source).catch(() => undefined)
	loadedArtwork.set(source, url)
	if (loadedArtwork.size > MAX_CACHED_ARTWORKS) {
		const [oldest] = loadedArtwork.keys()
		if (oldest !== undefined) {
			loadedArtwork.delete(oldest)
		}
	}
	if (url && requested === publication) {
		publish(publication)
	}
}

const isSame = (a: Publication, b: Publication): boolean =>
	a.videoId === b.videoId &&
	a.metadata.title === b.metadata.title &&
	a.metadata.artist === b.metadata.artist &&
	a.metadata.album === b.metadata.album &&
	a.metadata.artwork === b.metadata.artwork

/**
 * Shows the metadata right away and its artwork once that has loaded. Publishing the same
 * metadata again does nothing, because WebKit would load the artwork anew.
 */
export const publishYouTubeMetadata = (videoId: string, metadata: YouTubeMetadata): void => {
	const publication: Publication = { videoId, metadata }
	if (requested && isSame(requested, publication)) {
		return
	}

	requested = publication
	publish(publication)
	const { artwork } = metadata
	if (artwork && !loadedArtwork.get(artwork)) {
		void loadArtwork(publication, artwork)
	}
}

/** Subscribes the player of a video to its metadata. */
export const onYouTubeMetadata = (videoId: string, listener: () => void): (() => void) => {
	listeners.set(listener, videoId)

	return () => listeners.delete(listener)
}

/** Whether a YouTube frame, and with it WebKit's Now Playing card, exists for the video. */
export const hasYouTubeFrame = (videoId: string): boolean =>
	[...listeners.values()].includes(videoId)
