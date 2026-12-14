<script lang="ts" module>
	export interface PickOption {
		id: string;
		label: string;
		hint?: string;
		color?: string;
		/** Disabled with a reason, e.g. "Only one area:: label" */
		note?: string;
		/** A short tag before the label, e.g. "Epic" among parents. Searchable. */
		badge?: string;
	}
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';

	interface Props {
		options: PickOption[];
		selected?: string[];
		multi?: boolean;
		placeholder?: string;
		/** Called for each pick; for multi the picker stays open */
		onpick: (id: string) => void;
		icon?: Snippet<[PickOption]>;
		autofocus?: boolean;
		/**
		 * Offer to create what was typed when no option has exactly that name, e.g. "Create group
		 * label “x”". Shown as the last row; Enter picks it when it is the active row.
		 */
		create?: { text: (q: string) => string; run: (q: string) => void; busy?: boolean };
	}

	let { options, selected = [], multi = false, placeholder = 'Search…', onpick, icon, autofocus = true, create }: Props = $props();

	let q = $state('');
	let active = $state(0);
	let input: HTMLInputElement | undefined = $state();
	const listId = `opts-${Math.random().toString(36).slice(2, 8)}`;

	// Only the first LIMIT matches are drawn (a group can have thousands of issues); the rest are
	// counted, so the list says to type rather than silently ending.
	const LIMIT = 200;
	const matches = $derived(
		options.filter((o) => !q.trim() || `${o.badge ?? ''} ${o.label} ${o.hint ?? ''}`.toLowerCase().includes(q.trim().toLowerCase()))
	);
	const shown = $derived(matches.slice(0, LIMIT));
	const typed = $derived(q.trim());
	const canCreate = $derived(!!create && !!typed && !options.some((o) => o.label.toLowerCase() === typed.toLowerCase()));
	/** Rows the keyboard moves through: the options, then "Create …" */
	const rows = $derived(shown.length + (canCreate ? 1 : 0));

	function runCreate() {
		if (create && canCreate && !create.busy) create.run(typed);
	}

	$effect(() => {
		if (autofocus) input?.focus();
	});
	$effect(() => {
		void q;
		active = 0;
	});

	function onKey(e: KeyboardEvent) {
		if (e.key === 'ArrowDown') {
			e.preventDefault();
			active = Math.min(rows - 1, active + 1);
		} else if (e.key === 'ArrowUp') {
			e.preventDefault();
			active = Math.max(0, active - 1);
		} else if (e.key === 'Enter') {
			e.preventDefault();
			const o = shown[active];
			if (o) onpick(o.id);
			else if (active === shown.length) runCreate();
		}
	}
</script>

<div class="picker">
	<input
		bind:this={input}
		class="input search"
		type="text"
		bind:value={q}
		{placeholder}
		aria-label={placeholder}
		role="combobox"
		aria-expanded="true"
		aria-controls={listId}
		aria-activedescendant={active < rows ? `${listId}-${active}` : undefined}
		onkeydown={onKey}
	/>
	<!-- Hover follows real mouse movement only (mousemove, not mouseenter): when the list or the
	     page around it shifts under a still cursor, the keyboard's active row must not jump. -->
	<div class="menu list" id={listId} role="listbox" aria-multiselectable={multi}>
		{#each shown as o, i (o.id)}
			<button
				type="button"
				id="{listId}-{i}"
				class="menu-item"
				class:active={i === active}
				role="option"
				aria-selected={selected.includes(o.id)}
				onmousemove={() => (active = i)}
				onclick={() => onpick(o.id)}
			>
				{#if multi}<span class="check" aria-hidden="true">{selected.includes(o.id) ? '✓' : ''}</span>{/if}
				{#if icon}{@render icon(o)}{:else if o.color}<span class="dot" style="background: {o.color}"></span>{/if}
				{#if o.badge}<span class="badge">{o.badge}</span>{/if}
				<span class="label">{o.label}</span>
				{#if o.note}<span class="hint">{o.note}</span>{:else if o.hint}<span class="hint">{o.hint}</span>{/if}
				{#if !multi && selected.includes(o.id)}<span class="hint" aria-hidden="true">✓</span>{/if}
			</button>
		{:else}
			{#if !canCreate}<p class="empty">No matches</p>{/if}
		{/each}
		{#if matches.length > shown.length}
			<p class="empty">{matches.length - shown.length} more: type to narrow the list</p>
		{/if}
		{#if canCreate && create}
			<button
				type="button"
				id="{listId}-{shown.length}"
				class="menu-item create"
				class:active={active === shown.length}
				role="option"
				aria-selected="false"
				disabled={create.busy}
				onmousemove={() => (active = shown.length)}
				onclick={runCreate}
			>
				<span class="plus" aria-hidden="true">+</span>
				<span class="label">{create.busy ? 'Creating…' : create.text(typed)}</span>
			</button>
		{/if}
	</div>
</div>

<style>
	.picker {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.search {
		width: 100%;
	}
	.list {
		max-height: 300px;
		overflow-y: auto;
	}
	.label {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.badge {
		flex: none;
		padding: 0 6px;
		border: 1px solid var(--border);
		border-radius: 999px;
		font-size: 11px;
		font-weight: 600;
		line-height: 17px;
		color: var(--text-secondary);
	}
	.check {
		width: 12px;
		color: var(--accent);
		font-weight: 700;
		flex: none;
	}
	.dot {
		width: 9px;
		height: 9px;
		border-radius: 50%;
		flex: none;
	}
	.create .plus {
		width: 12px;
		flex: none;
		color: var(--accent);
		font-weight: 700;
	}
	.empty {
		margin: 6px 8px;
		color: var(--text-muted);
		font-size: 13px;
	}
</style>
