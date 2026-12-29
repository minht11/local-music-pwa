<script lang="ts">
	import { NavigationBar, NavigationBarItem } from 'noph-ui'
	import { resolve } from '$app/paths'
	import type { LibraryStoreName } from '#lib/db/entities.ts'
	import { isDesktopApp } from '#lib/platform/desktop.ts'
	import { isMobile } from '#lib/platform/ua.ts'
	import Button from './Button.svelte'
	import IconButton from './IconButton.svelte'
	import type { IconType } from './icon/Icon.svelte'
	import Icon from './icon/Icon.svelte'
	import type { LayoutMode } from './ListDetailsLayout.svelte'

	type NavigationSlug = LibraryStoreName | 'discovery'

	type Props = {
		class?: ClassValue
		activeSlug: NavigationSlug
	} & (
		| { variant: 'bottom' }
		| {
				variant: 'rail'
				layoutMode: LayoutMode
				isWideLayout: boolean
		  }
	)

	interface NavItem {
		slug: NavigationSlug
		title: string
		icon: IconType
	}

	const props: Props = $props()
	const main = useMainStore()
	const isHandHeldDevice = isMobile()
	const desktopApp = isDesktopApp()
	let isOnline = $state(typeof navigator === 'undefined' ? true : navigator.onLine)

	const getHref = (slug: NavigationSlug): string =>
		slug === 'discovery'
			? resolve('/(app)/discovery')
			: resolve('/(app)/library/[[slug=libraryEntities]]', { slug })

	const navItems: NavItem[] = $derived([
		{ slug: 'tracks', title: m.tracks(), icon: 'musicNote' },
		{ slug: 'albums', title: m.albums(), icon: 'album' },
		{ slug: 'artists', title: m.artists(), icon: 'person' },
		{ slug: 'playlists', title: m.playlists(), icon: 'playlist' },
		...(desktopApp && isOnline
			? [{ slug: 'discovery' as const, title: m.discoveryTitle(), icon: 'compass' as const }]
			: []),
	])
</script>

<svelte:window ononline={() => (isOnline = true)} onoffline={() => (isOnline = false)} />

{#snippet items(className: string)}
	{#each navItems as item}
		<Button
			as="a"
			href={getHref(item.slug)}
			kind="blank"
			tooltip={item.title}
			aria-current={item.slug === props.activeSlug ? 'page' : undefined}
			class={['flex size-12 shrink-0 items-center justify-center rounded-full', className]}
		>
			<div
				class={[
					'flex size-10 items-center justify-center rounded-full transition-colors',
					item.slug === props.activeSlug
						? 'bg-secondaryContainer text-onSecondaryContainer'
						: 'text-onSurfaceVariant',
				]}
			>
				<Icon type={item.icon} />
			</div>
		</Button>
	{/each}
{/snippet}

{#if props.variant === 'bottom'}
	{#if isHandHeldDevice}
		<div
			class={[
				'pointer-events-auto mx-auto w-fit max-w-[calc(100vw-2rem)] rounded-full border border-outlineVariant/35 bg-surfaceContainer/95 p-1.5 shadow-lg backdrop-blur-2xl sm:hidden active-view-regular:view-name-[bottom-bar]',
				props.class,
			]}
			style="--np-navigation-bar-container-color: transparent; --np-navigation-bar-item-active-indicator-color: var(--color-secondaryContainer); --np-navigation-bar-item-font-weight: 500; --np-navigation-bar-item-selected-font-weight: 600;"
		>
			<NavigationBar arrangement="centered" aria-label={m.libraryNavigation()}>
				{#each navItems as item (item.slug)}
					<NavigationBarItem
						label={item.title}
						href={getHref(item.slug)}
						selected={item.slug === props.activeSlug}
					>
						{#snippet icon()}
							<Icon type={item.icon} />
						{/snippet}
					</NavigationBarItem>
				{/each}
			</NavigationBar>
		</div>
	{/if}
{:else if props.layoutMode !== 'details'}
	<div
		class={[
			'desktop-sidebar fixed top-(--safe-area-inset-top) z-1 mt-20 h-max w-max flex-col items-center gap-2 [@media(max-height:500px)]:mt-2',
			isHandHeldDevice ? 'hidden sm:flex' : 'flex',
			props.class,
		]}
	>
		{@render items('h-14 w-20')}

		{#if (props.activeSlug === 'albums' || props.activeSlug === 'artists') && props.isWideLayout}
			<IconButton
				icon="sidePanel"
				tooltip={main.librarySplitLayoutEnabled
					? m.librarySplitViewDisable()
					: m.librarySplitViewEnable()}
				class={['mt-4', main.librarySplitLayoutEnabled && 'rotate-180']}
				onclick={() => {
					main.librarySplitLayoutEnabled = !main.librarySplitLayoutEnabled
				}}
			/>
		{/if}
	</div>
{/if}
