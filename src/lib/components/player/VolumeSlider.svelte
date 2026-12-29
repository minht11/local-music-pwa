<script lang="ts">
	import Slider from '../Slider.svelte'

	const player = usePlayer()
</script>

<Slider label={m.playerVolume()} bind:value={player.volume} />
