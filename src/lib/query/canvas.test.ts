import { describe, expect, it } from 'vitest';
import { registry, selectField, item, opt } from '$lib/testing/factory';
import { placeItems, resolveAxis } from './matrix';
import {
	canvasGrid,
	cellKey,
	completedAgo,
	doneStatus,
	groupByCell,
	moveWrites,
	neighbourBand,
	recentlyCompleted,
	statusNamed,
	tallyGroups,
	tallyHeat,
	inPlayStatus,
	unparkStatus,
	weeksSince,
	withoutStatusRules
} from './canvas';
import type { FilterGroup } from './types';
import type { AxisConfig } from './types';
import type { FieldDef } from '$lib/fields/types';

// GitLab's order is the ranking: first option = highest (the default rank direction)
const priority = selectField('custom:p', 'Priority', ['Critical', 'High', 'Medium', 'Low']);
const effort = selectField('custom:e', 'Effort', ['Large', 'Medium', 'Small']);
const id = (f: FieldDef, label: string) => f.options!.find((o) => o.label === label)!.id;

function axes(xc: Partial<AxisConfig> = {}, yc: Partial<AxisConfig> = {}, fields: FieldDef[] = [priority, effort]) {
	const ctx = { reg: registry(fields), fieldSettings: [], defaultDirection: 'firstHighest' as const };
	return {
		x: resolveAxis({ field: { name: 'Effort' }, ...xc }, ctx, []),
		y: resolveAxis({ field: { name: 'Priority' }, ...yc }, ctx, [])
	};
}

const note = (p: string, e: string, extra = {}) =>
	item({ 'custom:p': opt(id(priority, p)), 'custom:e': opt(id(effort, e)) }, extra);

describe('axis bands', () => {
	it('lists one band per option, lowest first, with the half each is in', () => {
		const { x, y } = axes();
		expect(y.bands!.map((b) => [b.label, b.high])).toEqual([
			['Low', false],
			['Medium', false],
			['High', true],
			['Critical', true]
		]);
		// odd middle goes high, like the quadrants
		expect(x.bands!.map((b) => [b.label, b.high])).toEqual([
			['Small', false],
			['Medium', true],
			['Large', true]
		]);
	});

	it('knows which band an item is in', () => {
		const { x, y } = axes();
		const it = note('High', 'Small');
		expect(y.bandOf(it)).toBe(id(priority, 'High'));
		expect(x.bandOf(it)).toBe(id(effort, 'Small'));
		expect(y.bandOf(item({}))).toBeNull();
	});

	it('has no bands for number and date axes', () => {
		const ctx = { reg: registry([]), fieldSettings: [], defaultDirection: 'firstHighest' as const };
		expect(resolveAxis({ field: { field: 'native:weight' } }, ctx, []).bands).toBeNull();
		expect(resolveAxis({ field: { field: 'native:dueDate' } }, ctx, []).bands).toBeNull();
	});
});

describe('canvasGrid', () => {
	it('puts small effort on the left and high priority on top', () => {
		const { x, y } = axes();
		const g = canvasGrid(x, y)!;
		expect(g.cols.map((b) => b.label)).toEqual(['Small', 'Medium', 'Large']);
		expect(g.rows.map((b) => b.label)).toEqual(['Critical', 'High', 'Medium', 'Low']);
	});

	it('makes each quadrant a region of whole bands', () => {
		const { x, y } = axes();
		const regions = Object.fromEntries(canvasGrid(x, y)!.regions.map((r) => [r.key, [r.rows, r.cols]]));
		expect(regions).toEqual({
			lowHigh: [[0, 2], [0, 1]], // quick wins: Critical–High × Small
			highHigh: [[0, 2], [1, 3]],
			lowLow: [[2, 4], [0, 1]],
			highLow: [[2, 4], [1, 3]]
		});
	});

	it('splits four efforts two and two: Small–Medium small, Large–X-Large large', () => {
		const four = selectField('custom:e', 'Effort', ['X-Large', 'Large', 'Medium', 'Small']);
		const { x, y } = axes({}, {}, [priority, four]);
		const g = canvasGrid(x, y)!;
		expect(g.cols.map((b) => [b.label, b.high])).toEqual([
			['Small', false],
			['Medium', false],
			['Large', true],
			['X-Large', true]
		]);
		expect(g.regions.find((r) => r.key === 'lowHigh')!.cols).toEqual([0, 2]);
		expect(g.regions.find((r) => r.key === 'highHigh')!.cols).toEqual([2, 4]);
	});

	it('flips inverted axes', () => {
		const { x, y } = axes({ invert: true }, { invert: true });
		const g = canvasGrid(x, y)!;
		expect(g.cols.map((b) => b.label)).toEqual(['Large', 'Medium', 'Small']);
		expect(g.rows.map((b) => b.label)).toEqual(['Low', 'Medium', 'High', 'Critical']);
		expect(g.regions.find((r) => r.key === 'lowHigh')).toEqual({ key: 'lowHigh', rows: [2, 4], cols: [2, 3] });
	});

	it('leaves out quadrants an axis has no half for', () => {
		const one = selectField('custom:e', 'Effort', ['Only']);
		const { x, y } = axes({}, {}, [priority, one]);
		expect(canvasGrid(x, y)!.regions.map((r) => r.key).sort()).toEqual(['highHigh', 'highLow']);
	});

	it('is null when an axis has no bands', () => {
		const { y } = axes();
		const ctx = { reg: registry([]), fieldSettings: [], defaultDirection: 'firstHighest' as const };
		expect(canvasGrid(resolveAxis({ field: { field: 'native:weight' } }, ctx, []), y)).toBeNull();
		expect(canvasGrid(resolveAxis({ field: { name: 'Gone' } }, ctx, []), y)).toBeNull();
	});
});

describe('groupByCell', () => {
	it('puts each placed item in the cell of its two values, keeping order', () => {
		const { x, y } = axes();
		const a = note('High', 'Small', { iid: 1 });
		const b = note('High', 'Small', { iid: 2 });
		const c = note('Low', 'Large', { iid: 3 });
		const cells = groupByCell(placeItems([a, b, c], x, y).placed, x, y);
		expect(cells.get(cellKey(id(effort, 'Small'), id(priority, 'High')))!.map((p) => p.item.iid)).toEqual([1, 2]);
		expect(cells.get(cellKey(id(effort, 'Large'), id(priority, 'Low')))!.map((p) => p.item.iid)).toEqual([3]);
		expect(cells.size).toBe(2);
	});
});

describe('moveWrites', () => {
	it('writes only the axes whose band changes', () => {
		const { x, y } = axes();
		const it = note('Low', 'Large');
		expect(moveWrites(it, x, y, { x: id(effort, 'Small'), y: id(priority, 'Critical') })).toEqual({
			writes: [
				{ key: 'custom:e', value: id(effort, 'Small') },
				{ key: 'custom:p', value: id(priority, 'Critical') }
			]
		});
		expect(moveWrites(it, x, y, { x: id(effort, 'Large'), y: id(priority, 'High') })).toEqual({
			writes: [{ key: 'custom:p', value: id(priority, 'High') }]
		});
		expect(moveWrites(it, x, y, { x: id(effort, 'Large'), y: id(priority, 'Low') })).toEqual({ writes: [] });
	});

	it('refuses a field that cannot be edited', () => {
		const locked = selectField('custom:p', 'Priority', ['Critical', 'High', 'Medium', 'Low'], { editable: false });
		const { x, y } = axes({}, {}, [locked, effort]);
		const res = moveWrites(note('Low', 'Large'), x, y, { x: id(effort, 'Large'), y: id(priority, 'High') });
		expect(res).toEqual({ error: "Priority can't be changed from the board" });
	});

	it('swaps the shown option on a multi-select axis, keeping the others', () => {
		const tags = selectField('custom:t', 'Priority', ['Critical', 'High', 'Medium', 'Low'], { kind: 'multiSelect' });
		const { x, y } = axes({}, {}, [tags, effort]);
		const t = (l: string) => tags.options!.find((o) => o.label === l)!.id;
		const it = item({ 'custom:t': { kind: 'options', ids: [t('Low'), t('High')] }, 'custom:e': opt(id(effort, 'Small')) });
		// shown by its highest option (High); dropped on Critical
		expect(moveWrites(it, x, y, { x: id(effort, 'Small'), y: t('Critical') })).toEqual({
			writes: [{ key: 'custom:t', value: [t('Low'), t('Critical')] }]
		});
	});
});

describe('neighbourBand', () => {
	it('steps one band on screen and stops at the edges', () => {
		const { x, y } = axes();
		const g = canvasGrid(x, y)!;
		expect(neighbourBand(g, 'x', id(effort, 'Small'), 1)).toBe(id(effort, 'Medium'));
		expect(neighbourBand(g, 'x', id(effort, 'Small'), -1)).toBeNull();
		// down the screen = lower priority
		expect(neighbourBand(g, 'y', id(priority, 'Critical'), 1)).toBe(id(priority, 'High'));
		expect(neighbourBand(g, 'y', id(priority, 'Critical'), -1)).toBeNull();
		expect(neighbourBand(g, 'y', 'unknown', 1)).toBeNull();
	});
});

describe('parked status', () => {
	const status: FieldDef = {
		key: 'native:status',
		name: 'Status',
		kind: 'status',
		ordered: true,
		editable: true,
		appliesTo: [],
		options: [
			{ id: 's-triage', label: 'Needs triage', position: 0, category: 'triage' },
			{ id: 's-parked', label: 'parked', position: 1, category: 'toDo' },
			{ id: 's-todo', label: 'To do', position: 2, category: 'toDo' },
			{ id: 's-wont', label: "Won't do", position: 3, category: 'canceled' }
		]
	};

	it('finds the status by name, case and spaces ignored', () => {
		expect(statusNamed(status, 'Parked')?.id).toBe('s-parked');
		expect(statusNamed(status, ' PARKED ')?.id).toBe('s-parked');
		expect(statusNamed(status, 'On hold')).toBeNull();
		expect(statusNamed(status, undefined)).toBeNull();
		expect(statusNamed(null, 'Parked')).toBeNull();
	});

	it('unparks to the first other "to do" status, else triage', () => {
		expect(unparkStatus(status, 's-parked')?.id).toBe('s-todo');
		const onlyTriage = { ...status, options: status.options!.filter((o) => o.id !== 's-todo') };
		expect(unparkStatus(onlyTriage, 's-parked')?.id).toBe('s-triage');
		const none = { ...status, options: status.options!.filter((o) => o.category === 'canceled' || o.id === 's-parked') };
		expect(unparkStatus(none, 's-parked')).toBeNull();
	});

	it('lands notes on the board in the first "in progress" status, else the unpark one', () => {
		const withDoing = {
			...status,
			options: [...status.options!, { id: 's-doing', label: 'Doing', position: 4, category: 'inProgress' as const }]
		};
		expect(inPlayStatus(withDoing, 's-parked')?.id).toBe('s-doing');
		expect(inPlayStatus(status, 's-parked')?.id).toBe('s-todo');
		expect(inPlayStatus(null, '')).toBeNull();
	});
});

describe('completed', () => {
	const status: FieldDef = {
		key: 'native:status',
		name: 'Status',
		kind: 'status',
		ordered: true,
		editable: true,
		appliesTo: [],
		options: [
			{ id: 's-todo', label: 'To do', position: 0, category: 'toDo' },
			{ id: 's-done', label: 'Done', position: 1, category: 'done' },
			{ id: 's-wont', label: "Won't do", position: 2, category: 'canceled' }
		]
	};
	const reg = registry([status]);
	const now = new Date('2026-12-09T12:00:00Z');
	const closed = (st: string, daysAgo: number, iid: number) =>
		item({ 'native:status': opt(st) }, { iid, state: 'closed', closedAt: new Date(now.getTime() - daysAgo * 86_400_000).toISOString() });

	it('lists done (not canceled) issues of the last N days, newest first', () => {
		const items = [closed('s-done', 3, 1), closed('s-done', 0.2, 2), closed('s-nope', 1, 3), closed('s-done', 8, 4), item({ 'native:status': opt('s-todo') }, { iid: 5 })];
		expect(recentlyCompleted(items, reg, 7, now).map((i) => i.iid)).toEqual([2, 1]);
	});

	it('says when, in days', () => {
		expect(completedAgo(closed('s-done', 0.1, 1), now)).toBe('today');
		expect(completedAgo(closed('s-done', 1, 1), now)).toBe('yesterday');
		expect(completedAgo(closed('s-done', 4, 1), now)).toBe('4 days ago');
	});

	it('completes with the first done status', () => {
		expect(doneStatus(status)?.id).toBe('s-done');
		expect(doneStatus({ ...status, options: status.options!.filter((o) => o.category !== 'done') })).toBeNull();
	});

	it('drops status rules from the filter, keeping the rest', () => {
		const isStatus = (r: { field?: string }) => r.field === 'native:status';
		const f: FilterGroup = {
			op: 'and',
			rules: [
				{ field: { field: 'native:type' }, cmp: 'noneOf', value: ['Epic'] },
				{ field: { field: 'native:status' }, cmp: 'noneOf', value: ['category:done'] },
				{ op: 'or', rules: [{ field: { field: 'native:status' }, cmp: 'anyOf', value: ['x'] }] },
				{ op: 'or', rules: [{ field: { name: 'Priority' }, cmp: 'anyOf', value: ['High'] }, { field: { field: 'native:status' }, cmp: 'anyOf', value: ['y'] }] }
			]
		};
		expect(withoutStatusRules(f, isStatus)).toEqual({
			op: 'and',
			rules: [
				{ field: { field: 'native:type' }, cmp: 'noneOf', value: ['Epic'] },
				{ op: 'or', rules: [{ field: { name: 'Priority' }, cmp: 'anyOf', value: ['High'] }] }
			]
		});
	});
});

describe('in progress tally', () => {
	const now = new Date('2026-12-09T12:00:00Z');
	const ago = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString();
	it('counts whole weeks', () => {
		expect(weeksSince(ago(6.9), now)).toBe(0);
		expect(weeksSince(ago(7), now)).toBe(1);
		expect(weeksSince(ago(36), now)).toBe(5);
		expect(weeksSince('not a date', now)).toBe(0);
		expect(weeksSince(ago(-3), now)).toBe(0);
	});
	it('groups marks in fives and stops at the cap', () => {
		expect(tallyGroups(0)).toEqual({ groups: [], more: false });
		expect(tallyGroups(3)).toEqual({ groups: [3], more: false });
		expect(tallyGroups(5)).toEqual({ groups: [5], more: false });
		expect(tallyGroups(7)).toEqual({ groups: [5, 2], more: false });
		expect(tallyGroups(15)).toEqual({ groups: [5, 5, 5], more: false });
		expect(tallyGroups(22)).toEqual({ groups: [5, 5, 5], more: true });
	});
	it('gets redder with age, also past the marks cap, until half a year', () => {
		expect(tallyHeat(1)).toBe(0);
		const h = [2, 4, 8, 15, 20, 25].map(tallyHeat);
		h.reduce((a, b) => (expect(b).toBeGreaterThan(a), b));
		expect(tallyHeat(15)).toBeLessThan(0.9);
		expect(tallyHeat(26)).toBe(1);
		expect(tallyHeat(60)).toBe(1);
	});
});
