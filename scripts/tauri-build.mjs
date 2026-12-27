import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const root = process.cwd()
const iconComposerFile = resolve(root, 'ios icons/music.icon')
const iconOutput = resolve(root, 'src-tauri/icons')
const args = ['dlx', '@tauri-apps/cli', 'build']

function run(command, commandArgs, options = {}) {
	const result = spawnSync(command, commandArgs, {
		stdio: 'inherit',
		...options,
	})
	if (result.error) throw result.error
	if (result.status !== 0) throw new Error(`${command} exited with status ${result.status}`)
}

function supportsIconComposer() {
	const result = spawnSync('xcrun', ['actool', '--version'], {
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
	})
	if (result.status !== 0) return false
	const version = `${result.stdout ?? ''}\n${result.stderr ?? ''}`
	const match = version.match(/<key>short-bundle-version<\/key>\s*<string>(\d+)/)
	return Boolean(match && Number(match[1]) >= 26)
}

if (process.platform === 'darwin' && supportsIconComposer()) {
	const temporaryOutput = mkdtempSync(resolve(tmpdir(), 'adi-music-icon-'))
	try {
		run('xcrun', [
			'actool', iconComposerFile,
			'--compile', temporaryOutput,
			'--platform', 'macosx',
			'--target-device', 'mac',
			'--minimum-deployment-target', '10.13',
			'--app-icon', 'music',
			'--enable-on-demand-resources', 'NO',
			'--development-region', 'en',
			'--include-all-app-icons',
			'--output-partial-info-plist', resolve(temporaryOutput, 'icon-info.plist'),
			'--errors', '--warnings',
		])
		copyFileSync(resolve(temporaryOutput, 'Assets.car'), resolve(iconOutput, 'Assets.car'))
		args.push('--config', 'src-tauri/tauri.macos.conf.json')
		console.log('Compiled native macOS adaptive icon appearances.')
	} finally {
		rmSync(temporaryOutput, { recursive: true, force: true })
	}
} else if (process.platform === 'darwin') {
	console.warn('Xcode 26+ actool not found; using rendered .icns fallback.')
}

run('pnpm', args, {
	shell: process.platform === 'win32',
	env: { ...process.env, PUBLIC_FALLBACK_PAGE: '/index.html' },
})
