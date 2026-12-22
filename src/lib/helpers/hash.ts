/**
 * SHA-256 hex digest of the bytes.
 */
export const sha256Hex = async (bytes: Uint8Array<ArrayBuffer>): Promise<string> => {
	const digest = await crypto.subtle.digest('SHA-256', bytes)

	let hex = ''
	for (const byte of new Uint8Array(digest)) {
		hex += byte.toString(16).padStart(2, '0')
	}

	return hex
}
