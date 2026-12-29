<script lang="ts">
	import Button from '#lib/components/Button.svelte'
	import Icon from '#lib/components/icon/Icon.svelte'
	import {
		type CustomCssSettings,
		getCustomCssSettings,
		saveCustomCssSettings,
	} from '#lib/platform/custom-css.ts'
	import SettingsSection from './SettingsSection.svelte'
	import SettingsSwitchListItem from './SettingsSwitchListItem.svelte'

	const EXAMPLE_VARIABLE = 'var(--color-primary)'
	const EXAMPLE_CSS = `:root {
  --color-primary: #c4b5fd;
}

.card {
  border-radius: 1.5rem;
}`

	let settings: CustomCssSettings = $state.raw(getCustomCssSettings())

	const update = (changes: Partial<CustomCssSettings>) => {
		settings = { ...settings, ...changes }
		saveCustomCssSettings(settings)
	}
</script>

<SettingsSection title={m.settingsCustomCss()}>
	<div class="flex flex-col gap-3 p-4">
		<p class="text-body-sm text-onSurfaceVariant">
			{m.settingsCustomCssDescription({ example: EXAMPLE_VARIABLE })}
		</p>
		<SettingsSwitchListItem
			title={m.settingsCustomCssEnable()}
			bind:checked={() => settings.enabled, (enabled) => update({ enabled })}
			bottomDivider
		/>
		<textarea
			aria-label={m.settingsCustomCssEditor()}
			bind:value={() => settings.css, (css) => update({ css })}
			spellcheck="false"
			placeholder={EXAMPLE_CSS}
			class="min-h-64 w-full resize-y rounded-xl bg-surfaceContainerHigh p-4 font-mono text-body-sm text-onSurface outline-none focus-visible:ring-2 focus-visible:ring-primary"
		></textarea>
		<div class="flex justify-end">
			<Button kind="toned" onclick={() => update({ css: '', enabled: true })}>
				<Icon type="restore" class="size-5" />
				{m.settingsCustomCssReset()}
			</Button>
		</div>
	</div>
</SettingsSection>
