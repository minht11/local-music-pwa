<script module lang="ts">
	import { ripple } from '../attachments/ripple.ts'
	import { tooltip } from '../attachments/tooltip.ts'

	export type AllowedButtonElement = 'button' | 'a'
	export type ButtonKind = 'filled' | 'toned' | 'toned-low' | 'outlined' | 'flat' | 'blank'

	export type ButtonHref<As extends AllowedButtonElement> = As extends 'a' ? string : never

	export interface ButtonProps<As extends AllowedButtonElement> {
		as?: As
		kind?: ButtonKind
		type?: 'button' | 'submit' | 'reset'
		target?: string
		disabled?: boolean
		href?: ButtonHref<As>
		class?: ClassValue
		tabindex?: number
		ariaLabel?: string
		'aria-current'?: 'page'
		tooltip?: string
		children?: Snippet
		onclick?: (event: MouseEvent) => void
		onpointerdown?: (event: PointerEvent) => void
	}
</script>

<script lang="ts" generics="As extends AllowedButtonElement = 'button'">
	const {
		as = 'button' as As,
		kind = 'filled',
		disabled = false,
		href = (as === 'a' ? '' : undefined) as ButtonHref<As>,
		type = 'button',
		children,
		ariaLabel,
		tabindex = 0,
		tooltip: tooltipMessage,
		...restProps
	}: ButtonProps<As> = $props()

	const KIND_CLASS_MAP = {
		filled: 'filled-button',
		toned: 'toned-button',
		'toned-low': 'toned-low-button',
		outlined: 'outlined-button',
		flat: 'flat-button',
		blank: '',
	} as const
</script>

<svelte:element
	this={(disabled ? 'button' : as) as AllowedButtonElement}
	{@attach ripple({ stopPropagation: true })}
	{@attach tooltip(tooltipMessage)}
	{...restProps}
	{tabindex}
	{type}
	aria-label={ariaLabel}
	{href}
	disabled={disabled === true ? true : undefined}
	class={[
		'interactable',
		KIND_CLASS_MAP[kind],
		kind !== 'blank' &&
			'base-button flex h-10 items-center justify-center gap-2 rounded-full px-5 text-label-lg transition-[background-color,border-color,transform,outline-width] duration-150 active:scale-[0.98]',
		restProps.class,
	]}
>
	{#if children}
		{@render children()}
	{/if}
</svelte:element>

<style lang="postcss">
	@reference '../../app.css';

	.filled-button {
		background: var(--color-primary);
		color: var(--color-onPrimary);
	}

	.toned-button {
		background: var(--color-secondaryContainer);
		color: var(--color-onSecondaryContainer);
	}

	.toned-low-button {
		background: --alpha(var(--color-secondaryContainer) / 55%);
		color: var(--color-onSecondaryContainer);
	}

	.outlined-button {
		color: var(--color-primary);
		border: 1px solid var(--color-outlineVariant);
	}

	.flat-button {
		color: var(--color-primary);
		padding-left: --spacing(3);
		padding-right: --spacing(3);
	}

	.base-button[disabled] {
		background-color: --alpha(var(--color-onSurface) / 12%);
		border-color: --alpha(var(--color-onSurface) / 38%);
		color: --alpha(var(--color-onSurface) / 38%);
	}

	button[disabled] {
		cursor: default;
	}
</style>
