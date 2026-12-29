const CATEGORIES = {
	trending: { label: m.discoveryCategoryTrending, query: 'top songs' },
	pop: { label: m.discoveryCategoryPop, query: 'top pop hits' },
	'hip-hop': { label: m.discoveryCategoryHipHop, query: 'top hip hop songs' },
	indie: { label: m.discoveryCategoryIndie, query: 'indie pop songs' },
	electronic: { label: m.discoveryCategoryElectronic, query: 'electronic dance hits' },
	'lo-fi': { label: m.discoveryCategoryLoFi, query: 'lofi chill beats' },
	bollywood: { label: m.discoveryCategoryBollywood, query: 'top bollywood songs' },
} as const

export type DiscoveryCategoryId = keyof typeof CATEGORIES

export const DEFAULT_CATEGORY: DiscoveryCategoryId = 'trending'

export const DISCOVERY_CATEGORY_IDS = Object.keys(CATEGORIES) as DiscoveryCategoryId[]

export const isDiscoveryCategoryId = (value: string | undefined): value is DiscoveryCategoryId =>
	value !== undefined && Object.hasOwn(CATEGORIES, value)

export const getCategoryLabel = (id: DiscoveryCategoryId): string => CATEGORIES[id].label()

export const getCategoryQuery = (id: DiscoveryCategoryId): string => CATEGORIES[id].query
