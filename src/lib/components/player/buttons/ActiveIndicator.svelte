<script lang="ts">
	const { active }: { active: boolean } = $props()
</script>

{#if active}
	<div class="absolute bottom-1 size-1 rounded-full bg-primary"></div>
{/if}
