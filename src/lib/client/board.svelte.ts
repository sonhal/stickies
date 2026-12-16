/**
 * Client-side board state: the viewer's items and FieldRegistry, plus derived helpers.
 * One instance per page, shared through Svelte context.
 */
import { getContext, setContext } from 'svelte';
import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { applyWrite, currentWriteValue, type WriteField, type WriteValue } from '$lib/fields/apply';
import { EpicColors, slotVar } from '$lib/colors';
import { withEpics } from '$lib/fields/epic';
import { canParent, formatValue, isEpic, itemNoun, optionById, resolveField, statusOption } from '$lib/fields/registry';
import type { BoardData, FieldDef, FieldKey, FieldRegistry, OptionDef, WorkItem } from '$lib/fields/types';
import type { Comment, CommentThread } from '$lib/comments';
import type { RankContext } from '$lib/query/rank';
import type { ViewDefinition } from '$lib/query/types';
import { settings } from '$lib/views.config';
import { api, failText, UNREACHABLE } from './api';

/** How many changes Ctrl/Cmd+Z can take back */
const UNDO_MAX = 20;

export class BoardState {
	data = $state<BoardData>() as BoardData;
	items = $state<WorkItem[]>([]);
	/** Items with a write in flight (drawn dimmed) */
	pending = new SvelteSet<string>();
	/** In-flight writes per item: `pending` only clears when the last one finishes */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- private bookkeeping, never read by a template
	private inflight = new Map<string, number>();
	/** Latest write started per item+field, with its value (review M3: out-of-order responses) */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- private bookkeeping, never read by a template
	private latest = new Map<string, { seq: number; id: string; key: WriteField; value: WriteValue }>();
	private seq = 0;
	/** The item as GitLab last confirmed it (load, refresh or a successful write): rollback target */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- private bookkeeping, never read by a template
	private confirmed = new Map<string, WorkItem>();
	/**
	 * Changes made from this tab (saved, or still saving), oldest first, with the values that take
	 * each back. One step can hold several fields (a sticky note dragged on both axes is one move).
	 * Writing the value that is already there is not part of a step.
	 */
	private undoStack: UndoStep[] = [];

	reg: FieldRegistry = $derived(this.data.registry);
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- rebuilt by $derived, never mutated
	byId: Map<string, WorkItem> = $derived(new Map(this.items.map((i) => [i.id, i])));
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- rebuilt by $derived, never mutated
	fieldsByKey: Map<FieldKey, FieldDef> = $derived(new Map(this.reg.fields.map((f) => [f.key, f])));
	colors: EpicColors = $derived(
		new EpicColors(this.items, settings.epicColors, (id) => {
			// Only parents the server knows as epics (loaded or not): see native:epic's options
			const f = this.fieldsByKey.get('native:epic');
			return f ? (optionById(f, id)?.label ?? null) : null;
		})
	);

	/** updatedAt of each item as returned by this browser's own last write (for conflict notices) */
	ownWrites = new SvelteMap<string, string>();
	/** Set by the shell: shows a toast */
	notify: (text: string, kind?: 'info' | 'error') => void = () => {};

	constructor(data: BoardData) {
		this.setData(data);
	}

	setData(data: BoardData) {
		if (this.removed.size) data = { ...data, items: data.items.filter((i) => !this.removed.has(i.id)) };
		this.data = data;
		for (const i of data.items) if (!this.pending.has(i.id)) this.confirmed.set(i.id, i);
		// Keep optimistic values for items with a write still in flight.
		const items = this.pending.size ? data.items.map((i) => (this.pending.has(i.id) ? (this.byId.get(i.id) ?? i) : i)) : data.items;
		this.items = withEpics(items, data.registry);
	}

	private replace(item: WorkItem) {
		const i = this.items.findIndex((x) => x.id === item.id);
		const items = i === -1 ? [item, ...this.items] : this.items.map((x) => (x.id === item.id ? item : x));
		// Recompute for everyone: a new parent on an issue also moves the tasks under it.
		this.items = withEpics(items, this.reg);
	}

	/**
	 * Optimistic write: show the change at once, send { itemId, field, value } to the server,
	 * then take the server's item. On failure, roll back just this field and show a toast.
	 *
	 * Responses can arrive out of order (review M3). Each write gets a sequence number per
	 * item+field, and a response only touches the screen if its write is still the latest for that
	 * field: a slow failure can't undo a newer success, and a late success can't overwrite a newer
	 * value. Newer writes to other fields of the same item are re-applied on top of a response.
	 */
	async update(id: string, key: WriteField, value: WriteValue): Promise<boolean> {
		return this.updateMany(id, [{ key, value }]);
	}

	/**
	 * Several fields of one item at once (each its own write, sent together), undone as ONE step:
	 * Ctrl/Cmd+Z after dragging a note to another cell puts it back on both axes. True when every
	 * write was saved; a refused one is rolled back on its own and leaves the undo step.
	 */
	async updateMany(id: string, writes: { key: WriteField; value: WriteValue }[]): Promise<boolean> {
		const before = this.byId.get(id);
		if (!before) return false;
		// Remembered at once, not when GitLab answers: Ctrl+Z right after a change takes back that
		// change even while it is still saving. Fields whose save fails leave the step again.
		const changes = writes
			.map((w) => ({ key: w.key, previous: currentWriteValue(before, w.key), value: w.value }))
			.filter((c) => JSON.stringify(c.previous) !== JSON.stringify(c.value));
		const step: UndoStep | null = changes.length
			? { id, ref: before.ref, fields: changes.map(({ key, previous }) => ({ key, previous })) }
			: null;
		if (step) {
			this.undoStack.push(step);
			if (this.undoStack.length > UNDO_MAX) this.undoStack.shift();
		}
		const results = await Promise.all(writes.map((w) => this.write(id, w.key, w.value)));
		if (step) this.keepSaved(step, writes.filter((_, n) => !results[n]).map((w) => w.key));
		return results.every(Boolean);
	}

	/** Drop the fields whose save failed from an undo step, and the step itself once it is empty. */
	private keepSaved(step: UndoStep, failed: WriteField[]) {
		if (!failed.length) return;
		step.fields = step.fields.filter((f) => !failed.includes(f.key));
		if (!step.fields.length) this.undoStack = this.undoStack.filter((u) => u !== step);
	}

	/**
	 * Take back the last change that was saved from this tab (Ctrl/Cmd+Z): writes the fields'
	 * previous values. Says what happened in a toast. The undo itself is not remembered, so a second
	 * undo goes one change further back instead of redoing.
	 */
	async undo(): Promise<boolean> {
		let step = this.undoStack.pop();
		// Skip changes to items that are no longer loaded (closed long ago, moved out of the group).
		while (step && !this.byId.has(step.id)) step = this.undoStack.pop();
		if (!step) {
			this.notify('Nothing to undo');
			return false;
		}
		const results = await Promise.all(step.fields.map((f) => this.write(step.id, f.key, f.previous)));
		const ok = results.every(Boolean);
		if (ok) this.notify(`Undone: ${step.ref}`);
		// Not all saved (write() said why): keep what wasn't taken back, so undo can be tried again.
		else this.undoStack.push({ ...step, fields: step.fields.filter((_, n) => !results[n]) });
		return ok;
	}

	/** One optimistic field write (see update). Undo bookkeeping is the caller's. */
	private async write(id: string, key: WriteField, value: WriteValue): Promise<boolean> {
		const before = this.byId.get(id);
		if (!before) return false;
		const field = key === 'title' ? null : (this.fieldsByKey.get(key) ?? null);
		const slot = `${id}\u0000${key}`;
		const mySeq = ++this.seq;
		this.latest.set(slot, { seq: mySeq, id, key, value });
		if (!this.confirmed.has(id)) this.confirmed.set(id, before);
		this.replace(applyWrite(before, field, key, value));
		this.begin(id);
		const isLatest = () => this.latest.get(slot)?.seq === mySeq;
		const rollback = () => {
			if (!isLatest()) return; // a newer write to this field decides what's shown
			this.latest.delete(slot);
			const now = this.byId.get(id);
			const base = this.confirmed.get(id) ?? before;
			if (now) this.replace(applyWrite(now, field, key, currentWriteValue(base, key)));
		};
		try {
			const r = await api<{ item: WorkItem }>('/api/items/update', 'POST', { itemId: id, field: key, value });
			if (!r.ok || !r.body.item) {
				rollback();
				const why = r.ok ? "Couldn't save" : r.network ? `${UNREACHABLE} Your change was undone.` : failText(r, "Couldn't save");
				this.notify(why, 'error');
				return false;
			}
			const item = r.body.item;
			this.ownWrites.set(id, item.updatedAt);
			this.confirmed.set(id, item);
			if (isLatest()) {
				this.latest.delete(slot);
				this.replace(this.withNewerWrites(item, mySeq));
			}
			return true;
		} finally {
			this.end(id);
		}
	}

	/** Re-apply writes to this item that started after `seq` (still in flight or not yet confirmed). */
	private withNewerWrites(item: WorkItem, seq: number): WorkItem {
		let out = item;
		for (const w of this.latest.values()) {
			if (w.id !== item.id || w.seq <= seq) continue;
			out = applyWrite(out, w.key === 'title' ? null : (this.fieldsByKey.get(w.key) ?? null), w.key, w.value);
		}
		return out;
	}

	private begin(id: string) {
		this.inflight.set(id, (this.inflight.get(id) ?? 0) + 1);
		this.pending.add(id);
	}

	private end(id: string) {
		const n = (this.inflight.get(id) ?? 1) - 1;
		if (n > 0) return void this.inflight.set(id, n);
		this.inflight.delete(id);
		this.pending.delete(id);
	}

	/** The full Markdown description and its version, for the editor. */
	async loadDescription(id: string): Promise<{ ok: true; description: string; version: string; editable: boolean } | { ok: false; error: string }> {
		const r = await api<{ description: string; version: string; editable?: boolean }>(`/api/items/description?id=${encodeURIComponent(id)}`);
		if (!r.ok || typeof r.body.description !== 'string' || typeof r.body.version !== 'string') {
			return { ok: false, error: r.ok ? "Couldn't load the description" : failText(r, "Couldn't load the description") };
		}
		return { ok: true, description: r.body.description, version: r.body.version, editable: r.body.editable !== false };
	}

	/** An item's comments (GitLab notes), oldest thread first. Loaded on demand, never cached. */
	async loadComments(id: string): Promise<{ ok: true; threads: CommentThread[]; more: boolean } | { ok: false; error: string }> {
		const r = await api<{ threads: CommentThread[]; more?: boolean }>(`/api/items/comments?id=${encodeURIComponent(id)}`);
		if (!r.ok || !Array.isArray(r.body.threads)) return { ok: false, error: r.ok ? "Couldn't load the comments" : failText(r, "Couldn't load the comments") };
		return { ok: true, threads: r.body.threads, more: r.body.more === true };
	}

	/**
	 * Add a comment, or a reply to a thread. Not optimistic: the editor keeps the text until GitLab
	 * has it, so a failure never loses what was typed.
	 */
	async addComment(
		itemId: string,
		body: string,
		discussionId: string | null = null
	): Promise<{ ok: true; comment: Comment; discussionId: string } | { ok: false; error: string }> {
		const r = await api<{ comment: Comment; discussionId: string }>('/api/items/comments', 'POST', { itemId, body, discussionId });
		if (!r.ok || !r.body.comment || typeof r.body.discussionId !== 'string') {
			return { ok: false, error: r.ok ? "Couldn't save the comment" : failText(r, "Couldn't save the comment") };
		}
		return { ok: true, comment: r.body.comment, discussionId: r.body.discussionId };
	}

	/** Edit a comment's text. Not optimistic: the editor keeps the text until GitLab has it. */
	async editComment(itemId: string, noteId: string, body: string): Promise<{ ok: true; comment: Comment } | { ok: false; error: string }> {
		const r = await api<{ comment: Comment }>('/api/items/comments', 'PATCH', { itemId, noteId, body });
		if (!r.ok || !r.body.comment) return { ok: false, error: r.ok ? "Couldn't save the comment" : failText(r, "GitLab didn't take the change") };
		return { ok: true, comment: r.body.comment };
	}

	/** Delete a comment (the UI asks first). */
	async deleteComment(itemId: string, noteId: string): Promise<{ ok: true } | { ok: false; error: string }> {
		const r = await api('/api/items/comments', 'DELETE', { itemId, noteId });
		return r.ok ? { ok: true } : { ok: false, error: failText(r, "GitLab didn't take the change") };
	}

	/**
	 * Save a description. Not optimistic, unlike field edits: the editor keeps the text until GitLab
	 * has it, so a failure never loses what was typed. `baseVersion` is the version the editor
	 * started from; the server refuses (conflict) if GitLab's text changed since. Not undoable:
	 * undo restores values the board holds, and the board only holds a plain-text copy.
	 */
	async updateDescription(
		id: string,
		text: string,
		baseVersion: string
	): Promise<{ ok: true } | { ok: false; error: string; conflict: boolean }> {
		if (!this.byId.has(id)) return { ok: false, error: 'That item is no longer on the board.', conflict: false };
		const mySeq = ++this.seq;
		this.begin(id);
		try {
			const r = await api<{ item: WorkItem; conflict?: boolean }>('/api/items/update', 'POST', { itemId: id, field: 'description', value: text, baseVersion });
			if (!r.ok || !r.body.item) {
				if (!r.ok && r.network) return { ok: false, error: `${UNREACHABLE} Your text has not been saved.`, conflict: false };
				return { ok: false, error: r.ok ? "Couldn't save" : failText(r, "Couldn't save"), conflict: !r.ok && !!r.body?.conflict };
			}
			this.ownWrites.set(id, r.body.item.updatedAt);
			this.confirmed.set(id, r.body.item);
			// Field edits started meanwhile are still in flight: keep showing them on top
			this.replace(this.withNewerWrites(r.body.item, mySeq));
			return { ok: true };
		} finally {
			this.end(id);
		}
	}

	async create(input: {
		title: string;
		/** Not needed for an Epic: the server creates it in the board's group */
		projectId?: string;
		type?: string;
		parentId?: string | null;
		description?: string;
		values?: Record<string, WriteValue>;
	}): Promise<WorkItem | null> {
		const r = await api<{ item: WorkItem; warning?: string }>('/api/items/create', 'POST', input);
		if (!r.ok || !r.body.item) {
			const what = itemNoun(input.type);
			this.notify(r.ok ? `Couldn't create the ${what}` : failText(r, `Couldn't create the ${what}`), 'error');
			return null;
		}
		const item = r.body.item;
		this.ownWrites.set(item.id, item.updatedAt);
		this.replace(item);
		// Saved, but GitLab skipped some values (e.g. Priority) and setting them afterwards failed too
		if (r.body.warning) this.notify(r.body.warning, 'error');
		else this.notify(`Created ${item.ref}`);
		return item;
	}

	/**
	 * Delete an item in GitLab. Not optimistic, unlike `update`: a delete can't be taken back, so
	 * the item stays on screen (drawn as pending) until GitLab confirms, and stays put if it refuses.
	 * Not undoable either: nothing goes on the undo stack, and the item's earlier changes leave it.
	 * Only ever called after the user confirmed (ConfirmDialog).
	 */
	async remove(id: string): Promise<boolean> {
		const it = this.byId.get(id);
		if (!it) return false;
		this.begin(id);
		try {
			const r = await api('/api/items/delete', 'POST', { itemId: id });
			if (!r.ok) {
				this.notify(r.network ? `${UNREACHABLE} ${it.ref} was not deleted.` : failText(r, `Couldn't delete ${it.ref}`), 'error');
				return false;
			}
			this.forgetItem(id);
			this.onremove(id);
			this.notify(`Deleted ${it.ref}`);
			return true;
		} finally {
			this.end(id);
		}
	}

	/** Set by the shell: a deleted item must stop being selected */
	onremove: (id: string) => void = () => {};
	/** Deleted from this tab: a refresh that was already on its way must not bring them back */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- private bookkeeping, never read by a template
	private removed = new Set<string>();

	private forgetItem(id: string) {
		this.removed.add(id);
		this.undoStack = this.undoStack.filter((u) => u.id !== id);
		this.confirmed.delete(id);
		this.ownWrites.delete(id);
		for (const [slot, w] of this.latest) if (w.id === id) this.latest.delete(slot);
		// GitLab drops the parent links with the parent: its sub-items stay, without a parent. Also
		// in `confirmed`, so a failed edit on a sub-item can't roll its parent back.
		const orphan = (x: WorkItem): WorkItem => {
			const values = { ...x.values };
			delete values['native:parent'];
			return { ...x, parentId: null, values };
		};
		for (const [cid, c] of this.confirmed) if (c.parentId === id) this.confirmed.set(cid, orphan(c));
		const items = this.items.filter((x) => x.id !== id).map((x) => (x.parentId === id ? orphan(x) : x));
		// Nor is it offered as a parent or epic any more.
		const reg = this.data.registry;
		const fields = reg.fields.map((f) =>
			(f.key === 'native:parent' || f.key === 'native:epic') && f.options?.some((o) => o.id === id)
				? { ...f, options: f.options.filter((o) => o.id !== id) }
				: f
		);
		this.data = { ...this.data, items: this.data.items.filter((x) => x.id !== id), registry: { ...reg, fields } };
		this.items = withEpics(items, this.data.registry);
	}

	field(key: FieldKey): FieldDef | undefined {
		return this.fieldsByKey.get(key);
	}

	status(item: WorkItem): OptionDef | null {
		return statusOption(this.reg, item);
	}

	text(item: WorkItem, key: FieldKey): string {
		const f = this.fieldsByKey.get(key);
		return f ? formatValue(this.reg, f, item.values[key]) : '';
	}

	epicTitle(item: WorkItem): string {
		return this.colors.epic(item)?.title ?? 'No epic';
	}

	rankContext(view?: ViewDefinition): RankContext {
		return {
			reg: this.reg,
			fieldSettings: settings.fieldSettings,
			defaultDirection: settings.defaultRankDirection,
			viewDirection: view?.rankDirection
		};
	}

	resolve(ref: Parameters<typeof resolveField>[1]) {
		return resolveField(this.reg, ref);
	}

	/**
	 * Items that an item of `childType` may sit under, following GitLab's hierarchy (Epic → Epic |
	 * Issue, Issue → Task, as GitLab reports it): a task's parent is an issue, an issue's an epic.
	 * `keep` (the current parent) stays in the list even when it isn't loaded, so it can be shown.
	 * The likeliest parents come first, so a long list is usable before anything is typed: open
	 * ones in `projectId` (the child's project), then other open ones, then closed ones; A–Z within.
	 */
	parentChoices(childType: string, keep?: string | null, projectId?: string | null): OptionDef[] {
		const tier = (i: WorkItem) => (i.state === 'closed' ? 2 : projectId && i.projectId === projectId ? 0 : 1);
		const out: OptionDef[] = this.items
			.filter((i) => canParent(this.reg, i.type, childType))
			.map((i) => ({ i, t: tier(i) }))
			.sort((a, b) => a.t - b.t || a.i.title.localeCompare(b.i.title))
			.map(({ i }, n) => ({ id: i.id, label: i.title, hint: i.state === 'closed' ? `${i.ref} · closed` : i.ref, position: n }));
		if (keep && !out.some((o) => o.id === keep)) {
			const f = this.fieldsByKey.get('native:parent');
			const o = f ? optionById(f, keep) : undefined;
			if (o) out.push({ ...o, position: out.length });
		}
		return out;
	}

	/**
	 * parentChoices for a picker: epics carry an "Epic" tag and their color (as in the sidebar), so
	 * they stand out among issues and can be found by typing "epic".
	 */
	parentPicks(childType: string, keep?: string | null, projectId?: string | null): ParentPick[] {
		return this.parentChoices(childType, keep, projectId).map((o) => {
			const i = this.byId.get(o.id);
			const epic = !!i && isEpic(i);
			return { id: o.id, label: o.label, hint: o.hint, ...(epic && { badge: i.type, color: slotVar(this.colors.slotFor(i)) }) };
		});
	}
}

/** One undo step: an item's fields, with the values that take them back */
interface UndoStep {
	id: string;
	ref: string;
	fields: { key: WriteField; previous: WriteValue }[];
}

/** One parent in a picker (the shape of OptionPicker's PickOption) */
export interface ParentPick {
	id: string;
	label: string;
	hint?: string;
	badge?: string;
	/** A CSS color: the epic's swatch */
	color?: string;
}

const KEY = Symbol('board');
export const setBoard = (b: BoardState) => setContext(KEY, b);
export const getBoard = () => getContext<BoardState>(KEY);
