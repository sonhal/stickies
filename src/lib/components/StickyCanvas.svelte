<script lang="ts">
	import { getBoard } from '$lib/client/board.svelte';
	import { personAvatar, personName } from '$lib/fields/registry';
	import { cellKey, groupByCell, weeksSince, type CanvasGrid } from '$lib/query/canvas';
	import type { Placed, ResolvedAxis } from '$lib/query/matrix';
	import type { QuadrantKey } from '$lib/query/types';
	import { slotVar, type ColorSlot } from '$lib/colors';
	import type { OptionDef, ProjectRef, WorkItem } from '$lib/fields/types';
	import Avatar from './ui/Avatar.svelte';
	import StatusIcon from './ui/StatusIcon.svelte';
	import Tally from './Tally.svelte';
	import type { NoteDrag } from '$lib/client/noteDrag.svelte';

	/**
	 * The prioritization matrix as a whiteboard of sticky notes (see $lib/query/canvas.ts).
	 *
	 * - One row per y option and one column per x option (faint bands), the quadrants on top.
	 * - Drag a note anywhere (`dnd`, shared with the Parked box): it follows the pointer, the cell under
	 *   it lights up, and on drop it snaps into that cell; the page writes the values to GitLab. Dropped
	 *   outside a target or with Esc, nothing changes. This component owns the window listeners and
	 *   draws the note being dragged, wherever it came from.
	 * - Double-click empty space in a cell: a blank note to type a title into; Enter creates the issue
	 *   with that cell's values (`oncreate`).
	 */
	type Target = { x: string; y: string };

	interface Props {
		label?: string;
		grid: CanvasGrid;
		placed: Placed[];
		x: ResolvedAxis;
		y: ResolvedAxis;
		quadrants: Record<QuadrantKey, { name: string; hint: string }>;
		slotFor: (item: WorkItem) => ColorSlot;
		epicTitle: (item: WorkItem) => string;
		statusOf: (item: WorkItem) => OptionDef | null;
		isActive: (item: WorkItem) => boolean;
		selectedId: string | null;
		/** Id of a note that just landed somewhere: it pulses once */
		landedId?: string | null;
		onselect: (item: WorkItem) => void;
		/** Set when notes can be dragged (both axes editable, not a read-only screen) */
		dnd?: NoteDrag;
		/** Set when notes can be created here. Resolves to the new item, or null if it failed. */
		oncreate?: (to: Target, title: string, projectId: string) => Promise<WorkItem | null>;
		projects?: ProjectRef[];
		defaultProjectId?: string;
		/** Since when an item has been In progress (ISO), for its tally marks; null for none, undefined while loading */
		inProgressSince?: (item: WorkItem) => string | null | undefined;
	}

	let {
		label = 'Prioritization canvas',
		grid,
		placed,
		x,
		y,
		quadrants,
		slotFor,
		epicTitle,
		statusOf,
		isActive,
		selectedId,
		landedId = null,
		onselect,
		dnd,
		oncreate,
		projects = [],
		defaultProjectId = '',
		inProgressSince = () => null
	}: Props = $props();

	// The tally counts weeks: a clock that moves on every few minutes is plenty
	let now = $state(new Date());
	$effect(() => {
		const t = setInterval(() => (now = new Date()), 10 * 60_000);
		return () => clearInterval(t);
	});
	/** "In progress for 3 weeks" for the tooltip and screen readers, or '' */
	function inProgressText(item: WorkItem): string {
		const since = inProgressSince(item);
		const w = since ? weeksSince(since, now) : 0;
		return w > 0 ? `In progress for ${w} week${w === 1 ? '' : 's'}` : '';
	}

	const board = getBoard();
	const cells = $derived(groupByCell(placed, x, y));
	const counts = $derived.by(() => {
		const c: Record<string, number> = {};
		for (const p of placed) c[p.quadrant] = (c[p.quadrant] ?? 0) + 1;
		return c;
	});

	/** The quadrant a cell is in, and whether it is on the quadrant's top row / left column */
	function regionAt(r: number, c: number) {
		const reg = grid.regions.find((g) => r >= g.rows[0] && r < g.rows[1] && c >= g.cols[0] && c < g.cols[1]);
		return { key: reg?.key ?? null, top: !reg || r === reg.rows[0], left: !reg || c === reg.cols[0] };
	}

	const shortRef = (item: WorkItem) => item.ref.split('/').pop() ?? item.ref;
	const assignees = (item: WorkItem) => {
		const v = item.values['native:assignees'];
		return v?.kind === 'people' ? v.ids.map((id) => ({ id, name: personName(board.reg, id), avatarUrl: personAvatar(board.reg, id) })) : [];
	};

	// ---- Dragging (see $lib/client/noteDrag.svelte.ts) -------------------------------------------
	let root: HTMLElement | undefined = $state();
	const drag = $derived(dnd?.drag ?? null);
	const cellTarget = $derived(drag?.target?.kind === 'cell' ? drag.target : null);
	const dragItem = $derived(drag ? (board.byId.get(drag.id) ?? null) : null);

	function onNoteClick(item: WorkItem) {
		if (dnd?.swallowClick) return;
		onselect(item);
	}

	// ---- Creating ----------------------------------------------------------------------------------
	let draft = $state<{ x: string; y: string; title: string; projectId: string; busy: boolean } | null>(null);

	function startDraft(e: MouseEvent, xb: string, yb: string) {
		if (!oncreate || (e.target as Element).closest('.note, .draft')) return;
		const keep = draft && !draft.title.trim() ? null : draft;
		if (keep?.busy) return;
		draft = { x: xb, y: yb, title: keep?.title ?? '', projectId: keep?.projectId || defaultProjectId || projects[0]?.id || '', busy: false };
	}

	async function submitDraft() {
		if (!draft || !oncreate || draft.busy) return;
		const title = draft.title.trim();
		if (!title || !draft.projectId) return;
		draft.busy = true;
		const d = draft;
		const item = await oncreate({ x: d.x, y: d.y }, title, d.projectId);
		if (draft !== d) return;
		if (item) draft = null;
		else d.busy = false;
	}

	function draftKey(e: KeyboardEvent) {
		if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
			e.preventDefault();
			submitDraft();
		} else if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			draft = null;
		}
	}

	/** Focus the title box when a draft opens (autofocus doesn't fire for elements added later) */
	function focusOnMount(el: HTMLTextAreaElement) {
		el.focus();
	}

	// Scroll the selected note into view when it is selected from elsewhere (search, palette, a new note).
	$effect(() => {
		if (selectedId === null || !root) return;
		root
			.querySelector<HTMLElement>(`[data-item="${CSS.escape(selectedId)}"]`)
			?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
	});
</script>

<svelte:window
	onpointermove={(e) => dnd?.move(e)}
	onpointerup={(e) => dnd?.up(e)}
	onpointercancel={() => dnd?.cancel()}
	onblur={() => dnd?.cancel()}
	onkeydowncapture={(e) => dnd?.key(e)}
/>

{#snippet noteBody(item: WorkItem)}
	{@const status = statusOf(item)}
	{@const people = assignees(item)}
	{@const since = inProgressSince(item)}
	<span class="title">{item.title}</span>
	<span class="foot">
		{#if since}<Tally {since} {now} />{:else if since === undefined}<span class="tally-loading" title="Reading how long this has been In progress…" aria-hidden="true"><i></i><i></i><i></i></span>{/if}
		<span class="status" class:none={!status} style:--status={status?.color ?? 'var(--text-muted)'}>
			<StatusIcon {status} size={11} />
			<span class="status-label">{status?.label ?? 'No status'}</span>
		</span>
		{#if people.length}
			<span class="people">
				{#each people.slice(0, 2) as p (p.id)}<Avatar id={p.id} name={p.name} src={p.avatarUrl} size={20} />{/each}
			</span>
		{/if}
	</span>
{/snippet}

<div
	class="canvas"
	class:dragging={!!drag}
	bind:this={root}
	role="region"
	aria-label={label}
	style="--cols: {grid.cols.length}; --rows: {grid.rows.length}"
>
	<!-- Axis titles -->
	<div class="axis-title" style="grid-row: {grid.rows.length + 1}; grid-column: 1">
		<span>{y.title} ↑</span><span>{x.title} →</span>
	</div>

	<!-- Band labels: one per option -->
	{#each grid.rows as band, r (band.id)}
		<div class="band-label row-label" class:hot={cellTarget?.y === band.id} style="grid-row: {r + 1}; grid-column: 1">
			{band.label}
		</div>
	{/each}
	{#each grid.cols as band, c (band.id)}
		<div class="band-label col-label" class:hot={cellTarget?.x === band.id} style="grid-row: {grid.rows.length + 1}; grid-column: {c + 2}">
			{band.label}
		</div>
	{/each}

	<!-- Quadrants: regions of whole bands, under the cells -->
	{#each grid.regions as reg (reg.key)}
		{@const q = quadrants[reg.key]}
		<section
			class="region"
			class:do={reg.key === 'highHigh'}
			style="grid-row: {reg.rows[0] + 1} / {reg.rows[1] + 1}; grid-column: {reg.cols[0] + 2} / {reg.cols[1] + 2}"
			aria-label="{q.name}: {q.hint}, {counts[reg.key] ?? 0} issues"
		>
			<header>
				<h2>{q.name}</h2>
				<span class="count">{counts[reg.key] ?? 0}</span>
				<span class="hint">{q.hint}</span>
			</header>
		</section>
	{/each}

	<!-- Cells: one per (x option, y option). Notes live here; drops and double-clicks land here. -->
	{#each grid.rows as yb, r (yb.id)}
		{#each grid.cols as xb, c (xb.id)}
			{@const notes = cells.get(cellKey(xb.id, yb.id)) ?? []}
			{@const at = regionAt(r, c)}
			{@const isTarget = cellTarget?.x === xb.id && cellTarget?.y === yb.id}
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div
				class="cell"
				class:q-top={at.top}
				class:q-left={at.left}
				class:target={isTarget}
				data-cell
				data-drop="cell"
				data-x={xb.id}
				data-y={yb.id}
				style="grid-row: {r + 1}; grid-column: {c + 2}"
				ondblclick={(e) => startDraft(e, xb.id, yb.id)}
			>
				{#each notes as p (p.item.id)}
					{@const slot = slotFor(p.item)}
					{@const status = statusOf(p.item)}
					<button
						class="note"
						class:dim={!isActive(p.item)}
						class:selected={selectedId === p.item.id}
						class:other={slot === 'other'}
						class:lifted={drag?.id === p.item.id}
						class:landed={landedId === p.item.id}
						class:movable={!!dnd}
						style="--note: {slotVar(slot)}"
						data-item={p.item.id}
						tabindex={isActive(p.item) ? 0 : -1}
						title="{p.item.title}
{shortRef(p.item)} · {x.title}: {x.text(p.item)} · {y.title}: {y.text(p.item)} · {status?.label ?? 'no status'}{inProgressText(p.item)
							? ` · ${inProgressText(p.item)}`
							: ''}"
						aria-label="{p.item.title}. {y.title}: {y.text(p.item)}. {x.title}: {x.text(p.item)}. Status: {status?.label ?? 'none'}{inProgressText(p.item)
							? `, ${inProgressText(p.item).toLowerCase()}`
							: ''}. Epic: {epicTitle(p.item)}."
						aria-pressed={selectedId === p.item.id}
						onpointerdown={(e) => dnd?.down(e, p.item.id, 'canvas')}
						onclick={() => onNoteClick(p.item)}
					>
						{@render noteBody(p.item)}
					</button>
				{/each}

				{#if draft && draft.x === xb.id && draft.y === yb.id}
					<form
						class="draft"
						onsubmit={(e) => {
							e.preventDefault();
							submitDraft();
						}}
					>
						<textarea
							use:focusOnMount
							rows="3"
							maxlength="255"
							placeholder="New issue title"
							aria-label="New issue title ({y.title} {yb.label}, {x.title} {xb.label})"
							bind:value={draft.title}
							disabled={draft.busy}
							onkeydown={draftKey}
							onblur={() => {
								if (draft && !draft.title.trim() && !draft.busy) draft = null;
							}}
						></textarea>
						<span class="draft-foot">
							{#if projects.length > 1}
								<select class="project" aria-label="Project" bind:value={draft.projectId} disabled={draft.busy} onkeydown={draftKey}>
									{#each projects as pr (pr.id)}<option value={pr.id}>{pr.name}</option>{/each}
								</select>
							{/if}
							<span class="keys">{draft.busy ? 'Creating…' : '↵ add · Esc cancel'}</span>
						</span>
					</form>
				{:else if oncreate && notes.length === 0 && !drag}
					<span class="add-hint" aria-hidden="true">Double-click to add</span>
				{/if}
			</div>
		{/each}
	{/each}
</div>

<!-- The note being dragged, following the pointer -->
{#if drag && dragItem}
	<div
		class="note ghost"
		class:other={slotFor(dragItem) === 'other'}
		style="--note: {slotVar(slotFor(dragItem))}; left: {drag.left}px; top: {drag.top}px; width: {drag.w}px; min-height: {drag.h}px"
		aria-hidden="true"
	>
		{@render noteBody(dragItem)}
	</div>
{/if}

<style>
	.canvas {
		--label-w: 84px;
		display: grid;
		grid-template-columns: var(--label-w) repeat(var(--cols), minmax(0, 1fr));
		/*
		 * One row per band, then the band labels. Rows are as tall as their notes and share what's left
		 * of the screen (auto tracks stretch), so a full row doesn't make the empty ones as tall as it.
		 */
		grid-template-rows: repeat(var(--rows), minmax(104px, auto)) max-content;
		align-content: stretch;
		min-height: calc(100vh - 165px);
		min-width: 640px;
		position: relative;
	}
	.canvas.dragging,
	.canvas.dragging * {
		cursor: grabbing;
		user-select: none;
	}

	.axis-title {
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: 2px;
		padding: 8px 12px 0 0;
		font-size: 11px;
		font-weight: 650;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--text-muted);
		white-space: nowrap;
	}

	.band-label {
		font-size: 14px;
		font-weight: 600;
		color: var(--text-muted);
		transition: color 120ms ease;
	}
	.band-label.hot {
		color: var(--text-primary);
	}
	.row-label {
		align-self: center;
		text-align: right;
		padding-right: 12px;
	}
	.col-label {
		text-align: center;
		padding-top: 8px;
	}

	/* ---- Quadrants: tinted regions, a gap between them ------------------------------------------ */
	.region {
		z-index: 0;
		margin: 4px;
		background: var(--surface-1);
		border: 1px solid var(--border);
		border-radius: var(--radius);
		padding: 10px 12px;
		pointer-events: none;
	}
	.region.do {
		background: var(--quadrant-do-solid);
		border-color: var(--quadrant-do-border);
	}
	.region header {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0 8px;
	}
	.region h2 {
		margin: 0;
		font-size: 17px;
		white-space: nowrap;
	}
	.region .count {
		font-size: 15px;
		color: var(--text-muted);
		font-variant-numeric: tabular-nums;
	}
	.region .hint {
		margin-left: auto;
		font-size: 12px;
		color: var(--text-muted);
	}

	/* ---- Cells: the bands. Faint dashed lines between values, stronger while dragging ---------- */
	.cell {
		z-index: 1;
		position: relative;
		margin: 4px;
		padding: 8px 10px;
		display: grid;
		/* two notes side by side in a cell from ~290px (four effort columns on a 1080p TV) */
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 136px), 1fr));
		align-content: start;
		gap: 10px;
		border-radius: calc(var(--radius) - 2px);
		transition:
			background 120ms ease,
			box-shadow 120ms ease;
	}
	.cell.q-top {
		/* room for the quadrant's name */
		padding-top: 36px;
	}
	.cell:not(.q-top)::before,
	.cell:not(.q-left)::after {
		content: '';
		position: absolute;
		pointer-events: none;
		border: 0 dashed color-mix(in srgb, var(--text-muted) 28%, transparent);
		transition: border-color 120ms ease;
	}
	/* a line on the band boundary above / to the left, in the middle of the gap */
	.cell:not(.q-top)::before {
		left: 8px;
		right: 8px;
		top: -5px;
		border-top-width: 1px;
	}
	.cell:not(.q-left)::after {
		top: 8px;
		bottom: 8px;
		left: -5px;
		border-left-width: 1px;
	}
	.canvas.dragging .cell::before,
	.canvas.dragging .cell::after {
		border-color: color-mix(in srgb, var(--text-muted) 60%, transparent);
	}
	.cell.target {
		background: color-mix(in srgb, var(--accent) 9%, transparent);
		box-shadow: inset 0 0 0 2px color-mix(in srgb, var(--accent) 45%, transparent);
	}

	.add-hint {
		align-self: center;
		justify-self: center;
		grid-column: 1 / -1;
		font-size: 13px;
		color: var(--text-muted);
		opacity: 0;
		transition: opacity 120ms ease;
		user-select: none;
	}
	.cell:hover .add-hint {
		opacity: 0.8;
	}

	/* ---- The sticky note --------------------------------------------------------------------- */
	.note {
		display: flex;
		flex-direction: column;
		gap: 10px;
		min-width: 0;
		min-height: 76px;
		padding: 9px 12px 8px;
		container-type: inline-size;
		text-align: left;
		cursor: pointer;
		color: var(--text-primary);
		background: color-mix(in srgb, var(--note) 20%, var(--surface-2));
		border: 0;
		border-top: 4px solid var(--note);
		border-radius: 4px;
		box-shadow:
			0 1px 2px rgba(0, 0, 0, 0.08),
			0 2px 6px rgba(0, 0, 0, 0.05);
		transition:
			opacity 150ms ease,
			box-shadow 120ms ease,
			transform 120ms ease;
		touch-action: none;
		user-select: none;
	}
	.note.movable {
		cursor: grab;
	}
	.note:hover,
	.note:focus-visible {
		box-shadow:
			0 2px 4px rgba(0, 0, 0, 0.12),
			0 6px 14px rgba(0, 0, 0, 0.1);
	}
	.note.selected {
		outline: 2px solid var(--text-primary);
		outline-offset: 2px;
		z-index: 2;
	}
	.note.other {
		outline: 1.5px dashed var(--text-muted);
		outline-offset: -3px;
	}
	.note.dim {
		opacity: 0.18;
	}
	/* Its old spot while it is being dragged */
	.note.lifted {
		opacity: 0.3;
		box-shadow: none;
		outline: 1.5px dashed var(--text-muted);
		outline-offset: -1px;
	}
	.note.landed {
		animation: landed 1.4s ease-out;
	}
	@keyframes landed {
		0% {
			box-shadow: 0 0 0 0 color-mix(in srgb, var(--note) 70%, transparent);
		}
		30% {
			box-shadow: 0 0 0 8px color-mix(in srgb, var(--note) 35%, transparent);
		}
		100% {
			box-shadow: 0 0 0 14px transparent;
		}
	}
	.note.ghost {
		position: fixed;
		z-index: 1000;
		pointer-events: none;
		cursor: grabbing;
		transform: rotate(-1.5deg) scale(1.03);
		box-shadow:
			0 8px 18px rgba(0, 0, 0, 0.18),
			0 18px 40px rgba(0, 0, 0, 0.14);
	}

	.title {
		font-size: 15px;
		line-height: 1.3;
		font-weight: 600;
		overflow-wrap: anywhere;
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 4;
		line-clamp: 4;
		overflow: hidden;
	}
	/* Placeholder for the tally marks while /api/items/progress answers: three faint, pulsing strokes */
	.tally-loading {
		flex: none;
		display: inline-flex;
		align-items: center;
		gap: 2.5px;
		height: 17px;
		padding: 0 2px;
	}
	.tally-loading i {
		width: 2.2px;
		height: 13px;
		border-radius: 2px;
		background: var(--border);
		animation: tally-pulse 1.2s ease-in-out infinite;
	}
	.tally-loading i:nth-child(2) {
		animation-delay: 0.15s;
	}
	.tally-loading i:nth-child(3) {
		animation-delay: 0.3s;
	}
	@keyframes tally-pulse {
		50% {
			opacity: 0.35;
		}
	}
	.foot {
		margin-top: auto;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px 8px;
		min-width: 0;
		font-size: 12px;
		color: var(--text-muted);
	}
	/* The status as a label: a pill tinted with GitLab's status color, its name always shown */
	.status {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		flex: none;
		max-width: 100%;
		height: 20px;
		padding: 0 8px 0 6px;
		border: 1px solid color-mix(in srgb, var(--status) 55%, transparent);
		border-radius: 999px;
		background: color-mix(in srgb, var(--status) 16%, var(--surface-2));
		color: var(--text-primary);
		font-size: 11.5px;
		font-weight: 500;
		line-height: 1;
		white-space: nowrap;
	}
	.status-label {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.status.none {
		border-style: dashed;
		background: transparent;
		color: var(--text-muted);
		font-style: italic;
	}
	.people {
		margin-left: auto;
		display: inline-flex;
		flex: none;
	}
	.people :global(.avatar + .avatar) {
		margin-left: -5px;
		box-shadow: 0 0 0 1.5px var(--surface-2);
	}

	/* ---- A new note being typed ---------------------------------------------------------------- */
	.draft {
		display: flex;
		flex-direction: column;
		gap: 6px;
		min-height: 76px;
		padding: 9px 12px 8px;
		background: var(--surface-2);
		border: 1.5px dashed var(--text-muted);
		border-radius: 4px;
		box-shadow: 0 2px 6px rgba(0, 0, 0, 0.08);
	}
	.draft textarea {
		flex: 1;
		resize: none;
		border: 0;
		outline: 0;
		padding: 0;
		background: transparent;
		color: var(--text-primary);
		font: inherit;
		font-size: 15px;
		line-height: 1.3;
		font-weight: 600;
	}
	.draft-foot {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		font-size: 11.5px;
		color: var(--text-muted);
	}
	.project {
		font: inherit;
		color: inherit;
		background: var(--surface-1);
		border: 1px solid var(--border);
		border-radius: 4px;
		padding: 1px 4px;
		max-width: 50%;
	}
	.keys {
		margin-left: auto;
		white-space: nowrap;
	}

	@media (prefers-reduced-motion: reduce) {
		.note,
		.cell,
		.band-label {
			transition: none;
		}
		.note.landed,
		.tally-loading i {
			animation: none;
		}
		.note.ghost {
			transform: none;
		}
	}
</style>
