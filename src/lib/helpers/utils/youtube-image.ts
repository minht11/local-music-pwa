const YOUTUBE_IMAGE_HOSTS = [
	'ytimg.com',
	'youtube.com',
	'googlevideo.com',
	'googleusercontent.com',
	'ggpht.com',
]

const isHostedBy = (url: string, hosts: readonly string[]): boolean => {
	let hostname: string
	try {
		hostname = new URL(url).hostname.toLowerCase()
	} catch {
		return false
	}

	return hosts.some((host) => hostname === host || hostname.endsWith(`.${host}`))
}

/**
 * YouTube hosts serve video frames and avatars next to real covers, so these urls
 * cannot be trusted as the album cover shown by the operating system or Discord.
 */
export const isYouTubeImageUrl = (url: string): boolean => isHostedBy(url, YOUTUBE_IMAGE_HOSTS)

/** A frame of the video or its thumbnail, never an album cover. */
export const isVideoFrameUrl = (url: string): boolean => isHostedBy(url, ['ytimg.com'])
