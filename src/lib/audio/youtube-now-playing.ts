export interface YouTubeMetadata {
	title: string
	artist: string
	album: string
	artwork?: string
}

/** On macOS, WebKit's card for the YouTube video is the only Now Playing entry. */
export const usesWebKitNowPlaying = (): boolean =>
	typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')

let latest: YouTubeMetadata | undefined
const listeners = new Set<() => void>()

export const getYouTubeMetadata = (): YouTubeMetadata | undefined => latest

export const publishYouTubeMetadata = (metadata: YouTubeMetadata): void => {
	latest = metadata
	for (const listener of listeners) {
		listener()
	}
}

export const onYouTubeMetadata = (listener: () => void): (() => void) => {
	listeners.add(listener)
	return () => listeners.delete(listener)
}
