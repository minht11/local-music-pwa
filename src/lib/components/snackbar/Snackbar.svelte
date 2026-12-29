<script lang="ts" module>
	import type { SnackbarData } from '#lib/notifications/types.ts'

	export interface SnackbarProps extends SnackbarData {
		ondismiss: (id: string) => void
	}
</script>

<script lang="ts">
	import Button from '../Button.svelte'

	const {
		id,
		message,
		layout = 'row',
		duration = 3000,
		controls: controlsFromProps,
		ondismiss,
	}: SnackbarProps = $props()

	const controls = $derived(
		controlsFromProps ?? {
			label: m.dismiss(),
			action: () => {},
		},
	)

	$effect(() => {
		if (!duration) {
			return
		}

		const timeoutId = window.setTimeout(ondismiss, duration, id)

		return () => {
			clearTimeout(timeoutId)
		}
	})
</script>

<div
	class={[
		'flex min-h-13 items-center rounded-2xl bg-inverseSurface py-1.5 pr-1.5 pl-4 text-inverseOnSurface shadow-lg',
		layout === 'column' ? 'flex-col items-start' : 'gap-2',
	]}
>
	{#if message}
		<div class="min-h-3 py-2">
			{typeof message === 'function' ? message() : message}
		</div>
	{/if}

	{#if controls && 'type' in controls}
		{@render controls.snippet(controls.arg)}
	{:else if controls}
		<div class="ml-auto flex gap-2">
			{#if controls}
				<Button
					kind="flat"
					class="text-inversePrimary!"
					onclick={() => {
						ondismiss(id)
						controls.action()
					}}
				>
					{controls.label}
				</Button>
			{/if}
		</div>
	{/if}
</div>
