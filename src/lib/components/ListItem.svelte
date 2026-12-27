<script lang="ts" module>
	import { ripple } from '#lib/attachments/ripple.ts'
</script>

<script lang="ts">
	interface Props {
		style?: string
		class?: ClassValue
		ariaLabel: string
		rowIndex: number
		tabindex: number
		children: Snippet
		onclick?: (e: KeyboardEvent | MouseEvent) => void
		onpointerenter?: (e: PointerEvent) => void
		oncontextmenu?: (e: MouseEvent) => void
	}

	const {
		children,
		class: className,
		style,
		ariaLabel,
		rowIndex,
		tabindex = 0,
		onclick,
		oncontextmenu,
		onpointerenter,
	}: Props = $props()

	const clickHandler = (e: KeyboardEvent | MouseEvent) => onclick?.(e)
</script>

<div
	{@attach ripple()}
	{style}
	{tabindex}
	class={[
		className,
		'flex cursor-pointer items-center overflow-hidden rounded-2xl pr-2 pl-4 -outline-offset-2 transition-colors duration-150 contain-content hover:bg-onSurface/8',
	]}
	role="row"
	aria-label={ariaLabel}
	data-row-index={rowIndex}
	aria-rowindex={rowIndex + 1}
	onclick={clickHandler}
	{onpointerenter}
	onkeydown={(e) => {
		if (e.key === 'Enter') {
			clickHandler(e)
		}
	}}
	{oncontextmenu}
>
	{@render children()}
</div>
