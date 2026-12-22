import { flushSync } from 'svelte'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { EqualizerStore } from '#lib/stores/player/equalizer.svelte.ts'

const cleanups: (() => void)[] = []

const createStore = (): EqualizerStore => {
	let store!: EqualizerStore
	cleanups.push(
		$effect.root(() => {
			store = new EqualizerStore({ initialized: false } as never)
		}),
	)
	flushSync()

	return store
}

beforeEach(() => {
	localStorage.clear()
})

afterEach(() => {
	for (const cleanup of cleanups.splice(0)) {
		cleanup()
	}
})

it('restores a band changed before any preset was applied', () => {
	createStore().setBand(2, 7)
	flushSync()

	const restored = createStore()

	expect(restored.bands[2]).toBe(7)
	expect(restored.selectedPreset).toBe(null)
})
