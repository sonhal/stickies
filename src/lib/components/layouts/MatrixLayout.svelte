<script lang="ts">
	import { untrack, type Snippet } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { getBoard } from '$lib/client/board.svelte';
	import {
		groupByQuadrant,
		placeItems,
		quadrantsOf,
		walkOrderOf,
		resolveAxis
	} from '$lib/query/matrix';
	import type { MatrixConfig, ViewDefinition } from '$lib/query/types';
	import type { WorkItem } from '$lib/fields/types';
	import QuadrantBoard from '$lib/components/QuadrantBoard.svelte';
	import StickyCanvas from '$lib/components/StickyCanvas.svelte';
	import {
		canvasGrid,
		completedAgo,
		doneStatus,
		moveWrites,
		neighbourBand,
		recentlyCompleted,
		statusNamed,
		unparkStatus
	} from '$lib/query/canvas';
	import BucketBox from '$lib/components/BucketBox.svelte';
	import { NoteDrag, type Bucket, type DragSource, type DropTarget } from '$lib/client/noteDrag.svelte';
	import { prefillToWrite } from '$lib/query/edit';
	import { appliesTo } from '$lib/fields/registry';
	import type { WriteValue } from '$lib/fields/apply';
	import Legend from '$lib/components/Legend.svelte';
	import IssueDetails from '$lib/components/IssueDetails.svelte';
	import IssueTable from '$lib/components/IssueTable.svelte';
	import FieldEditor from '$lib/components/FieldEditor.svelte';
	import { getUi } from '$lib/client/ui.svelte';
	import type { FieldKey } from '$lib/fields/types';
	import { cycleSecondsOf, pauseAfterSelect, pauseAfterToggle, type CyclePause } from '$lib/client/autoCycle';

	interface Props {
		view: ViewDefinition;
		items: WorkItem[];
		selectedId: string | null;
		onselect: (id: string | null) => void;
		/** Rendered inside the walk panel under the facts, e.g. editors */
		details?: Snippet<[WorkItem]>;
		/** Kiosk: no keyboard capture needed for other things */
		walkKeys?: boolean;
		/** What the board would show without its status rules: the source of the Completed box */
		anyStatus?: WorkItem[];
	}

	let { view, items, selectedId, onselect, details, walkKeys = true, anyStatus = [] }: Props = $props();
	const board = getBoard();
	const ui = getUi();

	const DEFAULT_MATRIX: MatrixConfig = { x: { field: { field: 'native:weight' } }, y: { field: { field: 'native:status' } } };
	const matrix = $derived(view.matrix ?? DEFAULT_MATRIX);
	const ctx = $derived(board.rankContext(view));

	// ---- Boxes beside the plane ---------------------------------------------------------------------
	// Parked: a status (matrix.parkedStatus) whose issues leave the matrix for the Parked box.
	// Completed: issues done in the last matrix.completedDays days, by the board's filter without its
	// status rules (anyStatus).
	const statusField = $derived(board.field('native:status') ?? null);
	const statusId = (i: WorkItem) => (i.values['native:status']?.kind === 'option' ? i.values['native:status'].id : null);
	const parkedOpt = $derived(statusNamed(statusField, matrix.parkedStatus));
	const doneOpt = $derived(doneStatus(statusField));
	const isParked = (i: WorkItem) => !!parkedOpt && statusId(i) === parkedOpt.id;
	const parkedItems = $derived(parkedOpt ? items.filter(isParked) : []);
	const completedItems = $derived(matrix.completedDays ? recentlyCompleted(anyStatus, board.reg, matrix.completedDays) : []);
	const completedIds = $derived(new Set(completedItems.map((i) => i.id)));
	/** What the matrix itself shows: everything but what's in a box */
	const boardItems = $derived(
		parkedItems.length || completedIds.size ? items.filter((i) => !isParked(i) && !completedIds.has(i.id)) : items
	);
	const parkedProblem = $derived(
		!matrix.parkedStatus || parkedOpt
			? null
			: `There is no "${matrix.parkedStatus}" status in GitLab yet. Add it to the group's statuses (in the To do category) to park issues here.`
	);
	const completedProblem = $derived(doneOpt ? null : 'GitLab has no status in the Done category to complete issues with.');

	const x = $derived(resolveAxis(matrix.x, ctx, boardItems));
	const y = $derived(resolveAxis(matrix.y, ctx, boardItems));
	const quadrants = $derived(quadrantsOf(matrix));
	const walkOrder = $derived(walkOrderOf(matrix));
	const placement = $derived(placeItems(boardItems, x, y));
	const byQuadrant = $derived(groupByQuadrant(placement.placed));
	/** Option axes (Priority × Effort): the sticky canvas. A number or date axis: the quadrant board. */
	const grid = $derived(canvasGrid(x, y));
	const notices = $derived([x.problem, y.problem, x.warning, y.warning].filter((n): n is string => !!n));

	// ---- Epic focus (legend) ---------------------------------------------------------------
	const focused = new SvelteSet<string>();
	let hoverKey = $state<string | null>(null);
	const swatches = $derived(board.colors.swatches(items));
	const slotFor = (i: WorkItem) => board.colors.slotFor(i);
	const epicTitle = (i: WorkItem) => board.epicTitle(i);
	const statusOf = (i: WorkItem) => board.status(i);

	// ---- How long notes have been In progress (tally marks) -----------------------------------------
	// Read from each item's GitLab activity by /api/items/progress, once per item and status: a status
	// change asks again. Until the answer comes the note shows a placeholder where the marks go.
	let progress = $state<Record<string, { statusId: string; since: string | null }>>({});
	const doing = $derived(
		boardItems.flatMap((i) => {
			const st = statusOf(i);
			return st?.category === 'inProgress' ? [{ id: i.id, statusId: st.id }] : [];
		})
	);
	/** Items whose last ask failed (network, server error): no marks and no placeholder, until their status changes */
	let failed = $state<Record<string, string>>({});
	/**
	 * What to ask about next, as a string: the effect below only re-runs (and cancels a request on its
	 * way) when this changes, not on every change to the board's items.
	 */
	const askKey = $derived(
		grid
			? doing
					.filter((i) => progress[i.id]?.statusId !== i.statusId && failed[i.id] !== i.statusId)
					.slice(0, 80)
					.map((i) => `${i.id} ${i.statusId}`)
					.join('\n')
			: ''
	);
	$effect(() => {
		if (!askKey) return;
		const ask = askKey.split('\n').map((line) => {
			const [id, statusId] = line.split(' ');
			return { id, statusId };
		});
		const ctl = new AbortController();
		const fail = () => {
			if (ctl.signal.aborted) return;
			const next = { ...untrack(() => failed) };
			for (const i of ask) next[i.id] = i.statusId;
			failed = next;
		};
		fetch(`/api/items/progress?ids=${ask.map((i) => encodeURIComponent(i.id)).join(',')}`, {
			headers: { accept: 'application/json' },
			cache: 'no-store',
			signal: ctl.signal
		})
			.then((r) => r.json())
			.then((body: { ok?: boolean; since?: Record<string, string | null> } | null) => {
				if (!body?.ok || !body.since) return fail();
				// Left out by the server (not In progress there yet, e.g. just moved): no marks, as for a fresh start
				const next = { ...untrack(() => progress) };
				for (const i of ask) next[i.id] = { statusId: i.statusId, since: body.since[i.id] ?? null };
				progress = next;
			})
			.catch(fail);
		return () => ctl.abort();
	});
	/** ISO date, null for no marks, or undefined while the answer is on its way (the note shows a placeholder) */
	const inProgressSince = (i: WorkItem): string | null | undefined => {
		const st = statusOf(i);
		if (st?.category !== 'inProgress') return null;
		const p = progress[i.id];
		if (p && p.statusId === st.id) return p.since;
		return failed[i.id] === st.id ? null : undefined;
	};

	function passesFocus(i: WorkItem) {
		return focused.size === 0 || focused.has(board.colors.swatchKey(i));
	}
	function isActive(i: WorkItem) {
		if (hoverKey !== null && board.colors.swatchKey(i) !== hoverKey) return false;
		return passesFocus(i);
	}
	function toggleEpic(key: string) {
		if (focused.has(key)) focused.delete(key);
		else focused.add(key);
	}

	const describe = (i: WorkItem) => ({
		x: x.text(i),
		y: y.text(i),
		status: board.status(i)?.label ?? '—',
		assignees: board.text(i, 'native:assignees')
	});

	const missingNote = (i: WorkItem) => {
		const u = placement.unplaced.find((p) => p.item.id === i.id);
		if (!u) return '';
		return u.missing.map((m) => `No ${(m === 'x' ? x : y).field?.name ?? (m === 'x' ? x : y).title}`).join(', ');
	};

	// ---- Moving and creating notes on the canvas ----------------------------------------------------
	const ISSUE_TYPE = $derived(board.reg.types.find((t) => t.name.toLowerCase() === 'issue')?.name ?? 'Issue');
	const canMove = $derived(!ui.readOnly && !!x.field?.editable && !!y.field?.editable);
	const canCreate = $derived(
		canMove && board.reg.projects.length > 0 && appliesTo(x.field!, ISSUE_TYPE) && appliesTo(y.field!, ISSUE_TYPE)
	);
	/** The project the last note was created in: the next one starts there too */
	let lastProjectId = $state('');
	const defaultProjectId = $derived(ui.createDefaults.projectId ?? (lastProjectId || board.reg.projects[0]?.id || ''));
	let landedId = $state<string | null>(null);
	let landedTimer: ReturnType<typeof setTimeout> | undefined;
	let announce = $state('');

	function land(id: string) {
		landedId = null;
		clearTimeout(landedTimer);
		// a frame apart, so the pulse restarts when the same note lands twice in a row
		requestAnimationFrame(() => {
			landedId = id;
			landedTimer = setTimeout(() => (landedId = null), 1500);
		});
	}

	const shortRef = (item: WorkItem) => item.ref.split('/').pop() ?? item.ref;
	const bandLabel = (axis: typeof x, id: string) => axis.bands?.find((b) => b.id === id)?.label ?? '';

	/** A note dropped (or moved with Alt+arrows) into the cell `to`: write what changed to GitLab. */
	async function moveNote(item: WorkItem, to: { x: string; y: string }) {
		const res = moveWrites(item, x, y, to);
		if ('error' in res) return ui.toast(res.error, 'error');
		if (!res.writes.length) return;
		land(item.id);
		// One undo step for the whole move, however many fields it changes
		if (await board.updateMany(item.id, res.writes)) {
			announce = `Moved ${item.ref} to ${y.title} ${bandLabel(y, to.y)}, ${x.title} ${bandLabel(x, to.x)}`;
		}
	}

	/** A note typed on the canvas: an issue with the cell's values (and the page's, e.g. ?epic=). */
	async function createNote(to: { x: string; y: string }, title: string, projectId: string): Promise<WorkItem | null> {
		const values: Record<string, WriteValue> = {};
		for (const [k, raw] of Object.entries(ui.createDefaults.values ?? {})) {
			const f = board.field(k as FieldKey);
			if (!f || !raw || ['native:parent', 'native:project', 'native:type'].includes(k) || !appliesTo(f, ISSUE_TYPE)) continue;
			const v = prefillToWrite(f, raw);
			if (v !== null) values[k] = v;
		}
		values[x.field!.key] = x.field!.kind === 'multiSelect' ? [to.x] : to.x;
		values[y.field!.key] = y.field!.kind === 'multiSelect' ? [to.y] : to.y;
		const parent = ui.createDefaults.parentId;
		const item = await board.create({
			title,
			projectId,
			type: ISSUE_TYPE,
			parentId: parent && board.parentChoices(ISSUE_TYPE).some((o) => o.id === parent) ? parent : null,
			values
		});
		if (item) {
			lastProjectId = projectId;
			pick(item.id);
			land(item.id);
			announce = `Created ${item.ref}`;
		}
		return item;
	}

	// ---- Parking, completing, and bringing back ----------------------------------------------------------
	const canPark = $derived(canMove && !!parkedOpt && !!statusField?.editable);
	const canComplete = $derived(canMove && !!doneOpt && !!statusField?.editable);
	const BUCKET_VERB: Record<Bucket, string> = { parked: 'Parked', completed: 'Completed' };

	/** A note dropped on a box: it gets the box's status (Parked, or the first Done one). */
	async function toBucket(item: WorkItem, bucket: Bucket) {
		const status = bucket === 'parked' ? (canPark ? parkedOpt : null) : canComplete ? doneOpt : null;
		if (!status || statusId(item) === status.id) return;
		land(item.id);
		if (await board.update(item.id, 'native:status', status.id)) announce = `${BUCKET_VERB[bucket]} ${item.ref}`;
	}

	/** A card from a box dropped on a cell: back to "to do", with that cell's values. */
	async function fromBucket(item: WorkItem, from: Bucket, to: { x: string; y: string }) {
		const status = unparkStatus(statusField, parkedOpt?.id ?? '');
		if (!status) return ui.toast('There is no "to do" status to give it', 'error');
		const res = moveWrites(item, x, y, to);
		if ('error' in res) return ui.toast(res.error, 'error');
		land(item.id);
		const ok = await board.updateMany(item.id, [{ key: 'native:status', value: status.id }, ...res.writes]);
		const verb = from === 'parked' ? 'Unparked' : 'Reopened';
		if (ok) announce = `${verb} ${item.ref}: ${y.title} ${bandLabel(y, to.y)}, ${x.title} ${bandLabel(x, to.x)}`;
	}

	function onDrop(id: string, from: DragSource, to: DropTarget) {
		const item = board.byId.get(id);
		if (!item) return;
		if (to.kind === 'bucket') {
			if (from !== to.bucket) toBucket(item, to.bucket);
		} else if (from === 'canvas') moveNote(item, to);
		else fromBucket(item, from, to);
	}

	const dnd = new NoteDrag(onDrop);

	/** Alt+arrows: move the selected note one band, in the direction of the arrow on screen. */
	function nudge(key: string): boolean {
		if (!grid || !canMove || !selected || isParked(selected) || completedIds.has(selected.id)) return false;
		const xb = x.bandOf(selected);
		const yb = y.bandOf(selected);
		if (!xb || !yb) return false;
		const to = { x: xb, y: yb };
		if (key === 'ArrowLeft' || key === 'ArrowRight') {
			const n = neighbourBand(grid, 'x', xb, key === 'ArrowRight' ? 1 : -1);
			if (!n) return true; // at the edge: still ours, not the browser's Back
			to.x = n;
		} else {
			const n = neighbourBand(grid, 'y', yb, key === 'ArrowDown' ? 1 : -1);
			if (!n) return true;
			to.y = n;
		}
		moveNote(selected, to);
		return true;
	}

	// ---- Walk-through: the quadrants in the tool type's walk order, then triage -----------------
	const walk = $derived(
		[...walkOrder.flatMap((q) => byQuadrant[q].map((p) => p.item)), ...placement.unplaced.map((u) => u.item)].filter(
			passesFocus
		)
	);
	const walkIndex = $derived(walk.findIndex((i) => i.id === selectedId));
	const selected = $derived(selectedId ? (board.byId.get(selectedId) ?? null) : null);
	const selectedQuadrant = $derived.by(() => {
		const p = placement.placed.find((pl) => pl.item.id === selectedId);
		if (p) return quadrants[p.quadrant].name;
		if (selected && parkedOpt && isParked(selected)) return parkedOpt.label;
		return selected && completedIds.has(selected.id) ? 'Completed' : null;
	});

	function step(delta: 1 | -1) {
		if (walk.length === 0) return;
		const next =
			walkIndex === -1 ? (delta === 1 ? 0 : walk.length - 1) : (walkIndex + delta + walk.length) % walk.length;
		pick(walk[next].id);
	}

	/** Every selection made here goes through this, so the cycle's countdown restarts on it. */
	function pick(id: string | null) {
		onselect(id);
		cycleRun++;
	}

	// ---- Auto-cycle (?cycle=<seconds>, see $lib/client/autoCycle.ts) ----------------------------
	// From the shell, not page.url: it carries over from page to page and is put back in the address
	// bar shallowly, which page.url doesn't see.
	const cycleSeconds = $derived(cycleSecondsOf(ui.cycle));
	let cyclePause = $state<CyclePause>(null);
	/** Bumped on every pick and tick: restarts the countdown (and its progress bar). */
	let cycleRun = $state(0);
	let cycleStarted = false;

	// A pick resumes after a close; closing (× / Esc, nothing selected) pauses.
	$effect(() => {
		const id = selectedId;
		if (!cycleSeconds) return;
		untrack(() => {
			if (id === null && !cycleStarted) return; // not started yet: the effect below starts it
			cyclePause = pauseAfterSelect(cyclePause, id);
		});
	});

	// Start on the first issue as soon as there is one, unless something is already selected.
	$effect(() => {
		if (!cycleSeconds || cycleStarted || walk.length === 0) return;
		cycleStarted = true;
		untrack(() => {
			if (selectedId === null) step(1);
		});
	});

	/** Someone is using the screen (typing, a picker or dialog, the full side panel): don't move. */
	function cycleHeld(): boolean {
		if (ui.paletteOpen || ui.createOpen || ui.shortcutsOpen || ui.deleteRequest || ui.panelOpen) return true;
		const el = document.activeElement as HTMLElement | null;
		if (el && (['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName) || el.isContentEditable)) return true;
		return !!document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]');
	}

	$effect(() => {
		void selectedId;
		void cycleRun;
		if (!cycleSeconds || cyclePause) return;
		const t = setTimeout(() => {
			if (cycleHeld()) cycleRun++; // try again after another full interval
			else step(1);
		}, cycleSeconds * 1000);
		return () => clearTimeout(t);
	});

	function toggleCycle() {
		cyclePause = pauseAfterToggle(cyclePause);
		if (cyclePause === null && selectedId === null) step(1);
		else cycleRun++;
	}

	const cycle = $derived(
		cycleSeconds ? { seconds: cycleSeconds, paused: cyclePause !== null, run: cycleRun, ontoggle: toggleCycle } : null
	);

	function onWindowKey(e: KeyboardEvent) {
		if (!walkKeys) return;
		const el = e.target as HTMLElement | null;
		if (el && (['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName) || el.isContentEditable)) return;
		if (el?.closest('[role="dialog"]')) return;
		if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.key.startsWith('Arrow')) {
			if (nudge(e.key)) e.preventDefault();
			return;
		}
		if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
		if (e.key === ' ' && cycleSeconds) {
			// Also keeps Space from "clicking" the focused card.
			e.preventDefault();
			toggleCycle();
		} else if (e.key === 'ArrowRight' || e.key === 'j') {
			e.preventDefault();
			step(1);
		} else if (e.key === 'ArrowLeft' || e.key === 'k') {
			e.preventDefault();
			step(-1);
		}
	}

	/** Fields edited inline in the walk panel: status, both axes, assignees, due date. */
	const editKeys = $derived(
		[...new Set(['native:status', x.field?.key, y.field?.key, 'native:assignees', 'native:dueDate'].filter((k): k is FieldKey => !!k))]
	);

	const facts = $derived(
		selected && !ui.readOnly
			? []
			: selected
			? [
					{ label: 'Status', value: board.status(selected)?.label ?? '' },
					{ label: x.title, value: x.text(selected) },
					{ label: y.title, value: y.text(selected) },
					{ label: 'Assignee', value: board.text(selected, 'native:assignees') || 'Unassigned' },
					...(selected.values['native:dueDate'] ? [{ label: 'Due', value: board.text(selected, 'native:dueDate') }] : [])
				]
			: []
	);
</script>

<svelte:window onkeydown={onWindowKey} />

{#each notices as n (n)}
	<p class="notice warn" role="status">{n}</p>
{/each}

<div class="matrix">
	<div class="primary">
		{#if grid}
			<StickyCanvas
				label={matrix.label}
				{grid}
				placed={placement.placed}
				{x}
				{y}
				{quadrants}
				{slotFor}
				{epicTitle}
				{statusOf}
				{isActive}
				{selectedId}
				{landedId}
				onselect={(i) => pick(i.id)}
				dnd={canMove ? dnd : undefined}
				oncreate={canCreate ? createNote : undefined}
				projects={board.reg.projects}
				{defaultProjectId}
				{inProgressSince}
			/>
		{:else}
			<QuadrantBoard
				label={matrix.label}
				placed={placement.placed}
				{x}
				{y}
				{quadrants}
				{slotFor}
				{epicTitle}
				{statusOf}
				{isActive}
				{selectedId}
				onselect={(i) => pick(i.id)}
			/>
		{/if}
		<p class="visually-hidden" aria-live="polite">{announce}</p>
	</div>

	<aside class="side">
		<IssueDetails
			issue={selected}
			slot={selected ? slotFor(selected) : 'none'}
			epicTitle={selected ? epicTitle(selected) : ''}
			quadrantName={selectedQuadrant}
			firstQuadrant={quadrants[walkOrder[0]].name}
			{facts}
			position={walkIndex + 1}
			total={walk.length}
			onprev={() => step(-1)}
			onnext={() => step(1)}
			onclose={() => pick(null)}
			{cycle}
			howTo={grid && canMove
				? `Drag a note to change its ${y.title.toLowerCase()} and ${x.title.toLowerCase()}${canCreate ? '; double-click empty space to add one' : ''}.`
				: ''}
		>
			{#if selected && !ui.readOnly}
				<dl class="edit-facts">
					{#each editKeys as k (k)}
						<dt>{board.field(k)?.name ?? k}</dt>
						<dd><FieldEditor key={k} item={selected} /></dd>
					{/each}
				</dl>
			{/if}
			{#if selected && details}{@render details(selected)}{/if}
		</IssueDetails>
		<Legend
			{swatches}
			{focused}
			ontoggle={toggleEpic}
			onclear={() => focused.clear()}
			onhover={(k) => (hoverKey = k)}
		/>
		{#if grid && matrix.parkedStatus}
			<BucketBox
				bucket="parked"
				name={parkedOpt?.label ?? matrix.parkedStatus}
				items={parkedItems}
				meta={(i) => `${shortRef(i)} · ${y.text(i)} ${y.title.toLowerCase()} · ${x.text(i)} ${x.title.toLowerCase()}`}
				help={{
					idle: 'Drag a note here to park it; drag it back onto the board to pick it up again.',
					over: 'Drop to park it',
					readOnly: 'Put aside for now.'
				}}
				empty="Nothing parked"
				{slotFor}
				{selectedId}
				{landedId}
				onselect={(i) => pick(i.id)}
				dnd={canPark ? dnd : undefined}
				problem={parkedProblem}
			/>
		{/if}
		{#if grid && matrix.completedDays}
			<BucketBox
				bucket="completed"
				name="Completed"
				sub="last {matrix.completedDays} days"
				items={completedItems}
				meta={(i) => `${shortRef(i)} · ${completedAgo(i)}${board.status(i)?.label && board.status(i)?.label !== doneOpt?.label ? ` · ${board.status(i)?.label}` : ''}`}
				help={{
					idle: 'Drag a finished note here to complete it; drag it back onto the board to reopen it.',
					over: 'Drop to complete it',
					readOnly: 'Done lately.'
				}}
				empty="Nothing completed lately"
				{slotFor}
				{selectedId}
				{landedId}
				onselect={(i) => pick(i.id)}
				dnd={canComplete ? dnd : undefined}
				problem={completedProblem}
			/>
		{/if}
	</aside>
</div>

{#if placement.unplaced.length}
	<section id="triage" class="triage">
		<IssueTable
			caption="Needs triage: can't be placed until these are set"
			items={placement.unplaced.map((u) => u.item)}
			xTitle={x.title}
			yTitle={y.title}
			{slotFor}
			{epicTitle}
			{describe}
			{isActive}
			note={missingNote}
			noteTitle="Missing"
			onselect={(i) => pick(i.id)}
		/>
	</section>
{/if}

<style>
	.matrix {
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(260px, 21%);
		gap: 16px;
		align-items: start;
	}
	.side {
		display: grid;
		gap: 16px;
		position: sticky;
		top: 16px;
		/* A long description mustn't push the Parked box (a drop target) out of reach */
		max-height: calc(100vh - 32px);
		overflow-y: auto;
		overscroll-behavior: contain;
	}
	.triage {
		margin-top: 28px;
	}
	.edit-facts {
		display: grid;
		grid-template-columns: max-content minmax(0, 1fr);
		gap: 0 14px;
		margin: 0 0 12px;
		font-size: 13px;
	}
	.edit-facts dt {
		color: var(--text-muted);
		padding: 6px 0;
	}
	.edit-facts dd {
		margin: 0;
		display: flex;
		align-items: center;
	}
	.notice {
		border-radius: var(--radius);
		padding: 10px 14px;
		margin: 0 0 12px;
		border: 1px solid var(--border);
		background: var(--warning-bg);
		font-size: 14px;
	}
	@media (max-width: 1100px) {
		.matrix {
			grid-template-columns: 1fr;
		}
		.side {
			position: static;
			max-height: none;
			overflow: visible;
		}
	}
</style>
