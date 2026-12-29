<script lang="ts">
	import { browser } from '$app/env'
	import { navigating, page } from '$app/state'
	import Button from '#lib/components/Button.svelte'
	import {
		APP_DIALOGS_COMPONENTS_MAP,
		APP_DIALOGS_KEYS,
	} from '#lib/components/global-dialogs/dialogs.ts'
	import { DialogsStore } from '#lib/components/global-dialogs/store.svelte.ts'
	import { setDialogsStoreContext } from '#lib/components/global-dialogs/use-store.ts'
	import Icon from '#lib/components/icon/Icon.svelte'
	import LibraryNavigation from '#lib/components/LibraryNavigation.svelte'
	import MenuRenderer, { setupGlobalMenu } from '#lib/components/menu/MenuRenderer.svelte'
	import PlayerOverlay from '#lib/components/PlayerOverlay.svelte'
	import Seo from '#lib/components/Seo.svelte'
	import SnackbarRenderer from '#lib/components/snackbar/SnackbarRenderer.svelte'
	import { onViewTransitionPrepare } from '#lib/components/view-transitions.svelte.ts'
	import WelcomeScreen from '#lib/components/WelcomeScreen.svelte'
	import { isElementTextInput } from '#lib/helpers/input.ts'
	import { isMobile } from '#lib/platform/ua.ts'
	import { PlayerStore } from '#lib/stores/player/player.svelte.ts'
	import { setPlayerStoreContext } from '#lib/stores/player/use-store.ts'
	import AudioDropZone from './layout/AudioDropZone.svelte'
	import { setupAppInstallPromptListeners } from './layout/app-install-prompt.ts'
	import {
		type DirectoriesPermissionPromptSnackbarArg,
		setupDirectoriesPermissionPrompt,
	} from './layout/setup-directories-permission-prompt.svelte.ts'
	import { setupTheme } from './layout/setup-theme.svelte.ts'

	// These context are in different files from their implementation
	// to allow better trees shaking and inlining
	const player = setPlayerStoreContext(new PlayerStore())
	const dialogs = setDialogsStoreContext(new DialogsStore())

	$effect(() => () => {
		// Cleanup
		player.dispose()
	})

	if (import.meta.hot) {
		import.meta.hot.dispose(() => {
			player.dispose()
		})
	}

	setupTheme()
	setupGlobalMenu()
	setupAppInstallPromptListeners()

	const { children } = $props()

	let footerHeight = $state(0)
	const isHandHeldDevice = isMobile()

	const isBottomNavShown = $derived(
		isHandHeldDevice &&
			(page.route.id?.startsWith('/(app)/library/[[slug=libraryEntities]]') ||
				page.route.id?.startsWith('/(app)/discovery')),
	)

	const activeLibrarySlug = $derived.by(() => {
		if (page.route.id?.startsWith('/(app)/discovery')) {
			return 'discovery'
		}
		const slug = page.params.slug
		return slug === 'albums' || slug === 'artists' || slug === 'playlists' ? slug : 'tracks'
	})

	$effect(() => {
		document.documentElement.style.setProperty('--bottom-overlay-height', `${footerHeight}px`)
	})

	onViewTransitionPrepare((_state, match) => {
		if (match.view === 'player') {
			const target = document.querySelector('#mini-player')
			const rect = target?.getBoundingClientRect()

			if (!rect) {
				return
			}

			const setProperty = (name: keyof DOMRect) => {
				document.documentElement.style.setProperty(`--mp-${name}`, `${rect[name]}px`)
			}

			setProperty('left')
			setProperty('bottom')
			setProperty('width')
			setProperty('height')
		}
	})

	if (browser) {
		void setupDirectoriesPermissionPrompt(directoriesPermissionSnackbar)
	}
</script>

<Seo />

<WelcomeScreen />

{#snippet directoriesPermissionSnackbar({ dirs, dismiss }: DirectoriesPermissionPromptSnackbarArg)}
	<div class="flex w-full flex-col gap-1 pt-2 pb-1">
		<div>
			<div>{m.libraryDirPromptBrowserPermission()}</div>
			<div class="text-body-sm opacity-54">
				{m.libraryDirPromptExplanation()}
			</div>
		</div>

		<!-- Showing only subset at the time so snackbar does not take up the whole screen -->
		{#each dirs().slice(0, 3) as dir}
			<div class="flex items-center justify-between gap-2">
				<Icon type="folder" class="size-4 text-tertiaryContainer" />

				<div class="truncate">
					{dir.name}
				</div>

				<Button kind="flat" class="ml-auto w-24 shrink-0 text-inversePrimary!" onclick={dir.action}>
					{m.libraryDirPromptGrant()}
				</Button>
			</div>
		{/each}

		<Button kind="flat" class="text-inversePrimary!" onclick={dismiss}>
			{m.dismiss()}
		</Button>
	</div>
{/snippet}

<svelte:window
	onkeydown={(e) => {
		if (e.key === ' ' && !isElementTextInput(e.target)) {
			e.preventDefault()

			player.togglePlay()
		}
	}}
/>

{#if navigating?.to}
	<div
		class="page-loading-indicator fixed inset-x-0 top-(--safe-area-inset-top) z-20 h-1 bg-tertiary/40"
	>
		<div
			class="page-loading-indicator-bar h-1 w-full origin-top-left overflow-hidden bg-onTertiaryContainer"
		></div>
	</div>
{/if}

{@render children()}

<AudioDropZone />

<div
	class="page-overlay-container safe-area-x pointer-events-none fixed inset-x-0 grid gap-y-2 overflow-hidden"
>
	<SnackbarRenderer />

	<div
		bind:clientHeight={footerHeight}
		class="persistent-footer col-[1/6] grid grid-cols-subgrid gap-y-2 pb-(--safe-area-max-inset-bottom)"
		class:has-bottom-navigation={isBottomNavShown}
	>
		{#if !page.data.noPlayerOverlay}
			<PlayerOverlay class="overlay-content col-[2/5] mb-2" />
		{/if}

		{#if isBottomNavShown}
			<LibraryNavigation variant="bottom" activeSlug={activeLibrarySlug} class="col-[1/6]" />
		{/if}
	</div>
</div>

<div class="pointer-events-none fixed inset-0 z-10">
	<MenuRenderer />
</div>

{#each APP_DIALOGS_KEYS as dialogKey}
	{const DialogComponent = $derived(APP_DIALOGS_COMPONENTS_MAP[dialogKey])}

	<DialogComponent open={dialogs.getAccessor(dialogKey)} />
{/each}

<style lang="postcss">
	@reference '../../app.css';

	@keyframes fade-in {
		from {
			opacity: 0;
		}
	}

	.page-loading-indicator {
		animation: fade-in 0.2s 0.2s linear backwards;
	}

	.page-loading-indicator-bar {
		animation: page-loading-indicator 6s cubic-bezier(0.05, 0.7, 0.1, 1) forwards;
	}

	.page-overlay-container {
		bottom: calc(env(safe-area-inset-bottom, 0px) - var(--safe-area-max-inset-bottom));
		--p-overlay-side: --spacing(4);
		grid-template-columns: var(--p-overlay-side) 1fr minmax(0, --spacing(125)) 1fr var(
				--p-overlay-side
			);
	}

	@media (width < --theme(--breakpoint-sm)) {
		.persistent-footer.has-bottom-navigation {
			padding-bottom: 0;

			:global(.overlay-content) {
				margin-bottom: 0;
			}
		}
	}

	@keyframes page-loading-indicator {
		0% {
			transform: scaleX(0);
		}
		100% {
			transform: scaleX(0.8);
		}
	}

	@keyframes -global-view-regular-fade-out {
		to {
			opacity: 0;
		}
	}

	@keyframes -global-view-regular-fade-in {
		from {
			opacity: 0;
		}
	}

	@keyframes -global-view-regular-out {
		to {
			scale: var(--view-regular-out);
		}
	}

	@keyframes -global-view-regular-in {
		from {
			scale: var(--view-regular-in);
		}
	}

	@keyframes -global-view-bottom-bar-out {
		to {
			translate: 0 100%;
		}
	}

	@keyframes -global-view-bottom-bar-in {
		from {
			translate: 0 100%;
		}
	}

	:global(html:active-view-transition-type(regular)) {
		--view-regular-out: 1.1;
		--view-regular-in: 0.9;

		&:active-view-transition-type(backwards) {
			--view-regular-out: 0.9;
			--view-regular-in: 1.1;
		}

		&::view-transition-old(root) {
			animation:
				view-regular-fade-out 90ms var(--ease-outgoing40) forwards,
				view-regular-out 300ms var(--ease-incoming80outgoing40);
		}

		&::view-transition-new(root) {
			animation:
				view-regular-fade-in 210ms 90ms var(--ease-incoming80) backwards,
				view-regular-in 300ms var(--ease-incoming80outgoing40);
		}

		&::view-transition-old(pl-card) {
			display: none;
		}

		&::view-transition-new(pl-card) {
			animation: none;
		}

		&::view-transition-new(bottom-bar):only-child {
			animation: view-bottom-bar-in 300ms var(--ease-standard) forwards;
		}

		&::view-transition-old(bottom-bar):only-child {
			animation: view-bottom-bar-out 300ms var(--ease-standard) forwards;
		}
	}
</style>
