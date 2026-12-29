import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

/**
 * Lowest layer first. A module may import its own folder and lower layers only, never
 * another folder of its own layer. Type imports count, so do auto-imported utilities.
 */
const LAYERS = [
	['helpers', 'assets', 'theme.ts', 'app-metadata.ts'],
	['platform', 'notifications', 'attachments', 'server'],
	['db'],
	['library'],
	['audio'],
	['discovery'],
	['stores'],
	['components'],
] as const

const AUTO_IMPORTS = {
	snackbar: 'notifications',
	usePlayer: 'stores',
	useMainStore: 'stores',
	useDialogsStore: 'components',
	useMenu: 'components',
} as const

const LIB = 'src/lib'
const ROUTES_LAYER = LAYERS.length
const SOURCE_FILE = /\.(?:ts|svelte)$/
const STYLESHEET = /\.css\b/
const IMPORT = /\b(?:from\s*|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g
const COMMENT = /\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|(?<!:)\/\/.*$/gm
const AUTO_IMPORT = new RegExp(`(?<![\\w.#])(${Object.keys(AUTO_IMPORTS).join('|')})[.(]`, 'g')

const layerByFolder = new Map<string, number>(
	LAYERS.flatMap((folders, layer) => folders.map((folder) => [folder, layer] as const)),
)

const listFiles = (directory: string): string[] =>
	readdirSync(directory, { recursive: true, encoding: 'utf8' })
		.map((file) => path.posix.join(directory, file.replaceAll('\\', '/')))
		.filter((file) => SOURCE_FILE.test(file) && !file.includes('__tests__'))

const resolveImport = (file: string, specifier: string): string | undefined => {
	if (specifier.startsWith('#lib/')) {
		return path.posix.join(LIB, specifier.slice('#lib/'.length))
	}

	return specifier.startsWith('.')
		? path.posix.join(path.posix.dirname(file), specifier)
		: undefined
}

const getFolder = (file: string): string =>
	file.startsWith(`${LIB}/`) ? (file.split('/')[2] ?? '') : 'routes'

const getLayer = (folder: string): number =>
	folder === 'routes' ? ROUTES_LAYER : (layerByFolder.get(folder) ?? Number.NaN)

const problems: string[] = []

for (const file of listFiles('src')) {
	const folder = getFolder(file)
	const layer = getLayer(folder)
	if (Number.isNaN(layer)) {
		problems.push(`${file}: "${folder}" belongs to no layer, see scripts/check-architecture.ts`)
		continue
	}

	const code = readFileSync(file, 'utf8').replace(COMMENT, '')
	const imports = [...code.matchAll(IMPORT)].flatMap(([, specifier = '']) => {
		const target = resolveImport(file, specifier)

		return target?.startsWith('src/') && !STYLESHEET.test(target)
			? [{ name: specifier, folder: getFolder(target) }]
			: []
	})
	const autoImports = [...code.matchAll(AUTO_IMPORT)].map(([, name = '']) => ({
		name,
		folder: AUTO_IMPORTS[name as keyof typeof AUTO_IMPORTS],
	}))

	for (const used of [...imports, ...autoImports]) {
		if (used.folder !== folder && !(getLayer(used.folder) < layer)) {
			problems.push(`${file}: ${folder} must not use ${used.folder} (${used.name})`)
		}
	}
}

if (problems.length > 0) {
	console.error(`Layer violations:\n${[...new Set(problems)].join('\n')}`)
	process.exit(1)
}

console.info('Every module respects the layers.')
