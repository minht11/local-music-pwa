import { copyFileSync, cpSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const root = process.cwd()
const iconComposerFile = resolve(root, 'ios icons/music.icon')
const iconOutput = resolve(root, 'src-tauri/icons')
const args = ['dlx', '@tauri-apps/cli', 'build']

// Tauri's built-in macOS DMG script can intermittently fail on hosted runners
// with `hdiutil: create failed - Resource busy`. Build the .app and updater
// archive with Tauri, then create the DMG ourselves with isolated temp files
// and bounded retries.

function run(command, commandArgs, options = {}) {
	const result = spawnSync(command, commandArgs, {
		stdio: 'inherit',
		...options,
	})
	if (result.error) throw result.error
	if (result.status !== 0) throw new Error(`${command} exited with status ${result.status}`)
}

function supportsIconComposer() {
	const result = spawnSync('xcodebuild', ['-version'], {
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
	})
	if (result.status !== 0) return false
	const version = result.stdout ?? ''
	const match = version.match(/Xcode ([0-9]+)/)
	return Boolean(match && Number(match[1]) >= 26)
}

if (process.platform === 'win32') {
	// Tauri's Rust icon encoder produces the Windows resource ICO. The custom
	// renderer's PNG-in-ICO output is valid on modern Windows, but some
	// resource/installer paths fail to consume it consistently.
	const temporaryOutput = mkdtempSync(resolve(tmpdir(), 'adi-music-windows-icon-'))
	try {
		run('pnpm', [
			'dlx', '@tauri-apps/cli', 'icon',
			resolve(iconOutput, 'icon-1024.png'),
			'--output', temporaryOutput,
		], { shell: true })
		copyFileSync(resolve(temporaryOutput, 'icon.ico'), resolve(iconOutput, 'icon.ico'))
		console.log('Generated Windows ICO with the Tauri native icon encoder.')
	} finally {
		rmSync(temporaryOutput, { recursive: true, force: true })
	}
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
		args.push('--config', 'src-tauri/tauri.adaptive-icon.conf.json')
		console.log('Compiled native macOS adaptive icon appearances.')
	} finally {
		rmSync(temporaryOutput, { recursive: true, force: true })
	}
} else if (process.platform === 'darwin') {
	console.warn('Xcode 26+ actool not found; using rendered .icns fallback.')
}

if (process.platform === 'darwin') {
	// Avoid Tauri's bundle_dmg.sh; it is the source of intermittent hdiutil
	// Resource busy failures on GitHub-hosted macOS runners.
	args.push('--bundles', 'app')
}

run('pnpm', args, {
	shell: process.platform === 'win32',
	env: { ...process.env, PUBLIC_FALLBACK_PAGE: '/index.html' },
})

if (process.platform === 'darwin') {
	const bundleRoot = resolve(root, 'src-tauri/target/release/bundle')
	const appPath = resolve(bundleRoot, 'macos/Adi Music.app')
	const dmgDirectory = resolve(bundleRoot, 'dmg')
	const dmgPath = resolve(dmgDirectory, 'Adi Music_aarch64.dmg')
	const temporaryDmg = resolve(dmgDirectory, `.adi-music-${process.pid}.dmg`)
	const { mkdirSync, existsSync, renameSync, unlinkSync } = await import('node:fs')

	if (!existsSync(appPath)) throw new Error(`Expected macOS app bundle was not created: ${appPath}`)
	mkdirSync(dmgDirectory, { recursive: true })

	// This custom DMG path bypasses Tauri's DMG bundler, so it must create the
	// conventional Applications shortcut itself. Stage the app and /Applications.
	const dmgSource = mkdtempSync(resolve(tmpdir(), 'adi-music-dmg-'))
	try {
		cpSync(appPath, resolve(dmgSource, 'Adi Music.app'), { recursive: true })
		symlinkSync('/Applications', resolve(dmgSource, 'Applications'), 'dir')

		let created = false
		for (let attempt = 1; attempt <= 3; attempt += 1) {
			try {
				if (existsSync(temporaryDmg)) unlinkSync(temporaryDmg)
				run('hdiutil', [
					'create', '-quiet', '-volname', 'Adi Music',
					'-srcfolder', dmgSource, '-ov', '-format', 'UDZO', temporaryDmg,
				])
				renameSync(temporaryDmg, dmgPath)
				created = true
				break
			} catch (error) {
				if (existsSync(temporaryDmg)) unlinkSync(temporaryDmg)
				if (attempt === 3) throw error
				console.warn(`DMG creation attempt ${attempt} failed; retrying after a short delay.`)
				await new Promise(resolveDelay => setTimeout(resolveDelay, attempt * 2000))
			}
		}
		if (!created) throw new Error('Unable to create the macOS DMG after three attempts.')
		console.log(`Created macOS installer with Applications shortcut: ${dmgPath}`)
	} finally {
		rmSync(dmgSource, { recursive: true, force: true })
	}
}
