import { parseBuffer } from 'music-metadata'
import { sha256Hex } from '#lib/helpers/hash.ts'
import { CURRENT_METADATA_VERSION, type ParsedTrackData, UNKNOWN_ITEM } from '#lib/library/types.ts'

// This limit is a bit arbitrary.
const FILE_SIZE_LIMIT_300MB = 300 * 1024 * 1024

const artistSeparatorRegex = /,|&/

export interface ParsedArtwork {
	blob: Blob
	/** SHA-256 hex of the blob's bytes. */
	hash: string
}

/** @public */
export interface ParsedTrack {
	data: ParsedTrackData
	artwork?: ParsedArtwork
}

/** @public */
export const parseTrackMetadata = async (file: File): Promise<ParsedTrack | null> => {
	// Ignore files bigger than limit because of
	// potential performance issues.
	if (file.size > FILE_SIZE_LIMIT_300MB) {
		return null
	}

	// Loading whole file into memory all at once is faster than streaming it,
	// especially on Android where many small FS reads can be very slow.
	const arrayBuffer = await file.arrayBuffer()
	const buffer = new Uint8Array(arrayBuffer)

	const tags = await parseBuffer(
		buffer,
		{
			mimeType: file.type,
			size: file.size,
		},
		{
			duration: true,
			mkvUseIndex: true,
			skipPostHeaders: true,
		},
	)

	const { common } = tags

	let artwork: ParsedArtwork | undefined
	const picture = common.picture?.[0]
	if (picture) {
		// Can be a view into the whole file, so only the blob, which copies the bytes, may be kept.
		const bytes = picture.data as Uint8Array<ArrayBuffer>
		artwork = {
			blob: new Blob([bytes], { type: picture.format }),
			hash: await sha256Hex(bytes),
		}
	}

	const artists =
		common
			.getArtists()
			?.flatMap((artist) => artist.split(artistSeparatorRegex))
			.map((artist) => artist.trim()) ?? []

	const trackData: ParsedTrackData = {
		name: common.title || file.name,
		album: common.album ?? UNKNOWN_ITEM,
		artists: artists.length > 0 ? artists : [UNKNOWN_ITEM],
		genre: common.genres ?? [],
		trackNo: common.trackNumber ?? 0,
		trackOf: common.trackTotal ?? 0,
		discNo: common.discNumber ?? 0,
		discOf: common.discTotal ?? 0,
		year: common.year?.toString() ?? UNKNOWN_ITEM,
		duration: tags.format.duration ?? 0,
		language: common.language?.trim(),
		metadataVersion: CURRENT_METADATA_VERSION,
		format: {
			codec: tags.format.codec ?? '',
		},
	}

	return {
		data: trackData,
		artwork,
	}
}
