<div class="flex flex-col gap-3" aria-busy="true">
	<div class="h-36 w-full animate-pulse rounded-3xl bg-surfaceContainerHigh"></div>
	{#each Array.from({ length: 6 }) as _, index (index)}
		<div class="flex items-center gap-4 rounded-2xl bg-surfaceContainerLow p-3">
			<div class="size-14 shrink-0 animate-pulse rounded-xl bg-surfaceContainerHigh"></div>
			<div class="flex flex-1 flex-col gap-2">
				<div class="h-4 w-48 animate-pulse rounded-md bg-surfaceContainerHigh"></div>
				<div class="h-3 w-32 animate-pulse rounded-md bg-surfaceContainerHigh"></div>
			</div>
		</div>
	{/each}
</div>
