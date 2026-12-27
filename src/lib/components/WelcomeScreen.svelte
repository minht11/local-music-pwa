<script lang="ts">
	import { onMount } from 'svelte'
	import { fade, fly } from 'svelte/transition'
	import Button from '#lib/components/Button.svelte'
	import Icon from '#lib/components/icon/Icon.svelte'

	const STORAGE_KEY = 'adi-music-welcome-v1'

	let isVisible = $state(false)

	onMount(() => {
		try {
			const hasSeenWelcome = localStorage.getItem(STORAGE_KEY) === 'accepted'
			const hasExistingAppData = Object.keys(localStorage).some((key) =>
				key.startsWith('snaeplayer-'),
			)

			if (!hasSeenWelcome && !hasExistingAppData) {
				isVisible = true
			} else if (hasExistingAppData) {
				localStorage.setItem(STORAGE_KEY, 'accepted')
			}
		} catch (error) {
			console.warn('Could not read welcome preferences from browser storage.', error)
			isVisible = true
		}
	})

	const enterApp = () => {
		try {
			localStorage.setItem(STORAGE_KEY, 'accepted')
		} catch (error) {
			console.warn('Could not save the welcome preference.', error)
		}
		isVisible = false
	}
</script>

{#if isVisible}
	<div
		class="welcome-backdrop fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-scrim/55 px-4 py-8 backdrop-blur-md"
		role="presentation"
		transition:fade={{ duration: 260 }}
	>
		<section
			class="welcome-card relative w-full max-w-lg overflow-hidden rounded-4xl border border-outlineVariant/30 bg-surfaceContainerLow p-6 shadow-2xl sm:p-8"
			role="dialog"
			aria-modal="true"
			aria-labelledby="welcome-title"
			aria-describedby="welcome-description"
			transition:fly={{ y: 24, duration: 520, easing: (t) => 1 - Math.pow(1 - t, 4) }}
		>
			<div class="mb-7 flex size-14 items-center justify-center rounded-2xl bg-secondaryContainer text-onSecondaryContainer">
				<Icon type="musicNote" class="size-7" />
			</div>

			<div class="mb-2 text-label-lg text-onSurfaceVariant">YOUR MUSIC, YOUR DEVICE</div>
			<h1 id="welcome-title" class="text-headline-sm font-semibold tracking-tight">
				Welcome to Adi Music
			</h1>
			<p id="welcome-description" class="mt-3 text-body-lg text-onSurfaceVariant">
				A home for the music you already have. Bring your own audio files and enjoy your library
				right in your browser.
			</p>

			<div class="my-7 grid gap-4">
				<div class="flex gap-3">
					<div class="flex size-10 shrink-0 items-center justify-center rounded-xl bg-surfaceContainerHighest text-onSurface">
						<Icon type="folder" class="size-5" />
					</div>
					<div>
						<div class="text-title-sm">Your library stays yours</div>
						<p class="mt-1 text-body-sm text-onSurfaceVariant">
							Your audio files stay on your device. Adi Music does not upload your music.
						</p>
					</div>
				</div>

				<div class="flex gap-3">
					<div class="flex size-10 shrink-0 items-center justify-center rounded-xl bg-surfaceContainerHighest text-onSurface">
						<Icon type="lockCheck" class="size-5" />
					</div>
					<div>
						<div class="text-title-sm">A little browser storage</div>
						<p class="mt-1 text-body-sm text-onSurfaceVariant">
							This website uses local browser storage to remember your library, settings and this
							welcome screen. It does not use advertising or tracking cookies.
						</p>
					</div>
				</div>

				<div class="flex gap-3">
					<div class="flex size-10 shrink-0 items-center justify-center rounded-xl bg-surfaceContainerHighest text-onSurface">
						<Icon type="flash" class="size-5" />
					</div>
					<div>
						<div class="text-title-sm">No account needed</div>
						<p class="mt-1 text-body-sm text-onSurfaceVariant">
							Use it without signing up. Once loaded, the app can work offline. Clearing browser
							data may remove your saved library information.
						</p>
					</div>
				</div>
			</div>

			<Button class="w-full justify-center" onclick={enterApp}>
				Let me in
				<Icon type="chevronRight" class="size-4" />
			</Button>
			<p class="mt-4 text-center text-body-sm text-onSurfaceVariant">
				You can start by adding tracks from your device.
			</p>
		</section>
	</div>
{/if}

<style lang="postcss">
	@reference '../../app.css';

	.welcome-backdrop {
		isolation: isolate;
	}

	.welcome-card {
		transform-origin: center;
		will-change: transform, opacity;
	}
</style>
