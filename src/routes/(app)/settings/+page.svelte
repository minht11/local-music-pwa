<script lang="ts">
	import { resolve } from '$app/paths'
	import IconButton from '#lib/components/IconButton.svelte'
	import PlainLayout from '#lib/components/PlainLayout.svelte'
	import Spinner from '#lib/components/Spinner.svelte'
	import { isDatabaseOperationPending } from '#lib/db/lock-database.ts'
	import { initPageQueries } from '#lib/db/query/page-query.svelte.ts'
	import { Debounced } from '#lib/helpers/debounced.svelte.ts'
	import { isFileSystemAccessSupported } from '#lib/platform/file-system.ts'
	import { getLocale, type Locale, setLocale } from '#i18n/runtime'
	import AppearanceSection from './components/AppearanceSection.svelte'
	import CustomCssSection from './components/CustomCssSection.svelte'
	import DirectoriesList from './components/DirectoriesList.svelte'
	import InstallAppBanner from './components/InstallAppBanner.svelte'
	import MissingFsApiBanner from './components/MissingFsApiBanner.svelte'
	import PlayerSection from './components/PlayerSection.svelte'
	import SettingsListItem from './components/SettingsListItem.svelte'
	import SettingsSection from './components/SettingsSection.svelte'
	import SettingsSelectListItem from './components/SettingsSelectListItem.svelte'

	const { data } = $props()

	initPageQueries(() => data)

	const directories = $derived(data.directoriesQuery.value)

	const languageOptions: { name: string; value: Locale }[] = [
		{ name: 'EN English', value: 'en' },
		{ name: 'LT Lietuvių', value: 'lt' },
		{ name: 'DE Deutsch', value: 'de' },
		{ name: 'FR Français', value: 'fr' },
		{ name: 'ES Español', value: 'es' },
		{ name: 'HI हिन्दी', value: 'hi' },
		{ name: 'JA 日本語', value: 'ja' },
		{ name: 'ZH-CN 简体中文', value: 'zh-CN' },
		{ name: 'ZH-TW 繁體中文', value: 'zh-TW' },
	]

	// We debounce state updates, because some DB operations can be very fast.
	// This prevents UI from flickering
	const isDatabasePendingGetter = new Debounced(() => isDatabaseOperationPending(), 200)
	const isDatabasePending = $derived(isDatabasePendingGetter.current)
</script>

<PlainLayout title={m.settings()}>
	<section class="card settings-max-width mx-auto w-full overflow-clip">
		<div class="flex flex-col p-4">
			<div class="flex items-center gap-2 text-title-sm">
				{m.settingsDirectories()}
			</div>
			<div class="mt-1 mb-4 text-body-sm text-onSurfaceVariant">
				<p>{m.settingsAllDataLocal()}</p>
				<p>{m.settingsLyricsPrivacy()}</p>
				<p>{m.settingsLyricsTranslationPrivacy()}</p>
				<p>{m.settingsArtistArtworkPrivacy()}</p>
			</div>

			{#if !isFileSystemAccessSupported}
				<MissingFsApiBanner />
			{/if}
			<DirectoriesList disabled={isDatabasePending} {directories} />

			{#if isDatabasePending}
				<div
					class="mt-4 flex w-full items-center justify-center gap-4 rounded-md bg-tertiaryContainer/20 py-4"
				>
					{m.settingsDbOperationInProgress()}
					<Spinner class="size-8" />
				</div>
			{/if}
		</div>
	</section>

	<InstallAppBanner class="settings-max-width mt-6" />

	<AppearanceSection />
	<PlayerSection />
	<CustomCssSection />

	<SettingsSection>
		<SettingsSelectListItem
			title={m.settingsLanguage()}
			bind:selected={() => getLocale(), setLocale}
			items={languageOptions}
		/>
	</SettingsSection>

	<SettingsSection>
		<SettingsListItem title={m.settingsAbout()}>
			<IconButton as="a" href={resolve('/(app)/about')} tooltip={m.about()} icon="chevronRight" />
		</SettingsListItem>
	</SettingsSection>
</PlainLayout>

<style lang="postcss">
	@reference '../../../app.css';

	:global(.settings-max-width) {
		max-width: --spacing(225);
	}
</style>
