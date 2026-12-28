import { afterEach, describe, expect, it } from 'vitest'
import {
	argbFromHex,
	getThemePaletteRgbEntries,
	PALETTE_TOKENS_KEYS,
	updateThemeCssVariables,
} from '#lib/theme.ts'

const SNAPSHOT_SEEDS = [
	'#000000',
	'#ffffff',
	'#808080',
	'#ff0000',
	'#00ff00',
	'#0000ff',
	'#00ffff',
	'#ff00ff',
	'#ffff00',
	'#cc9724',
	'#6750a4',
	'#0b57d0',
	'#ff6d00',
] as const

const PALETTES = SNAPSHOT_SEEDS.map((seed) => ({
	seed,
	entries: getThemePaletteRgbEntries(argbFromHex(seed)),
}))

describe('theme palette generation', () => {
	it.each(PALETTES)('generates a stable palette for $seed', ({ seed, entries }) => {
		expect(getThemePaletteRgbEntries(argbFromHex(seed))).toEqual(entries)
		expect(entries).toHaveLength(PALETTE_TOKENS_KEYS.length)
		expect(entries.map(([, hex]) => hex)).toEqual(
			expect.arrayContaining([expect.stringMatching(/^#[\da-f]{6}$/i)]),
		)
		expect(entries.every(([, hex]) => /^#[\da-f]{6}$/i.test(hex))).toBe(true)
	})
})

describe('theme seed handling', () => {
	it('accepts artwork ARGB and picker hex seeds identically', () => {
		expect(getThemePaletteRgbEntries(0xff_cc_97_24)).toEqual(
			getThemePaletteRgbEntries(argbFromHex('#cc9724')),
		)
		expect(getThemePaletteRgbEntries(0)).toEqual(
			getThemePaletteRgbEntries(argbFromHex('#000000')),
		)
	})

	it('rejects invalid hex seeds', () => {
		expect(() => argbFromHex('')).toThrow()
		expect(() => argbFromHex('#invalid')).toThrow()
		expect(() => argbFromHex('#fff')).toThrow()
		expect(() => argbFromHex('#12345678')).toThrow()
	})

	it('rejects non-finite numeric seeds', () => {
		expect(() => getThemePaletteRgbEntries(Number.NaN)).toThrow()
		expect(() => getThemePaletteRgbEntries(Number.POSITIVE_INFINITY)).toThrow()
		expect(() => getThemePaletteRgbEntries(Number.NEGATIVE_INFINITY)).toThrow()
	})
})

describe('theme CSS variables', () => {
	afterEach(() => {
		updateThemeCssVariables(null)
	})

	it('applies a picker hex seed at the public boundary', () => {
		updateThemeCssVariables('#cc9724')

		for (const [role, hex] of getThemePaletteRgbEntries(0xff_cc_97_24)) {
			expect(document.documentElement.style.getPropertyValue(`--color-${role}`)).toBe(hex)
		}
	})

	it('applies black as a valid seed', () => {
		updateThemeCssVariables(0)

		for (const [role, hex] of getThemePaletteRgbEntries(0)) {
			expect(document.documentElement.style.getPropertyValue(`--color-${role}`)).toBe(hex)
		}
	})

	it('clears theme overrides on reset', () => {
		updateThemeCssVariables('#cc9724')
		updateThemeCssVariables(null)

		for (const role of PALETTE_TOKENS_KEYS) {
			expect(document.documentElement.style.getPropertyValue(`--color-${role}`)).toBe('')
		}
	})

	it('replaces an existing theme', () => {
		updateThemeCssVariables('#cc9724')
		updateThemeCssVariables('#6750a4')

		for (const [role, hex] of getThemePaletteRgbEntries(argbFromHex('#6750a4'))) {
			expect(document.documentElement.style.getPropertyValue(`--color-${role}`)).toBe(hex)
		}
	})
})
