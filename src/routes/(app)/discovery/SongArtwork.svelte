<script lang="ts">
	import Icon from '#lib/components/icon/Icon.svelte'

	interface Props {
		src: string
		class?: ClassValue
		iconClass?: ClassValue
	}

	const { src, class: className, iconClass }: Props = $props()

	let brokenSrc = $state('')
</script>

{#if src && src !== brokenSrc}
	<img
		{src}
		alt=""
		loading="lazy"
		class={['size-full object-cover', className]}
		onerror={() => {
			brokenSrc = src
		}}
	>
{:else}
	<div class="flex size-full items-center justify-center text-onSurfaceVariant">
		<Icon type="musicNote" class={['opacity-60', iconClass]} />
	</div>
{/if}
