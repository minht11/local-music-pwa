import { prefersReducedMotion } from 'svelte/motion'
import { getPersistedValue, persist } from '#lib/helpers/persist.svelte.ts'

export type AppMotion = 'normal' | 'reduced'
export type AppMotionOption = AppMotion | 'auto'

export const getPersistedLibrarySplitLayoutEnabled = (): boolean =>
	getPersistedValue('main', 'librarySplitLayoutEnabled', true)

/** @public */
export class MainStore {
	motion: AppMotionOption = $state('auto')

	get isReducedMotion(): boolean {
		const motion = this.motion === 'auto' ? prefersReducedMotion.current : this.motion

		return motion === 'reduced'
	}

	pickColorFromArtwork: boolean = $state(true)

	/** Looking up covers discloses what is played to a third party, so it is opt-in. */
	animatedArtworkEnabled: boolean = $state(false)

	customThemePaletteHex: string | null = $state(null)

	appInstallPromptEvent: BeforeInstallPromptEvent | null = $state(null)

	librarySplitLayoutEnabled: boolean = $state(true)

	constructor() {
		persist('main', this, [
			'motion',
			'pickColorFromArtwork',
			'animatedArtworkEnabled',
			'customThemePaletteHex',
			'librarySplitLayoutEnabled',
		])
	}
}
