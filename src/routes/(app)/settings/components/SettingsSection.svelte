<script lang="ts">
	interface Props {
		title?: string
		children: Snippet
	}

	const { title, children }: Props = $props()
</script>

<section class="card settings-max-width mx-auto mt-6 w-full text-body-lg">
	{#if title}
		<div class="px-4 pt-4 text-title-sm text-onSurfaceVariant">{title}</div>
	{/if}
	{@render children()}
</section>
