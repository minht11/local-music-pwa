import { isSafari } from '#lib/helpers/utils/ua.ts'

const artworkColorCache = new Map<string, number>()

const getArtworkPrimaryColor = async (src: string): Promise<number | undefined> => {
	const cached = artworkColorCache.get(src)
	if (cached !== undefined) return cached

	try {
		const response = await fetch(src, { mode: 'cors', credentials: 'omit' })
		if (!response.ok) return undefined

		const bitmap = await createImageBitmap(await response.blob())
		const { getPrimaryColor, SMALL_ARTWORK_IMAGE_WIDTH } = await import(
			'#lib/library/scan-actions/scanner/steps/image-primary-color.ts'
		)
		try {
			const canvas = document.createElement('canvas')
			canvas.width = SMALL_ARTWORK_IMAGE_WIDTH
			canvas.height = SMALL_ARTWORK_IMAGE_WIDTH
			const context = canvas.getContext('2d', { willReadFrequently: true })
			if (!context) return undefined

			const scale = Math.max(
				SMALL_ARTWORK_IMAGE_WIDTH / bitmap.width,
				SMALL_ARTWORK_IMAGE_WIDTH / bitmap.height,
			)
			const width = bitmap.width * scale
			const height = bitmap.height * scale
			context.drawImage(
				bitmap,
				(SMALL_ARTWORK_IMAGE_WIDTH - width) / 2,
				(SMALL_ARTWORK_IMAGE_WIDTH - height) / 2,
				width,
				height,
			)

			const color = getPrimaryColor(
				context.getImageData(0, 0, canvas.width, canvas.height).data,
				canvas.width,
				canvas.height,
			)
			if (color !== undefined) {
				artworkColorCache.set(src, color)
				if (artworkColorCache.size > 64) {
					const oldest = artworkColorCache.keys().next().value
					if (oldest !== undefined) artworkColorCache.delete(oldest)
				}
			}
			return color
		} finally {
			bitmap.close()
		}
	} catch {
		// Some remote artwork hosts do not allow canvas access. Keep the
		// current/custom palette rather than breaking playback or theming.
		return undefined
	}
}

const updateThemeMetaElement = (element: Element) => {
	// Background color uses --surface color
	const surfaceColor = window.getComputedStyle(document.documentElement).backgroundColor
	element.setAttribute('content', surfaceColor)
}

const updateWindowTileBarColor = (isDark: boolean) => {
	// Safari does not respect media queries on theme meta element,
	// so instead we update all elements every time
	if (isSafari()) {
		const metaTags = document.querySelectorAll('meta[name="theme-color"]')

		for (const element of metaTags) {
			updateThemeMetaElement(element)
		}

		return
	}

	const element = document.querySelector(
		`meta[name="theme-color"][media="(prefers-color-scheme: ${isDark ? 'dark' : 'light'})"]`,
	)

	if (element) {
		updateThemeMetaElement(element)
	}
}

export const setupTheme = (): void => {

	// Apply saved user CSS on every route, not only while Settings is mounted.
	const applyCustomCss = () => {
		let styleElement = document.getElementById('adi-music-custom-css') as HTMLStyleElement | null
		if (!styleElement) {
			styleElement = document.createElement('style')
			styleElement.id = 'adi-music-custom-css'
			document.head.append(styleElement)
		}
		styleElement.textContent = localStorage.getItem('adi-music-custom-css-enabled') !== 'false' ? localStorage.getItem('adi-music-custom-css') ?? '' : ''
	}
	applyCustomCss()
	window.addEventListener('adi-music-custom-css-change', applyCustomCss)

	const player = usePlayer()
	const mainStore = useMainStore()
	let updateGeneration = 0

	$effect.pre(() => {
		const generation = ++updateGeneration
		const isDark = true
		const pickArtwork = mainStore.pickColorFromArtwork
		const artworkArgb = pickArtwork ? player.activeTrack?.primaryColor : undefined
		const artworkSrc = pickArtwork ? player.artworkSrc : undefined
		const customPalette = mainStore.customThemePaletteHex

		void (async () => {
			const argbOrHex =
				artworkArgb ??
				(artworkSrc ? await getArtworkPrimaryColor(artworkSrc) : undefined) ??
				customPalette

			if (generation !== updateGeneration) return

			const { updateThemeCssVariables } = await import('#lib/theme.ts')
			if (generation !== updateGeneration) return

			updateThemeCssVariables(argbOrHex ?? null, isDark)
			updateWindowTileBarColor(isDark)
		})()
	})
}
