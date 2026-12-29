import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

// Writes `latest.json`, which installed desktop apps read to find updates.
// Usage: node scripts/create-updater-manifest.mjs <directory with signed bundles>

/** Platforms served by each kind of updater bundle. The macOS bundle is universal. */
const PLATFORMS_BY_SUFFIX = {
	'.app.tar.gz': ['darwin-aarch64', 'darwin-x86_64'],
	// The bare Windows entry serves apps that predate installer specific updates.
	'-setup.exe': ['windows-x86_64', 'windows-x86_64-nsis'],
	'.msi': ['windows-x86_64-msi'],
}

const [root] = process.argv.slice(2)
const { RELEASE_VERSION: version, REPOSITORY: repository } = process.env
if (!(root && version && repository)) {
	throw new Error('A bundle directory, RELEASE_VERSION and REPOSITORY are required.')
}

const platforms = {}
for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
	const suffix = Object.keys(PLATFORMS_BY_SUFFIX).find((item) => file.endsWith(item))
	const signaturePath = path.join(root, `${file}.sig`)
	if (!(suffix && existsSync(signaturePath))) {
		continue
	}

	// GitHub replaces the spaces in the names of release assets.
	const asset = encodeURIComponent(path.basename(file).replaceAll(' ', '.'))
	for (const platform of PLATFORMS_BY_SUFFIX[suffix]) {
		platforms[platform] = {
			url: `https://github.com/${repository}/releases/download/v${version}/${asset}`,
			signature: readFileSync(signaturePath, 'utf8'),
		}
	}
}

const missing = Object.values(PLATFORMS_BY_SUFFIX)
	.flat()
	.filter((platform) => !platforms[platform])
if (missing.length > 0) {
	throw new Error(`No signed updater bundle was found for: ${missing.join(', ')}`)
}

const manifest = {
	version,
	notes: 'A new version of Adi Music is available.',
	pub_date: new Date().toISOString(),
	platforms,
}
writeFileSync(path.join(root, 'latest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
