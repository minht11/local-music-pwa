import adapter from '@sveltejs/adapter-static'
import { sveltekit } from '@sveltejs/kit/vite'
import tailwindcss from '@tailwindcss/vite'
import AutoImport from 'unplugin-auto-import/vite'
import { defineConfig, loadEnv, type UserConfig } from 'vite'
import { functionsMixins } from 'vite-plugin-functions-mixins'
import { createI18n } from './lib/vite-i18n/create-i18n.ts'
import { imageMetadataPlugin } from './lib/vite-image-metadata.ts'
import { logChunkSizePlugin } from './lib/vite-log-chunk-size.ts'

const env = loadEnv('production', process.cwd(), 'PUBLIC_')

/** Names the offline cache, so every build needs its own. */
const BUILD_VERSION = Date.now().toString()

const CSS_FILE_RE = /\.css$/

const COVER_HOSTS = [
	'https://*.mzstatic.com',
	'https://*.ytimg.com',
	'https://*.googleusercontent.com',
	'https://*.ggpht.com',
] as const

const ANIMATED_COVER_HOSTS = [
	'https://artwork.m8tec.top',
	'https://*.mzstatic.com',
	'https://*.apple.com',
] as const

/** Without these Tauri falls back to a slower channel that cannot carry binary data on macOS. */
const DESKTOP_IPC_SOURCES = ['ipc:', 'http://ipc.localhost'] as const

const getAutoImportPlugin = (dts: string | false = false) =>
	AutoImport({
		dts,
		imports: [
			{
				'i18n:messages': [['*', 'm']],
				'#lib/stores/player/use-store.ts': ['usePlayer'],
				'#lib/stores/main/use-store.ts': ['useMainStore'],
				'#lib/components/global-dialogs/use-store.ts': ['useDialogsStore'],
				'#lib/components/menu/MenuRenderer.svelte': ['useMenu'],
				'#lib/notifications/snackbar.ts': ['snackbar'],
				'tiny-invariant': [['default', 'invariant']],
				svelte: ['untrack'],
			},
		],
	})

export default defineConfig(async ({ command, isPreview }): Promise<UserConfig> => {
	const i18n = await createI18n({
		inputDir: 'messages',
		outputDir: './.generated/i18n',
		baseLocale: 'en',
		locales: ['en', 'lt', 'de', 'fr', 'es', 'hi', 'ja', 'zh-CN', 'zh-TW'],
		localStorageKey: 'snae-locale',
		isDev: command === 'serve' && !isPreview,
	})

	return {
		server: {
			fs: {
				allow: ['./.generated'],
			},
			warmup: {
				// Avoids page reloading in Dev mode. When vite supports bundled-dev mode this can be removed.
				clientFiles: [
					'src/lib/components/**/*.svelte',
					'src/lib/library/scan-actions/scanner/worker.ts',
				],
			},
		},
		// Tell Vitest to use the `browser` entry points in `package.json` files, even though it's running in Node
		resolve: process.env.VITEST ? { conditions: ['browser'] } : undefined,
		define: {
			__BUILD_VERSION__: JSON.stringify(BUILD_VERSION),
			__IMPORT_MAP_LOADER_SCRIPT__: JSON.stringify(i18n.importMapLoader.scriptContent),
		},
		build: {
			// M3 Svelte emits progressive CSS that Lightning CSS currently parses incorrectly.
			cssMinify: false,
			target: ['chrome130', 'safari18'],
			rolldownOptions: {
				output: {
					comments: false,
					codeSplitting: {
						groups: [
							{
								// Merge all css into a single file
								name: 'styles',
								test: CSS_FILE_RE,
								minModuleSize: 0,
								priority: 100,
							},
							{
								// Merge smaller chunks together
								name: 'small-chunks',
								// SvelteKit needs a separate chunk for its dynamically loaded runtime.
								test: (id) => !id.includes('/runtime/client/'),
								maxModuleSize: 2 * 1024,
							},
						],
					},
				},
			},
		},
		worker: {
			format: 'es',
			plugins: () => [getAutoImportPlugin()],
		},
		plugins: [
			sveltekit({
				compilerOptions: {
					runes: true,
					experimental: {
						async: true,
					},
				},
				paths: {
					relative: false,
				},
				outDir: './.generated/svelte-kit',
				version: { name: BUILD_VERSION },
				adapter: adapter({
					fallback: env.PUBLIC_FALLBACK_PAGE || '/200.html',
				}),
				csp: {
					mode: 'hash',
					directives: {
						'default-src': ['none'],
						'frame-src': [
							'https://www.youtube-nocookie.com',
							'https://www.youtube.com',
							'http://localhost:*',
						],
						'script-src': ['self', ...i18n.importMapLoader.cspHashes],
						'worker-src': ['self', 'blob:'],
						'style-src': ['self', 'unsafe-inline'],
						'img-src': [
							'self',
							'blob:',
							...COVER_HOSTS,
							// Covers of tracks saved by earlier versions.
							'https://*.audius.co',
						],
						'media-src': ['self', 'blob:', ...ANIMATED_COVER_HOSTS],
						'font-src': ['self'],
						'connect-src': [
							'self',
							// Embedded covers are read back to hand them to the system's media controls.
							'blob:',
							...DESKTOP_IPC_SOURCES,
							'https://lyrics.adi.rest',
							'https://translate.googleapis.com',
							...COVER_HOSTS,
							...ANIMATED_COVER_HOSTS,
						],
						'form-action': ['none'],
						'manifest-src': ['self'],
						'base-uri': ['none'],
					},
				},
				serviceWorker: {
					register: false,
				},
			}),
			functionsMixins({ deps: ['m3-svelte'] }),
			tailwindcss({ optimize: false }),
			i18n.vitePlugin,
			imageMetadataPlugin(),
			getAutoImportPlugin('./.generated/types/auto-imports.d.ts'),
			logChunkSizePlugin(),
		],
	}
})
