import { type StringOrUnknownItem, UNKNOWN_ITEM } from '#lib/db/entities.ts'

const isKnownItem = (value: StringOrUnknownItem | undefined): value is string =>
	Boolean(value) && value !== UNKNOWN_ITEM

export const formatArtists = (artists: readonly StringOrUnknownItem[]): string =>
	artists.filter(isKnownItem).join(', ')

export const formatNameOrUnknown = (name: StringOrUnknownItem, fallback = m.unknown()): string =>
	name === UNKNOWN_ITEM ? fallback : name

/** Returns `undefined` for the unknown sentinel and empty values. */
export const knownOrUndefined = (value: StringOrUnknownItem | undefined): string | undefined =>
	isKnownItem(value) ? value : undefined
