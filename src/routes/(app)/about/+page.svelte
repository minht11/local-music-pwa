<script lang="ts">
	import { asset, resolve } from '$app/paths'
	import { ripple } from '#lib/attachments/ripple.ts'
	import Icon, { type IconType } from '#lib/components/icon/Icon.svelte'
	import PlainLayout from '#lib/components/PlainLayout.svelte'

	interface Links {
		icon: IconType
		title: string
		href: string
	}

	const links: Links[] = [
		{
			title: m.aboutSourceCode(),
			href: 'https://github.com/nationdex/music',
			icon: 'github',
		},
		{
			title: m.aboutPrivacy(),
			href: 'https://blog.adi.rest/posts/policy/privacy/',
			icon: 'lockCheck',
		},
		{
			title: m.aboutTerms(),
			href: 'https://blog.adi.rest/posts/policy/tos/',
			icon: 'information',
		},
		{
			title: m.aboutJoinDiscord(),
			href: 'https://discord.gg/bHAvYv8zp5',
			icon: 'discord',
		},
		{
			title: m.aboutHomepage(),
			href: resolve('/(marketing)'),
			icon: 'home',
		},
	]
</script>

<PlainLayout title={m.about()}>
	<section class="m-auto flex w-full flex-col select-text sm:max-w-lg">
		<div class="mb-10 flex flex-col items-center gap-2 text-center">
			<img src={asset('icons/adi.svg')} alt="" class="size-16">
			<div class="text-headline-md">{m.appName()}</div>
			<a
				href="https://github.com/minht11/local-music-pwa"
				class="text-body-sm text-onSurfaceVariant"
				target="_blank"
				rel="noopener"
			>
				{m.aboutForkCredit()}
			</a>
		</div>

		<ul class="grid w-full grid-cols-1 gap-2 sm:grid-cols-2">
			{#each links as link}
				<li>
					<a
						{@attach ripple()}
						href={link.href}
						class="relative flex w-full items-center gap-4 overflow-clip rounded-lg border border-primary/10 bg-surfaceContainerLowest p-4"
						target="_blank"
						rel="noopener"
					>
						<Icon type={link.icon} class="size-5" />
						{link.title}
						<Icon type="openInNew" class="ml-auto size-4 text-onSurfaceVariant" />
					</a>
				</li>
			{/each}
		</ul>
	</section>
</PlainLayout>
