<script lang="ts">
	/**
	 * Label management: the labels of the board's group, or of one of its projects, with create,
	 * edit (name, colour, description) and delete. Everything goes to GitLab with your own token
	 * (src/lib/server/write/labels.ts), so GitLab decides what you may change. After each change the
	 * board reloads from GitLab, so pickers, chips and filters show it at once.
	 */
	import { untrack } from 'svelte';
	import { getUi } from '$lib/client/ui.svelte';
	import { createLabel, deleteLabel, listLabels, updateLabel } from '$lib/client/labels';
	import { presetColorFor, type LabelNamespace, type LabelNamespaceKey, type ManagedLabel } from '$lib/labels';
	import ConfirmDialog from '$lib/components/ConfirmDialog.svelte';
	import LabelForm from '$lib/components/LabelForm.svelte';

	const ui = getUi();

	let namespace = $state<LabelNamespaceKey>('group');
	let namespaces = $state<LabelNamespace[]>([]);
	let labels = $state<ManagedLabel[]>([]);
	let capped = $state(false);
	let loading = $state(true);
	let loadError = $state<string | null>(null);
	let q = $state('');
	/** 'new', a label id being edited, or null */
	let editing = $state<'new' | number | null>(null);
	let busy = $state(false);
	let confirmDelete = $state<ManagedLabel | null>(null);

	const current = $derived(namespaces.find((n) => n.key === namespace) ?? null);
	const shown = $derived(
		q.trim() ? labels.filter((l) => `${l.name} ${l.description}`.toLowerCase().includes(q.trim().toLowerCase())) : labels
	);
	const groupNs = $derived(namespaces.find((n) => n.kind === 'group'));
	const projectNs = $derived(namespaces.filter((n) => n.kind === 'project'));

	let seq = 0;
	async function load(ns: LabelNamespaceKey) {
		const mine = ++seq;
		loading = true;
		loadError = null;
		const r = await listLabels(ns);
		if (mine !== seq) return; // another group or project was picked meanwhile
		loading = false;
		if (!r.ok) {
			loadError = r.error;
			labels = [];
			return;
		}
		namespaces = r.namespaces;
		labels = r.labels;
		capped = r.capped;
	}

	$effect(() => {
		const ns = namespace;
		if (!ui.canManageLabels) return;
		untrack(() => {
			editing = null;
			load(ns);
		});
	});

	const byName = (a: ManagedLabel, b: ManagedLabel) => a.name.localeCompare(b.name);

	async function save(values: { name: string; color: string; description: string }) {
		if (busy || editing === null) return;
		busy = true;
		const target = editing;
		const before = target === 'new' ? null : labels.find((l) => l.id === target);
		const r =
			target === 'new'
				? await createLabel({ namespace, ...values, description: values.description || undefined })
				: await updateLabel({
						namespace,
						labelId: target,
						...(values.name !== before?.name ? { name: values.name } : {}),
						...(values.color !== before?.color.toLowerCase() ? { color: values.color } : {}),
						...(values.description !== before?.description ? { description: values.description } : {})
					});
		busy = false;
		if (!r.ok) {
			ui.toast(r.error, 'error');
			return;
		}
		labels = (target === 'new' ? [...labels, r.label] : labels.map((l) => (l.id === target ? { ...r.label, openIssues: l.openIssues } : l))).sort(byName);
		editing = null;
		ui.toast(target === 'new' ? `Created label “${r.label.name}”` : `Saved label “${r.label.name}”`);
		ui.refresh(true);
	}

	async function remove() {
		const l = confirmDelete;
		if (!l || busy) return;
		busy = true;
		const r = await deleteLabel({ namespace, labelId: l.id });
		busy = false;
		confirmDelete = null;
		if (!r.ok) {
			ui.toast(r.error, 'error');
			return;
		}
		labels = labels.filter((x) => x.id !== l.id);
		ui.toast(`Deleted label “${l.name}”`);
		ui.refresh(true);
	}

	const deleteNote = (l: ManagedLabel) =>
		l.openIssues === null
			? null
			: l.openIssues === 0
				? 'No open issues have this label.'
				: `${l.openIssues} open ${l.openIssues === 1 ? 'issue has' : 'issues have'} this label.`;
</script>

<svelte:head><title>Labels</title></svelte:head>

<div class="page">
	<header>
		<h1>Labels {#if !loading && !loadError}<span class="n">{labels.length}</span>{/if}</h1>
		{#if ui.canManageLabels && !loadError}
			<button type="button" class="btn primary" onclick={() => (editing = 'new')} disabled={loading || editing === 'new'}>
				<span aria-hidden="true">+</span> New label
			</button>
		{/if}
	</header>

	{#if !ui.canManageLabels}
		<section class="notice">Labels can only be managed when you are signed in with your own GitLab account.</section>
	{:else}
		<div class="bar">
			<label class="where">
				<span class="visually-hidden">Group or project</span>
				<select class="input" bind:value={namespace} disabled={!namespaces.length}>
					{#if !namespaces.length}<option value="group">Group</option>{/if}
					{#if groupNs}
						<optgroup label="Group">
							<option value={groupNs.key}>{groupNs.fullPath}</option>
						</optgroup>
					{/if}
					{#if projectNs.length}
						<optgroup label="Projects">
							{#each projectNs as p (p.key)}<option value={p.key}>{p.name} · {p.fullPath}</option>{/each}
						</optgroup>
					{/if}
				</select>
			</label>
			<input class="input search" type="search" bind:value={q} placeholder="Filter labels…" aria-label="Filter labels" />
			<button type="button" class="btn ghost small" onclick={() => load(namespace)} disabled={loading}>Reload</button>
		</div>

		{#if current}
			<p class="muted scope">
				{#if current.kind === 'group'}
					Group labels can be used on every issue and epic in <strong>{current.fullPath}</strong> and its projects.
					Labels of parent groups and subgroups are managed in GitLab.
				{:else}
					Project labels can only be used on issues in <strong>{current.fullPath}</strong>. Epics use group labels.
					Group labels this project inherits are listed under the group.
				{/if}
			</p>
		{/if}

		{#if editing === 'new'}
			<div class="new">
				<LabelForm
					initial={{ name: '', color: presetColorFor(String(Date.now())), description: '' }}
					saveLabel="Create label"
					{busy}
					onsave={save}
					oncancel={() => (editing = null)}
				/>
			</div>
		{/if}

		{#if loadError}
			<section class="notice error">
				<p>{loadError}</p>
				<button type="button" class="btn" onclick={() => load(namespace)}>Try again</button>
			</section>
		{:else if loading && !labels.length}
			<p class="muted">Loading labels…</p>
		{:else}
			{#if capped}
				<p class="notice warn">Only the first labels were loaded. Filter to find the rest, or manage them in GitLab.</p>
			{/if}
			<ul class="list" aria-busy={loading}>
				{#each shown as l (l.id)}
					<li>
						{#if editing === l.id}
							<LabelForm
								initial={{ name: l.name, color: l.color, description: l.description }}
								saveLabel="Save"
								{busy}
								onsave={save}
								oncancel={() => (editing = null)}
							/>
						{:else}
							<div class="row">
								<span class="chip" style="background: {l.color}; color: {l.textColor}" title={l.name}>{l.name}</span>
								<span class="desc">{l.description}</span>
								{#if l.openIssues !== null}<span class="count" title="Open issues with this label">{l.openIssues} open</span>{/if}
								<span class="actions">
									<button type="button" class="btn ghost small" onclick={() => (editing = l.id)} disabled={busy}>Edit</button>
									<button type="button" class="btn ghost small del" onclick={() => (confirmDelete = l)} disabled={busy}>Delete</button>
								</span>
							</div>
						{/if}
					</li>
				{:else}
					<li class="muted empty">{q.trim() ? 'No labels match.' : `No ${current?.kind ?? 'group'} labels yet.`}</li>
				{/each}
			</ul>
		{/if}
	{/if}
</div>

{#if confirmDelete}
	<ConfirmDialog
		heading="Delete label “{confirmDelete.name}”?"
		message="GitLab removes it from every issue, epic and merge request that has it. This can't be undone."
		note={deleteNote(confirmDelete)}
		confirmLabel="Delete label"
		busyLabel="Deleting…"
		{busy}
		onconfirm={remove}
		oncancel={() => (confirmDelete = null)}
	/>
{/if}

<style>
	.page {
		max-width: 920px;
		padding: 12px 20px 32px;
	}
	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 16px;
		min-height: 30px;
		margin-bottom: 8px;
	}
	h1 {
		margin: 0;
		font-size: 17px;
		letter-spacing: -0.01em;
	}
	.n {
		color: var(--text-muted);
		font-weight: 500;
		font-size: 13px;
		margin-left: 6px;
	}
	.bar {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px;
		margin-bottom: 8px;
	}
	.where select {
		max-width: 360px;
	}
	.search {
		flex: 1;
		min-width: 160px;
		max-width: 280px;
	}
	.scope {
		margin: 0 0 12px;
		font-size: 13px;
	}
	.new {
		margin-bottom: 12px;
	}
	.list {
		list-style: none;
		margin: 0;
		padding: 0;
		border-top: 1px solid var(--border);
	}
	.list > li {
		padding: 6px 0;
		border-bottom: 1px solid var(--border);
	}
	.row {
		display: flex;
		align-items: center;
		gap: 12px;
		min-height: 30px;
	}
	.chip {
		flex: none;
		max-width: 260px;
		padding: 1px 9px;
		border-radius: 999px;
		font-size: 12.5px;
		font-weight: 600;
		line-height: 20px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.desc {
		flex: 1;
		min-width: 0;
		color: var(--text-secondary);
		font-size: 13px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.count {
		flex: none;
		color: var(--text-muted);
		font-size: 12px;
	}
	.actions {
		flex: none;
		display: flex;
		gap: 4px;
	}
	.del:hover:not(:disabled) {
		color: var(--danger);
	}
	.empty {
		padding: 12px 0;
	}
	@media (max-width: 700px) {
		.desc {
			display: none;
		}
	}
</style>
