import { describe, expect, it } from 'vitest'
import { type AudioDownloadInfo, decodeAudioDownload } from '#lib/discovery/audio-download.ts'

const encode = (info: AudioDownloadInfo, audio: number[]): ArrayBuffer => {
	const header = new TextEncoder().encode(JSON.stringify(info))
	const bytes = new Uint8Array(4 + header.length + audio.length)
	new DataView(bytes.buffer).setUint32(0, header.length, true)
	bytes.set(header, 4)
	bytes.set(audio, 4 + header.length)

	return bytes.buffer
}

describe('decodeAudioDownload', () => {
	it('separates the header from the audio', async () => {
		const response = encode(
			{ durationSeconds: 12.5, mimeType: 'audio/mp4', extension: 'M4A', savedPath: null },
			[1, 2, 3],
		)

		const { audio, ...info } = decodeAudioDownload(response)

		expect(info).toEqual({ durationSeconds: 12.5, extension: 'm4a', savedPath: undefined })
		expect(audio.type).toBe('audio/mp4')
		expect([...new Uint8Array(await audio.arrayBuffer())]).toEqual([1, 2, 3])
	})

	it('derives the extension from the type when it is missing', () => {
		const response = encode({ durationSeconds: 1, mimeType: 'audio/webm' }, [1])

		expect(decodeAudioDownload(response).extension).toBe('webm')
	})

	it.each([
		['an empty response', new ArrayBuffer(0)],
		['a response without audio', encode({ durationSeconds: 1, mimeType: 'audio/mp4' }, [])],
	])('rejects %s', (_, response) => {
		expect(() => decodeAudioDownload(response)).toThrow()
	})
})
