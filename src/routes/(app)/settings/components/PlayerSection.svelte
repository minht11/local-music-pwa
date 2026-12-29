<script lang="ts">
	import Button from '#lib/components/Button.svelte'
	import IconButton from '#lib/components/IconButton.svelte'
	import Slider from '#lib/components/Slider.svelte'
	import { isDesktopApp } from '#lib/platform/desktop.ts'
	import {
		isDiscordPresenceEnabled,
		setDiscordPresenceEnabled,
	} from '#lib/platform/discord-presence.ts'
	import {
		PLAYER_PLAYBACK_RATE_MAX,
		PLAYER_PLAYBACK_RATE_MIN,
	} from '#lib/stores/player/player.svelte.ts'
	import SettingsListItem from './SettingsListItem.svelte'
	import SettingsSection from './SettingsSection.svelte'
	import SettingsSwitchListItem from './SettingsSwitchListItem.svelte'

	const player = usePlayer()
	const dialogs = useDialogsStore()

	const isGaplessPlaybackSupported = 'AudioDecoder' in globalThis

	let discordPresenceEnabled = $state(isDiscordPresenceEnabled())
</script>

<SettingsSection title={m.player()}>
	{#if isDesktopApp()}
		<SettingsSwitchListItem
			title={m.settingsDiscordPresence()}
			description={m.settingsDiscordPresenceDescription()}
			bind:checked={
				() => discordPresenceEnabled,
				(enabled) => {
					discordPresenceEnabled = enabled
					setDiscordPresenceEnabled(enabled)
				}
			}
			bottomDivider
		/>
	{/if}

	<SettingsListItem title={m.equalizerTitle()} columnInCompactLayout bottomDivider>
		{#snippet afterTitle()}
			{#if player.equalizer.enabled}
				<div
					class="rounded-full bg-primaryContainer px-2 py-0.5 text-label-sm text-onPrimaryContainer"
				>
					{m.equalizerStatusEnabled()}
				</div>
			{/if}
		{/snippet}

		<Button
			kind="toned"
			class="w-full sm:w-40"
			onclick={() => {
					dialogs.openDialog('equalizer')
				}}
		>
			{m.equalizerOpenEqualizer()}
		</Button>
	</SettingsListItem>

	{#if isGaplessPlaybackSupported}
		<SettingsSwitchListItem
			title={m.settingsGaplessPlayback()}
			description={m.settingsGaplessPlaybackDescription()}
			tooltip={m.settingsGaplessPlaybackInfo()}
			bind:checked={player.gaplessPlaybackEnabled}
			bottomDivider
		/>
	{/if}

	<SettingsListItem title={m.settingsPlaybackSpeed()} columnInCompactLayout>
		{#snippet afterTitle()}
			<span class="text-onSurfaceVariant"> {player.playbackRate}x </span>
		{/snippet}
		<div class="flex items-center gap-2">
			<IconButton
				icon="restore"
				tooltip={m.settingsPlaybackSpeedReset()}
				disabled={player.playbackRate === 1}
				onclick={() => {
						player.playbackRate = 1
					}}
			/>
			<div class="w-full sm:w-40">
				<Slider
					label={m.settingsPlaybackSpeed()}
					min={PLAYER_PLAYBACK_RATE_MIN}
					max={PLAYER_PLAYBACK_RATE_MAX}
					step={0.05}
					bind:value={player.playbackRate}
				/>
			</div>
		</div>
	</SettingsListItem>

	<SettingsSwitchListItem
		title={m.settingsPreservePitch()}
		description={player.gaplessPlaybackEnabled
				? m.settingsPreservePitchGaplessDescription()
				: m.settingsPreservePitchDescription()}
		disabled={player.gaplessPlaybackEnabled}
		bind:checked={player.preservePitch}
		bottomDivider
	/>

	<SettingsSwitchListItem
		title={m.settingsPauseAfterEachTrack()}
		description={m.settingsPauseAfterEachTrackDescription()}
		bind:checked={player.pauseAfterTrackWhenRepeatIsOff}
	/>
</SettingsSection>
