<script lang="ts">
	/**
	 * Easter egg: the team's year in review, Spotify Wrapped style. Nothing in the app links here.
	 * The data comes from /api/wrapped (a year of items takes a while to load from GitLab, so the
	 * page shows itself first); the numbers are worked out here, in the viewer's time zone.
	 */
	import { api, failText } from '$lib/client/api';
	import WrappedStory from '$lib/components/wrapped/WrappedStory.svelte';
	import { yearStats } from '$lib/wrapped/stats';
	import type { WrappedData } from '$lib/wrapped/types';

	let { data } = $props();

	let wrapped = $state<WrappedData | null>(null);
	let problem = $state<string | null>(null);
	const stats = $derived(wrapped ? yearStats(wrapped) : null);

	$effect(() => {
		const year = data.year;
		wrapped = null;
		problem = null;
		let gone = false;
		api<{ wrapped: WrappedData }>(`/api/wrapped?year=${year}`).then((r) => {
			if (gone) return;
			if (r.ok) wrapped = r.body.wrapped;
			else problem = failText(r, 'The year could not be loaded');
		});
		return () => (gone = true);
	});
</script>

<svelte:head>
	<title>Wrapped {data.year}</title>
</svelte:head>

{#if wrapped && stats}
	<WrappedStory data={wrapped} {stats} />
{:else}
	<div class="wait">
		{#if problem}
			<p class="msg">{problem}</p>
			<a href="/">Back to the board</a>
		{:else}
			<div class="record" aria-hidden="true"><span></span></div>
			<p class="msg" role="status">Rewinding {data.year}…</p>
			<p class="sub">Collecting a whole year from GitLab. This can take a moment.</p>
		{/if}
	</div>
{/if}

<style>
	.wait {
		position: fixed;
		inset: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 14px;
		background: radial-gradient(circle at 50% 35%, #2b1055, #050505 70%);
		color: #fff;
		font-family: var(--font);
		text-align: center;
		padding: 24px;
	}
	.msg {
		margin: 0;
		font-size: 26px;
		font-weight: 850;
		letter-spacing: -0.02em;
	}
	.sub {
		margin: 0;
		opacity: 0.7;
	}
	a {
		color: #ff5fa2;
		font-weight: 700;
	}
	.record {
		width: 140px;
		height: 140px;
		border-radius: 50%;
		background: repeating-radial-gradient(circle, #111 0 3px, #1d1d1d 3px 6px);
		display: grid;
		place-items: center;
		box-shadow: 0 10px 40px rgba(255, 95, 162, 0.35);
		animation: spin 1.6s linear infinite;
		margin-bottom: 12px;
	}
	.record span {
		width: 44px;
		height: 44px;
		border-radius: 50%;
		background: linear-gradient(140deg, #ff5fa2, #7b2ff7);
		box-shadow: inset 0 0 0 18px transparent, 0 0 0 2px #000;
		position: relative;
	}
	.record span::after {
		content: '';
		position: absolute;
		inset: 19px;
		border-radius: 50%;
		background: #050505;
	}
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.record {
			animation: none;
		}
	}
</style>
