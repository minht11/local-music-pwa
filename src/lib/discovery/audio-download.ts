const AUDIO_EXTENSIONS = ['mp3', 'm4a', 'webm', 'opus', 'ogg', 'flac', 'aac'] as const

export type AudioExtension = (typeof AUDIO_EXTENSIONS)[number]

export interface AudioDownloadInfo {
	durationSeconds: number
	mimeType: string
	extension?: string
	savedPath?: string | null
	saveError?: string | null
}

export interface AudioDownload {
	audio: Blob
	extension: AudioExtension
	durationSeconds: number
	savedPath: string | undefined
	/** Why the copy in the Music folder is missing although there is audio. */
	saveError: string | undefined
}

const HEADER_LENGTH_BYTES = 4

const normalizeExtension = (extension: string | undefined, mimeType: string): AudioExtension => {
	const known = AUDIO_EXTENSIONS.find((item) => item === extension?.toLowerCase())
	if (known) {
		return known
	}

	if (mimeType.includes('webm')) {
		return 'webm'
	}

	if (mimeType.includes('mpeg')) {
		return 'mp3'
	}

	return mimeType.includes('opus') ? 'opus' : 'm4a'
}

/**
 * Decodes the native download response: a little-endian `u32` header length,
 * a JSON header and the raw audio. Sending bytes keeps songs from being held in
 * memory several times over as base64 text.
 */
export const decodeAudioDownload = (response: ArrayBuffer): AudioDownload => {
	if (response.byteLength < HEADER_LENGTH_BYTES) {
		throw new Error(m.discoveryErrorEmptyAudio())
	}

	const headerLength = new DataView(response).getUint32(0, true)
	const audioOffset = HEADER_LENGTH_BYTES + headerLength
	if (audioOffset >= response.byteLength) {
		throw new Error(m.discoveryErrorEmptyAudio())
	}

	const header = new Uint8Array(response, HEADER_LENGTH_BYTES, headerLength)
	const info = JSON.parse(new TextDecoder().decode(header)) as AudioDownloadInfo

	return {
		audio: new Blob([new Uint8Array(response, audioOffset)], { type: info.mimeType }),
		extension: normalizeExtension(info.extension, info.mimeType),
		durationSeconds: info.durationSeconds,
		savedPath: info.savedPath ?? undefined,
		saveError: info.saveError ?? undefined,
	}
}
