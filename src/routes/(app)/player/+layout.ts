import { defineViewTransitionMatcher } from '#lib/components/view-transitions.svelte.ts'
import { getDatabase } from '#lib/db/database.ts'
import { createPageQuery, type PageQueryResult } from '#lib/db/query/page-query.svelte.ts'
import { isSafari } from '#lib/platform/ua.ts'
import type { LayoutLoad } from './$types.ts'
import { getLayoutProps } from './layout-props.ts'

interface LoadResult {
	historyTrackIds: PageQueryResult<import('#lib/db/entities.ts').PlayHistoryEntry[]>
	noPlayerOverlay: boolean
	htmlOverflow: 'auto'
}

const createPlayHistoryQuery = () =>
	createPageQuery({
		key: [],
		fetcher: async () => {
			const db = await getDatabase()
			try {
				return (await db.getAllFromIndex('playHistory', 'playedAt')).reverse()
			} catch {
				// Older local databases may not have the expected index after an
				// interrupted migration. Reading the store directly keeps the player
				// route usable while preserving the same newest-first ordering.
				return (await db.getAll('playHistory')).sort((a, b) => b.playedAt - a.playedAt)
			}
		},
		onDatabaseChange: (changes, actions) => {
			for (const change of changes) {
				if (change.storeName === 'playHistory') {
					void actions.refetch()
					return
				}
			}
		},
	})

export const load: LayoutLoad = async (): Promise<LoadResult> => {
	defineViewTransitionMatcher((to, from) => {
		const playerRouteId = '/(app)/player'
		const prevRouteWasPlayer = from.startsWith(playerRouteId)
		const nextRouteIsPlayer = to.startsWith(playerRouteId)

		const { layoutMode } = getLayoutProps(to)

		if (prevRouteWasPlayer && nextRouteIsPlayer) {
			if (layoutMode === 'both' || (layoutMode === 'details' && from !== playerRouteId)) {
				return { view: 'disabled' }
			}

			return null
		}

		if (layoutMode === 'both' && isSafari()) {
			return null
		}

		if (prevRouteWasPlayer) {
			return { view: 'player', backwards: true }
		}

		if (nextRouteIsPlayer) {
			return { view: 'player' }
		}

		return null
	})

	const historyTrackIds = await createPlayHistoryQuery()

	return {
		historyTrackIds,
		noPlayerOverlay: true,
		htmlOverflow: 'auto',
	}
}
