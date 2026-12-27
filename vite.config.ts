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

const CSS_FILE_RE = /\.css$/

const getAutoImportPlugin = (dts: string | false = false) =>
	AutoImport({
		dts,
		imports: [
			{
				'i18n:messages': [['*', 'm']],
				'#lib/stores/player/use-store.ts': ['usePlayer'],
				'#lib/stores/main/use-store.ts': ['useMainStore'],
				'#lib/stores/dialogs/use-store.ts': ['useDialogsStore'],
				'#lib/components/menu/MenuRenderer.svelte': ['useMenu'],
				'#lib/components/snackbar/snackbar.ts': ['snackbar'],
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
			__IMPORT_MAP_LOADER_SCRIPT__: JSON.stringify(i18n.importMapLoader.scriptContent),
		},
		build: {
			// M3 Svelte emits progressive CSS that Lightning CSS currently parses incorrectly.
			// Disable build minification so the generated component styles remain valid.
			minify: false,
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
						'script-src': [
							'self',
							'https://cdn.jsdelivr.net',
							...i18n.importMapLoader.cspHashes,
						],
						'worker-src': ['self', 'blob:'],
						'style-src': ['self', 'unsafe-inline'],
						'img-src': [
							'self',
							'blob:',
							'https://artwork.m8tec.top',
							'https://*.audius.co',
							'https://*.mzstatic.com',
							'https://*.apple.com',
							'https://i.ytimg.com',
							'https://*.ytimg.com',
						],
						'media-src': [
							'self',
							'blob:',
							'https://artwork.m8tec.top',
							'https://*.mzstatic.com',
							'https://mvod.itunes.apple.com',
							'https://*.itunes.apple.com',
							'https://*.apple.com',
							'https://*.audius.co',
							'https://*.googlevideo.com',
							'https://inv.nadeko.net',
							'https://invidious.nerdvpn.de',
							'https://yt.chocolatemoo53.com',
							'https://invidious.tiekoetter.com',
						],
						'font-src': ['self'],
						'connect-src': [
							'self',
							'https://ytmusic.adidotzip.me',
							'https://lyrics.adi.rest',
							'https://artwork.m8tec.top',
							'https://*.mzstatic.com',
							'https://mvod.itunes.apple.com',
							'https://*.itunes.apple.com',
							'https://*.apple.com',
							'https://cdn.jsdelivr.net',
							'https://*.audius.co',
							'https://inv.nadeko.net',
							'https://invidious.nerdvpn.de',
							'https://yt.chocolatemoo53.com',
							'https://invidious.tiekoetter.com',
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
