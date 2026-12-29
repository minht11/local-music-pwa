import { redirect } from '@sveltejs/kit'
import { resolve } from '$app/paths'
import { isDesktopApp } from '#lib/platform/desktop.ts'
import type { PageLoad } from './$types.d.ts'

/** Searching YouTube Music needs native requests, which browsers do not allow. */
export const load: PageLoad = () => {
	if (!isDesktopApp()) {
		redirect(307, resolve('/(app)/library/[[slug=libraryEntities]]', { slug: 'tracks' }))
	}
}
