/**
 * The sticky canvas: a prioritization matrix drawn as one plane cut into bands, one row per option of
 * the y axis and one column per option of the x axis (e.g. Priority × Effort = 4 × 3 cells). Notes sit
 * in the cell of their two values, so dragging a note to another cell, or creating one there, is
 * exactly a write of those values. The 2×2 quadrants are regions of whole bands on top.
 *
 * Pure: no Svelte, no DOM. Only option axes (select, status) have bands; a matrix with a number or
 * date axis is drawn by the quadrant board instead.
 */
import type { WriteValue } from '$lib/fields/apply';
import { closedAt, closedKind } from '$lib/fields/registry';
import type { FieldDef, FieldKey, FieldRegistry, OptionDef, WorkItem } from '$lib/fields/types';
import { dropWrite } from './board';
import type { AxisBand, Placed, ResolvedAxis } from './matrix';
import { isGroup, type FieldRef, type FilterGroup, type FilterRule, type QuadrantKey } from './types';

export interface QuadrantRegion {
	key: QuadrantKey;
	/** 0-based band indexes in screen order, end exclusive */
	rows: [number, number];
	cols: [number, number];
}

export interface CanvasGrid {
	/** x bands left → right */
	cols: AxisBand[];
	/** y bands top → bottom */
	rows: AxisBand[];
	/** Only quadrants that have bands on both axes (a one-option axis has no low half) */
	regions: QuadrantRegion[];
}

/**
 * Bands in screen order: low effort on the left and high priority on top, unless an axis is inverted.
 * null when either axis has no bands (a number or date axis, or a missing field).
 */
export function canvasGrid(x: ResolvedAxis, y: ResolvedAxis): CanvasGrid | null {
	if (!x.bands?.length || !y.bands?.length) return null;
	const cols = x.config.invert ? [...x.bands].reverse() : [...x.bands];
	const rows = y.config.invert ? [...y.bands] : [...y.bands].reverse();
	const span = (bands: AxisBand[], high: boolean): [number, number] | null => {
		const idx = bands.flatMap((b, i) => (b.high === high ? [i] : []));
		return idx.length ? [idx[0], idx[idx.length - 1] + 1] : null;
	};
	const regions: QuadrantRegion[] = [];
	for (const xh of [false, true]) {
		for (const yh of [false, true]) {
			const c = span(cols, xh);
			const r = span(rows, yh);
			if (c && r) regions.push({ key: `${xh ? 'high' : 'low'}${yh ? 'High' : 'Low'}` as QuadrantKey, rows: r, cols: c });
		}
	}
	return { cols, rows, regions };
}

export const cellKey = (xBand: string, yBand: string) => `${xBand}\u0000${yBand}`;

/** Placed items by cell, in the order given (the matrix's: most important, then oldest). */
export function groupByCell(placed: Placed[], x: ResolvedAxis, y: ResolvedAxis): Map<string, Placed[]> {
	const out = new Map<string, Placed[]>();
	for (const p of placed) {
		const xb = x.bandOf(p.item);
		const yb = y.bandOf(p.item);
		if (xb === null || yb === null) continue;
		const k = cellKey(xb, yb);
		const list = out.get(k);
		if (list) list.push(p);
		else out.set(k, [p]);
	}
	return out;
}

export type MoveWrites = { writes: { key: FieldKey; value: WriteValue }[] } | { error: string };

/**
 * The field writes that put an item in another cell: one per axis whose band changes, none when it is
 * dropped where it was. Multi-select axes swap the option the note was shown by for the new one.
 */
export function moveWrites(item: WorkItem, x: ResolvedAxis, y: ResolvedAxis, to: { x: string; y: string }): MoveWrites {
	const writes: { key: FieldKey; value: WriteValue }[] = [];
	for (const [axis, target] of [
		[x, to.x],
		[y, to.y]
	] as const) {
		const from = axis.bandOf(item);
		if (from === target) continue;
		if (!axis.field) return { error: `${axis.title} is missing` };
		const w = dropWrite(item, axis.field, from, target);
		if (!w) continue;
		if ('error' in w) return { error: w.error };
		writes.push(w);
	}
	return { writes };
}

/**
 * The band next to `current` on screen: dx −1/+1 = the column to the left/right, dy −1/+1 = the row
 * above/below. null at the edge.
 */
export function neighbourBand(grid: CanvasGrid, axis: 'x' | 'y', current: string, delta: 1 | -1): string | null {
	const bands = axis === 'x' ? grid.cols : grid.rows;
	const i = bands.findIndex((b) => b.id === current);
	if (i === -1) return null;
	return bands[i + delta]?.id ?? null;
}

// ---- Parked ----------------------------------------------------------------------------------------

/** The status option called `name` (case and spaces ignored), or null if GitLab has none. */
export function statusNamed(statusField: FieldDef | null, name: string | undefined): OptionDef | null {
	if (!statusField || !name?.trim()) return null;
	const want = name.trim().toLowerCase();
	return statusField.options?.find((o) => o.label.trim().toLowerCase() === want) ?? null;
}

/**
 * The status an issue gets when it is unparked: the first "to do" status that isn't the parked one,
 * else the first triage one. null when there is neither.
 */
export function unparkStatus(statusField: FieldDef | null, parkedId: string): OptionDef | null {
	const opts = (statusField?.options ?? []).filter((o) => o.id !== parkedId);
	return opts.find((o) => o.category === 'toDo') ?? opts.find((o) => o.category === 'triage') ?? null;
}

/**
 * The status a note gets when it lands on the board from outside it: created on the canvas, unparked
 * or reopened. The board shows the work in play, so the first "in progress" status that isn't the
 * parked one; where GitLab has none, the unpark status ("to do").
 */
export function inPlayStatus(statusField: FieldDef | null, parkedId: string): OptionDef | null {
	const opts = (statusField?.options ?? []).filter((o) => o.id !== parkedId);
	return opts.find((o) => o.category === 'inProgress') ?? unparkStatus(statusField, parkedId);
}

// ---- Completed -------------------------------------------------------------------------------------

/** The status a note dropped on the Completed box gets: the first one in the "done" category. */
export function doneStatus(statusField: FieldDef | null): OptionDef | null {
	return statusField?.options?.find((o) => o.category === 'done') ?? null;
}

/**
 * The filter without its status rules, for the Completed box: the board's own filter normally hides
 * done issues ("Status is none of done, canceled"), but the box should show what the board would show
 * otherwise (same project, epic, type and other rules). Groups left empty are dropped.
 */
export function withoutStatusRules(filter: FilterGroup, isStatus: (ref: FieldRef) => boolean): FilterGroup {
	const rules = filter.rules.flatMap((r): (FilterRule | FilterGroup)[] => {
		if (isGroup(r)) {
			const g = withoutStatusRules(r, isStatus);
			return g.rules.length ? [g] : [];
		}
		return isStatus(r.field) ? [] : [r];
	});
	return { ...filter, rules };
}

/** Issues completed (a "done" status, not canceled) in the last `days` days, newest first. */
export function recentlyCompleted(items: WorkItem[], reg: FieldRegistry, days: number, now: Date = new Date()): WorkItem[] {
	const since = now.getTime() - days * 86_400_000;
	return items
		.filter((i) => closedKind(reg, i) === 'done' && Date.parse(closedAt(i)) >= since)
		.sort((a, b) => Date.parse(closedAt(b)) - Date.parse(closedAt(a)));
}

/** "today", "yesterday", "3 days ago": when an item was completed, for its card. */
export function completedAgo(item: WorkItem, now: Date = new Date()): string {
	const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
	const n = Math.round((day(now) - day(new Date(closedAt(item)))) / 86_400_000);
	return n <= 0 ? 'today' : n === 1 ? 'yesterday' : `${n} days ago`;
}

// ---- In progress tally ---------------------------------------------------------------------------

/** Whole weeks between `since` and now (0 for under a week, or an unreadable date). */
export function weeksSince(since: string, now: Date = new Date()): number {
	const ms = now.getTime() - Date.parse(since);
	return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / (7 * 86_400_000)) : 0;
}

/** Tally marks for a number of weeks: groups of up to five (five = four struck through), at most `max` marks. */
export function tallyGroups(weeks: number, max = 15): { groups: number[]; more: boolean } {
	const shown = Math.max(0, Math.min(weeks, max));
	const groups: number[] = [];
	for (let left = shown; left > 0; left -= 5) groups.push(Math.min(5, left));
	return { groups, more: weeks > max };
}

/** After this many weeks a tally is fully red: half a year, well past the marks' cap, so older still reads redder. */
export const TALLY_RED_WEEKS = 26;

/**
 * How red a tally is after `weeks` weeks, 0–1. On a log curve: the first weeks move it most (1 week 0,
 * 2 weeks ~0.2, 4 ~0.4, 8 ~0.65, 15 ~0.85), and it keeps creeping up past the 15-mark cap to 26 weeks.
 */
export const tallyHeat = (weeks: number) => (weeks <= 1 ? 0 : Math.min(1, Math.log(weeks) / Math.log(TALLY_RED_WEEKS)));
