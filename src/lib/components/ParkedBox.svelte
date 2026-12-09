<script lang="ts">
	import type { NoteDrag } from '$lib/client/noteDrag.svelte';
	import type { ResolvedAxis } from '$lib/query/matrix';
	import { slotVar, type ColorSlot } from '$lib/colors';
	import type { WorkItem } from '$lib/fields/types';

	/**
	 * Issues parked for now (a status, e.g. "Parked"): off the matrix, listed here to read over at
	 * standup or planning. Drop a note from the canvas here to park it; drag a card from here onto a
	 * cell to unpark it there. The whole box is the drop target (`data-drop="parked"`).
	 */
	interface Props {
		/** The status's name as GitLab spells it, for the heading */
		name: string;
		items: WorkItem[];
		x: ResolvedAxis;
		y: ResolvedAxis;
		slotFor: (item: WorkItem) => ColorSlot;
		selectedId: string | null;
		landedId?: string | null;
		onselect: (item: WorkItem) => void;
		/** Set when cards can be dragged and notes dropped here */
		dnd?: NoteDrag;
		/** Shown instead of the list when the status can't be used, e.g. it doesn't exist in GitLab */
		problem?: string | null;
	}

	let { name, items, x, y, slotFor, selectedId, landedId = null, onselect, dnd, problem = null }: Props = $props();

	const shortRef = (item: WorkItem) => item.ref.split('/').pop() ?? item.ref;
	/** A canvas note is over the box: it would be parked on drop */
	const over = $derived(dnd?.drag?.from === 'canvas' && dnd.drag.target?.kind === 'parked');
	const incoming = $derived(dnd?.drag?.from === 'canvas');

	function click(item: WorkItem) {
		if (dnd?.swallowClick) return;
		onselect(item);
	}

	// Keep the selected card in view (the walk-through doesn't visit parked issues, but a click does)
	let list: HTMLElement | undefined = $state();
	$effect(() => {
		if (!selectedId || !list) return;
		list.querySelector<HTMLElement>(`[data-item="${CSS.escape(selectedId)}"]`)?.scrollIntoView({ block: 'nearest' });
	});
</script>

<section class="parked" class:over class:incoming aria-label="{name}: {items.length} issues" data-drop={dnd && !problem ? 'parked' : undefined}>
	<header>
		<h2>{name}</h2>
		<span class="count">{items.length}</span>
	</header>
	{#if problem}
		<p class="help">{problem}</p>
	{:else}
		<p class="help">
			{#if over}Drop to park it{:else if dnd}Drag a note here to park it; drag it back onto the board to pick it up again.{:else}Put aside for now.{/if}
		</p>
		{#if items.length}
			<ul bind:this={list}>
				{#each items as item (item.id)}
					<li>
						<button
							type="button"
							class="card"
							class:selected={selectedId === item.id}
							class:landed={landedId === item.id}
							class:lifted={dnd?.drag?.id === item.id}
							class:movable={!!dnd}
							style="--note: {slotVar(slotFor(item))}"
							data-item={item.id}
							title={item.title}
							aria-pressed={selectedId === item.id}
							onpointerdown={(e) => dnd?.down(e, item.id, 'parked')}
							onclick={() => click(item)}
						>
							<span class="title">{item.title}</span>
							<span class="meta">{shortRef(item)} · {y.text(item)} {y.title.toLowerCase()} · {x.text(item)} {x.title.toLowerCase()}</span>
						</button>
					</li>
				{/each}
			</ul>
		{:else}
			<p class="empty">Nothing parked</p>
		{/if}
	{/if}
</section>

<style>
	.parked {
		background: var(--surface-1);
		border: 1px solid var(--border);
		border-radius: var(--radius);
		padding: 14px 14px 12px;
		transition:
			border-color 120ms ease,
			background 120ms ease,
			box-shadow 120ms ease;
	}
	/* A note is being dragged on the canvas: show this is somewhere it can go */
	.parked.incoming {
		border-style: dashed;
		border-color: color-mix(in srgb, var(--text-muted) 60%, transparent);
	}
	.parked.over {
		border-style: solid;
		background: color-mix(in srgb, var(--accent) 9%, var(--surface-1));
		box-shadow: inset 0 0 0 2px color-mix(in srgb, var(--accent) 45%, transparent);
	}
	header {
		display: flex;
		align-items: baseline;
		gap: 8px;
	}
	h2 {
		margin: 0;
		font-size: 15px;
	}
	.count {
		font-size: 14px;
		color: var(--text-muted);
		font-variant-numeric: tabular-nums;
	}
	.help {
		margin: 2px 0 10px;
		font-size: 12px;
		color: var(--text-muted);
	}
	ul {
		list-style: none;
		margin: 0 -4px;
		padding: 2px 4px;
		display: grid;
		gap: 6px;
		/* about six cards, then it scrolls */
		max-height: 330px;
		overflow-y: auto;
		overscroll-behavior: contain;
	}
	.card {
		display: grid;
		gap: 2px;
		width: 100%;
		padding: 7px 10px 7px 9px;
		text-align: left;
		cursor: pointer;
		color: var(--text-primary);
		background: color-mix(in srgb, var(--note) 14%, var(--surface-2));
		border: 0;
		border-left: 4px solid var(--note);
		border-radius: 4px;
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.07);
		user-select: none;
		touch-action: none;
	}
	.card.movable {
		cursor: grab;
	}
	.card:hover,
	.card:focus-visible {
		box-shadow:
			0 1px 3px rgba(0, 0, 0, 0.12),
			0 4px 10px rgba(0, 0, 0, 0.08);
	}
	.card.selected {
		outline: 2px solid var(--text-primary);
		outline-offset: 1px;
	}
	.card.lifted {
		opacity: 0.3;
		outline: 1.5px dashed var(--text-muted);
		outline-offset: -1px;
	}
	.card.landed {
		animation: landed 1.4s ease-out;
	}
	@keyframes landed {
		30% {
			box-shadow: 0 0 0 6px color-mix(in srgb, var(--note) 35%, transparent);
		}
		100% {
			box-shadow: 0 0 0 10px transparent;
		}
	}
	.title {
		font-size: 13.5px;
		line-height: 1.3;
		font-weight: 600;
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		overflow: hidden;
		overflow-wrap: anywhere;
	}
	.meta {
		font-size: 11.5px;
		color: var(--text-muted);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.empty {
		margin: 0;
		padding: 14px 0 6px;
		text-align: center;
		font-size: 13px;
		color: var(--text-muted);
	}
	@media (prefers-reduced-motion: reduce) {
		.parked {
			transition: none;
		}
		.card.landed {
			animation: none;
		}
	}
</style>
