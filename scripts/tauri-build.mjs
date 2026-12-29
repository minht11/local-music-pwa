import { spawnSync } from 'node:child_process'
import {
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	renameSync,
	rmSync,
	symlinkSync,
	unlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

const XCODE_VERSION = /Xcode ([0-9]+)/
const UNIVERSAL_MACOS_TARGET = 'universal-apple-darwin'

const root = process.cwd()
const iconComposerFile = resolve(root, 'ios icons/music.icon')
const iconOutput = resolve(root, 'src-tauri/icons')
const args = ['exec', 'tauri', 'build']

// A universal build also runs on Intel Macs, but needs the Rust targets of both architectures.
const isUniversal = process.env.MACOS_UNIVERSAL === '1'

if (!process.env.TAURI_SIGNING_PRIVATE_KEY) {
	// Only releases have the key, other builds do not need updater files.
	args.push('--config', 'src-tauri/tauri.unsigned.conf.json')
}

// Tauri's built-in macOS DMG script can intermittently fail on hosted runners
// with `hdiutil: create failed - Resource busy`. Build the .app and updater
// archive with Tauri, then create the DMG ourselves with isolated temp files
// and bounded retries.

function run(command, commandArgs, options = {}) {
	const result = spawnSync(command, commandArgs, {
		stdio: 'inherit',
		...options,
	})
	if (result.error) {
		throw result.error
	}
	if (result.status !== 0) {
		throw new Error(`${command} exited with status ${result.status}`)
	}
}

function supportsIconComposer() {
	const result = spawnSync('xcodebuild', ['-version'], {
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
	})
	if (result.status !== 0) {
		return false
	}
	const version = result.stdout ?? ''
	const match = version.match(XCODE_VERSION)
	return Boolean(match && Number(match[1]) >= 26)
}

if (process.platform === 'win32') {
	// Tauri's Rust icon encoder produces the Windows resource ICO. The custom
	// renderer's PNG-in-ICO output is valid on modern Windows, but some
	// resource/installer paths fail to consume it consistently.
	const temporaryOutput = mkdtempSync(resolve(tmpdir(), 'adi-music-windows-icon-'))
	try {
		run(
			'pnpm',
			[
				'exec',
				'tauri',
				'icon',
				resolve(iconOutput, 'icon-1024.png'),
				'--output',
				temporaryOutput,
			],
			{ shell: true },
		)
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
			'actool',
			iconComposerFile,
			'--compile',
			temporaryOutput,
			'--platform',
			'macosx',
			'--target-device',
			'mac',
			'--minimum-deployment-target',
			'10.13',
			'--app-icon',
			'music',
			'--enable-on-demand-resources',
			'NO',
			'--development-region',
			'en',
			'--include-all-app-icons',
			'--output-partial-info-plist',
			resolve(temporaryOutput, 'icon-info.plist'),
			'--errors',
			'--warnings',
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
	if (isUniversal) {
		args.push('--target', UNIVERSAL_MACOS_TARGET)
	}
}

run('pnpm', args, {
	shell: process.platform === 'win32',
	env: { ...process.env, PUBLIC_FALLBACK_PAGE: '/index.html' },
})

if (process.platform === 'darwin') {
	const bundleRoot = resolve(
		root,
		'src-tauri/target',
		isUniversal ? UNIVERSAL_MACOS_TARGET : '',
		'release/bundle',
	)
	const appPath = resolve(bundleRoot, 'macos/Adi Music.app')
	const dmgDirectory = resolve(bundleRoot, 'dmg')
	const dmgPath = resolve(
		dmgDirectory,
		`Adi Music_${isUniversal ? 'universal' : process.arch}.dmg`,
	)
	const temporaryDmg = resolve(dmgDirectory, `.adi-music-${process.pid}.dmg`)
	const writableDmg = resolve(dmgDirectory, `.adi-music-${process.pid}-rw.dmg`)
	const dmgBackground = resolve(root, 'static/icons/dmg.png')

	if (!existsSync(appPath)) {
		throw new Error(`Expected macOS app bundle was not created: ${appPath}`)
	}
	if (!existsSync(dmgBackground)) {
		throw new Error(`Expected macOS DMG background image was not found: ${dmgBackground}`)
	}
	mkdirSync(dmgDirectory, { recursive: true })

	// This custom DMG path bypasses Tauri's DMG bundler, so it must create the
	// conventional Applications shortcut itself. Stage the app and /Applications.
	const dmgSource = mkdtempSync(resolve(tmpdir(), 'adi-music-dmg-'))
	const backgroundDirectory = resolve(dmgSource, '.background')
	const mountpoint = mkdtempSync(resolve(tmpdir(), 'adi-music-dmg-mount-'))
	let mounted = false
	try {
		cpSync(appPath, resolve(dmgSource, 'Adi Music.app'), { recursive: true })
		symlinkSync('/Applications', resolve(dmgSource, 'Applications'), 'dir')
		mkdirSync(backgroundDirectory)
		copyFileSync(dmgBackground, resolve(backgroundDirectory, 'background.png'))

		let created = false
		for (let attempt = 1; attempt <= 3; attempt += 1) {
			try {
				if (existsSync(temporaryDmg)) {
					unlinkSync(temporaryDmg)
				}
				if (existsSync(writableDmg)) {
					unlinkSync(writableDmg)
				}
				run('hdiutil', [
					'create',
					'-quiet',
					'-volname',
					'Adi Music',
					'-srcfolder',
					dmgSource,
					'-ov',
					'-format',
					'UDRW',
					writableDmg,
				])
				run('hdiutil', [
					'attach',
					'-quiet',
					'-readwrite',
					'-noverify',
					'-noautoopen',
					'-mountpoint',
					mountpoint,
					writableDmg,
				])
				mounted = true
				run('osascript', [
					'-e',
					`
						tell application "Finder"
							tell disk "Adi Music"
								open
								set current view of container window to icon view
								set toolbar visible of container window to false
								set statusbar visible of container window to false
								set bounds of container window to {100, 100, 760, 520}
								set icon size of icon view options of container window to 96
								set arrangement of icon view options of container window to not arranged
								set background picture of icon view options of container window to file ".background:background.png"
								set position of item "Adi Music.app" to {160, 210}
								set position of item "Applications" to {500, 210}
								update without registering applications
								close
								open
							end tell
						end tell
					`,
				])
				run('hdiutil', ['detach', '-quiet', mountpoint])
				mounted = false
				run('hdiutil', [
					'convert',
					writableDmg,
					'-quiet',
					'-format',
					'UDZO',
					'-o',
					temporaryDmg,
				])
				unlinkSync(writableDmg)
				renameSync(temporaryDmg, dmgPath)
				created = true
				break
			} catch (error) {
				if (mounted) {
					run('hdiutil', ['detach', '-quiet', mountpoint])
					mounted = false
				}
				if (existsSync(temporaryDmg)) {
					unlinkSync(temporaryDmg)
				}
				if (existsSync(writableDmg)) {
					unlinkSync(writableDmg)
				}
				if (attempt === 3) {
					throw error
				}
				console.warn(
					`DMG creation attempt ${attempt} failed; retrying after a short delay.`,
				)
				await new Promise((resolveDelay) => setTimeout(resolveDelay, attempt * 2000))
			}
		}
		if (!created) {
			throw new Error('Unable to create the macOS DMG after three attempts.')
		}
		console.log(`Created macOS installer with Applications shortcut: ${dmgPath}`)
	} finally {
		try {
			if (mounted) {
				run('hdiutil', ['detach', '-quiet', mountpoint])
				mounted = false
			}
		} finally {
			rmSync(dmgSource, { recursive: true, force: true })
			if (!mounted) {
				rmSync(mountpoint, { recursive: true, force: true })
			}
		}
	}
}
