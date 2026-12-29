<script lang="ts">
	import { Switch as M3Switch } from 'm3-svelte'

	interface Props {
		checked: boolean
		disabled?: boolean
		label: string
	}

	let { checked = $bindable(false), disabled = false, label }: Props = $props()
</script>

<!-- biome-ignore lint/a11y/noLabelWithoutControl: M3Switch renders the input. -->
<label
	class="inline-flex h-12 w-14 shrink-0 cursor-pointer items-center justify-center has-[:disabled]:cursor-not-allowed"
>
	<M3Switch bind:checked {disabled} aria-label={label} />
</label>
