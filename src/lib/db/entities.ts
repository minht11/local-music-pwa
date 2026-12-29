import type { FileEntity } from '#lib/platform/file-system.ts'

export type LibraryStoreName = 'tracks' | 'albums' | 'artists' | 'playlists'

/**
 * Used in browsers where `showDirectoryPicker` is not supported.
 * `file` field is gonna be `File` in those browsers,
 * or if user has tracks from previous application version
 * where directories were not used `FileSystemHandle`.
 */
export const LEGACY_NO_NATIVE_DIRECTORY = -1

/** Special type of playlist which user cannot modify */
export const FAVORITE_PLAYLIST_ID = -1
export const FAVORITE_PLAYLIST_UUID = 'favorites'

/**
 * Used to represent unknown Artist/Album and other values inside database
 * Using ~ so when sorting items are always at the end
 */
export const UNKNOWN_ITEM = '~\0unknown'

export type UnknownItem = typeof UNKNOWN_ITEM

/**
 * Version number for the metadata schema stored in the database.
 * Increment this whenever new metadata fields are added so when rescanning tracks
 * existing tracks can be updated.
 *
 * v1: added format.codec
 *
 * v2: artwork moved out of tracks/albums into the content-addressed `images`
 * store referenced by `imageHash`.
 */
export const CURRENT_METADATA_VERSION = 2

export type StringOrUnknownItem = (string & {}) | UnknownItem

interface BaseMusicItem {
	id: number
	name: string
}

export interface ParsedTrackData {
	name: string
	album: StringOrUnknownItem
	artists: StringOrUnknownItem[]
	year: StringOrUnknownItem
	duration: number
	genre: string[]
	trackNo: number
	trackOf: number
	discNo: number
	discOf: number
	language?: string
	imageHash?: string
	/** Public source artwork URL retained for Discord Rich Presence when a Discovery track is saved offline. */
	artworkUrl?: string
	/** @legacy Legacy inline artwork blobs. Present only on tracks scanned before metadata v2. */
	image?: {
		optimized: boolean
		small: Blob
		full: Blob
	}
	primaryColor?: number
	/** See {@link CURRENT_METADATA_VERSION}. Absent on tracks scanned before this field existed (treat as 0). */
	metadataVersion?: number
	format?: {
		codec: string
	}
}

export interface UnknownTrack extends ParsedTrackData {
	uuid: string
	file: FileEntity
	scannedAt: number
	fileName: string
	directory: number
	metadataVersion?: number
}

export interface Track extends BaseMusicItem, UnknownTrack {}

export interface Album extends BaseMusicItem {
	uuid: string
	artists: string[]
	year?: string
	imageHash?: string
	/** @legacy Legacy inline artwork blob. Present only on tracks scanned before metadata v2. */
	image?: Blob
}

export interface ImageRecord {
	/** SHA-256 hex digest of the original embedded picture bytes. Doubles as the primary key. */
	hash: string
	optimized: boolean
	full: Blob
	small: Blob
	primaryColor?: number
}

export interface Artist extends BaseMusicItem {
	uuid: string
}

export interface PlaylistSource {
	type: 'youtube'
	id: string
}

export interface Playlist extends BaseMusicItem {
	uuid: string
	description: string
	createdAt: number
	/** Remote playlist this one was imported from. */
	source?: PlaylistSource
}

export interface PlaylistEntry {
	id: number
	playlistId: number
	trackId: number
	addedAt: number
}

export interface PlayHistorySnapshot {
	name: string
	artist: string
	album: string
	artworkUrl: string
	/** In milliseconds, unlike `Track.duration`. */
	duration: number
	/** `stream` only exists in entries recorded by earlier versions. */
	source: 'youtube' | 'stream'
	youtubeVideoId?: string
}

export interface PlayHistoryEntry {
	id: number
	trackId: number
	playedAt: number
	/** Metadata for external tracks that are intentionally not part of the offline library. */
	snapshot?: PlayHistorySnapshot
}

export interface Directory {
	id: number
	handle: FileSystemDirectoryHandle
}
