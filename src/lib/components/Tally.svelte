<script lang="ts">
	import { tallyGroups, tallyHeat, weeksSince } from '$lib/query/canvas';

	/**
	 * Prison-style tally of the weeks an item has been In progress: one mark a week, the fifth struck
	 * through the other four. Each mark is a little redder than the last, so older work reads hotter
	 * from across the room. Nothing under a week.
	 */
	let { since, now }: { since: string; now: Date } = $props();

	const weeks = $derived(weeksSince(since, now));
	const t = $derived(tallyGroups(weeks));
	const started = $derived(new Date(since).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }));
	const text = $derived(`In progress for ${weeks} week${weeks === 1 ? '' : 's'}, since ${started}`);
	const color = (week: number) => `color-mix(in srgb, var(--danger) ${Math.round(35 + 65 * tallyHeat(week))}%, var(--text-secondary))`;
	const W = 4.5;
	const H = 17;
</script>

{#if weeks > 0}
	<span class="tally" title={text} role="img" aria-label={text}>
		{#each t.groups as n, g (g)}
			{@const first = g * 5 + 1}
			<svg width={W * 4 + 4} height={H} viewBox="0 0 {W * 4 + 4} {H}" aria-hidden="true">
				{#each { length: Math.min(n, 4) } as _, i (i)}
					<line x1={2.5 + i * W} y1="2" x2={2.5 + i * W} y2={H - 2} stroke={color(first + i)} />
				{/each}
				{#if n === 5}<line x1="1" y1={H - 4} x2={W * 4 + 3} y2="4" stroke={color(first + 4)} />{/if}
			</svg>
		{/each}
		{#if t.more}<span class="more" style:color={color(16)}>+</span>{/if}
	</span>
{/if}

<style>
	.tally {
		flex: none;
		display: inline-flex;
		align-items: center;
		gap: 3px;
	}
	line {
		stroke-width: 2.2;
		stroke-linecap: round;
	}
	.more {
		font-size: 15px;
		font-weight: 700;
		line-height: 1;
	}
</style>
