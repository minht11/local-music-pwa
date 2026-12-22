/** Returns `undefined` if nothing valid is stored, `null` is a value like any other. */
const getValue = (key: string): unknown => {
	try {
		const valueRaw = localStorage.getItem(key)

		return valueRaw === null ? undefined : JSON.parse(valueRaw)
	} catch (error) {
		console.error(`Failed to get persisted value for key "${key}"`, error)

		return undefined
	}
}

const getStorageKey = (storeName: string, key: string) => `snaeplayer-${storeName}.${key}`

export const getPersistedValue = <T, D = null>(
	storeName: string,
	key: string,
	defaultValue: D = null as D,
): T | D => {
	const fullKey = getStorageKey(storeName, key)
	const value = getValue(fullKey) as T | null | undefined

	return value ?? defaultValue
}

export const persist = <T>(storeName: string, instance: T, keys: (keyof T & string)[]): void => {
	$effect.root(() => {
		for (const key of keys) {
			const storageKey = getStorageKey(storeName, key)

			const value = getValue(storageKey)
			if (value !== undefined) {
				instance[key] = value as T[typeof key]
			}

			let initial = true
			$effect(() => {
				const updatedValue = instance[key]

				if (initial) {
					initial = false
					return
				}

				localStorage.setItem(storageKey, JSON.stringify(updatedValue))
			})
		}
	})
}
