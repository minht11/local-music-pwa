const BASE64_CHUNK_SIZE = 32_768

/** Loads and decodes an image, so that broken artwork is never handed to the system. */
export const canDecodeImage = async (source: string): Promise<boolean> => {
	const image = new Image()
	image.src = source
	try {
		await image.decode()

		return true
	} catch {
		return false
	}
}

export const blobToBase64 = async (blob: Blob): Promise<string> => {
	const bytes = new Uint8Array(await blob.arrayBuffer())
	let binary = ''
	for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_SIZE) {
		binary += String.fromCharCode(...bytes.subarray(offset, offset + BASE64_CHUNK_SIZE))
	}

	return btoa(binary)
}
