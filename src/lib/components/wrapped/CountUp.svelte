<script lang="ts">
	/** A number that counts up from 0 when shown. Without motion (prefers-reduced-motion) it just shows. */
	import { onMount } from 'svelte';
	import { fmt } from '$lib/wrapped/stats';

	let { value, ms = 1400, decimals = 0 }: { value: number; ms?: number; decimals?: number } = $props();
	let shown = $state(0);

	onMount(() => {
		if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
			shown = value;
			return;
		}
		const start = performance.now();
		let raf = 0;
		const tick = (t: number) => {
			const p = Math.min(1, (t - start) / ms);
			shown = value * (1 - Math.pow(1 - p, 3));
			if (p < 1) raf = requestAnimationFrame(tick);
		};
		raf = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(raf);
	});

	const text = $derived(decimals ? shown.toFixed(decimals) : fmt(shown));
</script>

<span class="count" aria-label={decimals ? value.toFixed(decimals) : fmt(value)}>{text}</span>

<style>
	.count {
		font-variant-numeric: tabular-nums;
	}
</style>
