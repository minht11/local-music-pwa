<script lang="ts" module>
	import { ripple } from '#lib/attachments/ripple.ts'
	import Icon from './icon/Icon.svelte'

	export interface SelectProps<T, Key extends keyof T, LabelKey extends keyof T> {
		items: readonly T[]
		key: Key
		labelKey: LabelKey
		placeholder?: string
		selected?: T[Key]
		class?: ClassValue
	}
</script>

<script lang="ts" generics="T, const Key extends keyof T, const LabelKey extends keyof T">
	let {
		items,
		key,
		labelKey,
		placeholder,
		selected = $bindable(),
		class: className,
	}: SelectProps<T, Key, LabelKey> = $props()

	const selectedItem = $derived(items.find((item) => item[key] === selected))

	const uid = $props.id()
	const anchorName = `--select-anchor-${uid}`

	const popupId = `select-popup-${uid}`
	let popup = $state<HTMLDivElement | null>(null)
	let isOpen = $state(false)
</script>

<button
	{@attach ripple()}
	style={`anchor-name: ${anchorName};`}
	class={[
		'select-anchor relative flex h-10 cursor-pointer appearance-none items-center gap-2 truncate overflow-hidden rounded-xl border border-outlineVariant bg-surfaceContainerLow pr-2.5 pl-4 text-body-md transition-[outline-width,border-color,background-color] duration-150 hover:bg-surfaceContainer',
		className,
	]}
	role="combobox"
	aria-controls={popupId}
	aria-owns={popupId}
	aria-expanded={isOpen}
	popovertarget={popupId}
	type="button"
>
	<div class="truncate">
		{#if selectedItem}
			{selectedItem[labelKey]}
		{:else}
			{placeholder}
		{/if}
	</div>

	<Icon type="menuDown" class="ml-auto size-5 text-onSurfaceVariant" />
</button>

<div
	bind:this={popup}
	id={popupId}
	aria-orientation="vertical"
	role="listbox"
	popover="auto"
	style={`position-anchor: ${anchorName};`}
	class="select-popup m-0 hidden max-h-80 flex-col gap-0.5 overflow-y-auto rounded-2xl border border-outlineVariant/25 bg-surfaceContainerHigh p-1.5 shadow-xl open:flex"
	ontoggle={(e) => {
		isOpen = e.newState === 'open'
	}}
>
	{#each items as item (item[key])}
		<button
			{@attach ripple()}
			role="option"
			aria-selected={item[key] === selected}
			type="button"
			class={[
				'interactable flex h-10 w-full shrink-0 cursor-pointer items-center overflow-hidden rounded-xl px-3.5 text-body-md -outline-offset-2',
				item[key] === selected && 'bg-secondaryContainer/60 font-medium text-onSecondaryContainer',
			]}
			onclick={() => {
				selected = item[key]
				popup?.hidePopover()
			}}
		>
			{item[labelKey]}
		</button>
	{/each}
</div>

<style>
	.select-popup {
		position-area: bottom center;
		position-try-fallbacks: flip-block;
		width: anchor-size(width);
		transition-property: opacity, overlay, display;
		transition-duration: 0.2s;
		transition-behavior: allow-discrete;
		opacity: 0;
		&:popover-open {
			opacity: 1;
		}
	}

	@starting-style {
		[popover]:popover-open {
			opacity: 0;
		}
	}
</style>
