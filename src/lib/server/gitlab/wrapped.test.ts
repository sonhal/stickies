import { describe, expect, it } from 'vitest';
import type { FieldRegistry } from '$lib/fields/types';
import { groupsToRead, mergeMrs, normalizeWrapped, validYear, type RawWrappedItem } from './wrapped';

const caps = { author: true, closedBy: true, discussions: true, awardEmoji: true, timeTracking: true, closingMrs: true, blocking: true, timeToMerge: true };
const registry = {
	projects: [{ id: 'gid://gitlab/Project/1', name: 'API', fullPath: 'g/api', url: null }],
	fields: [
		{
			key: 'native:status',
			name: 'Status',
			kind: 'status',
			ordered: true,
			editable: true,
			appliesTo: [],
			options: [
				{ id: 's-done', label: 'Done', position: 0, category: 'done' },
				{ id: 's-wont', label: "Won't do", position: 1, category: 'canceled' }
			]
		}
	]
} as unknown as Pick<FieldRegistry, 'fields' | 'projects'>;
const ctx = { year: 2026, gitlabUrl: 'https://gitlab.example.com', registry, caps };

const user = (n: number) => ({ id: `u${n}`, username: `user${n}`, name: `User ${n}`, avatarUrl: `/uploads/${n}.png` });

function raw(over: Partial<RawWrappedItem> & { widgets?: RawWrappedItem['widgets'] } = {}): RawWrappedItem {
	return {
		id: 'i1',
		title: 'Fix it',
		state: 'CLOSED',
		createdAt: '2026-02-01T10:00:00Z',
		updatedAt: '2026-03-01T10:00:00Z',
		closedAt: '2026-03-01T10:00:00Z',
		webUrl: 'https://gitlab.example.com/g/api/-/issues/1',
		reference: 'g/api#1',
		workItemType: { name: 'Issue' },
		namespace: { fullPath: 'g/api', name: 'API' },
		author: user(1),
		closedBy: user(2),
		userDiscussionsCount: 4,
		widgets: [
			{ type: 'ASSIGNEES', assignees: { nodes: [user(2)] } },
			{ type: 'LABELS', labels: { nodes: [{ id: 'l1', title: 'bug', color: '#ff0000' }] } },
			{ type: 'STATUS', status: { id: 's-done' } },
			{ type: 'AWARD_EMOJI', upvotes: 2, awardEmoji: { nodes: [{ name: 'thumbsup' }, { name: 'thumbsup' }, { name: 'tada' }] } },
			{ type: 'TIME_TRACKING', totalTimeSpent: 7200 },
			{ type: 'DEVELOPMENT', closingMergeRequestsCount: 1 },
			{ type: 'LINKED_ITEMS', blockingCount: 2 }
		],
		...over
	};
}

describe('normalizeWrapped', () => {
	it('slims an item and keeps the people, labels and projects it names', () => {
		const out = normalizeWrapped([raw()], null, ctx);
		expect(out.items[0]).toMatchObject({
			id: 'i1',
			ref: 'g/api#1',
			isEpic: false,
			outcome: 'done',
			projectId: 'gid://gitlab/Project/1',
			assignees: ['u2'],
			labels: ['l1'],
			author: 'u1',
			closedBy: 'u2',
			discussions: 4,
			upvotes: 2,
			emoji: ['thumbsup', 'thumbsup', 'tada'],
			timeSpent: 7200,
			closingMrs: 1,
			blocking: 2
		});
		expect(out.people.map((p) => p.avatarUrl)).toEqual(['https://gitlab.example.com/uploads/2.png', 'https://gitlab.example.com/uploads/1.png']);
		expect(out.projects).toEqual([{ id: 'gid://gitlab/Project/1', name: 'API' }]);
		expect(out.mergeRequests).toBeNull();
	});

	it("the item's own status category wins (statuses of groups the board doesn't load)", () => {
		const out = normalizeWrapped([raw({ widgets: [{ type: 'STATUS', status: { id: 'other-group-status', category: 'CANCELED' } }] })], null, ctx);
		expect(out.items[0].outcome).toBe('canceled');
	});

	it('a canceled status is canceled; a closed item without a status is done', () => {
		const out = normalizeWrapped(
			[raw({ id: 'a', widgets: [{ type: 'STATUS', status: { id: 's-wont' } }] }), raw({ id: 'b', widgets: [] })],
			null,
			ctx
		);
		expect(out.items.map((i) => i.outcome)).toEqual(['canceled', 'done']);
	});

	it('drops items closed before the year, keeps open ones and resolves the epic through a parent issue', () => {
		const epic = { id: 'e1', title: 'Big thing', workItemType: { name: 'Epic' } };
		const out = normalizeWrapped(
			[
				raw({ id: 'old', closedAt: '2025-06-01T00:00:00Z' }),
				raw({ id: 'issue', state: 'OPEN', closedAt: null, widgets: [{ type: 'HIERARCHY', parent: epic }] }),
				raw({ id: 'task', state: 'OPEN', closedAt: null, workItemType: { name: 'Task' }, widgets: [{ type: 'HIERARCHY', parent: { id: 'issue', title: 'x', workItemType: { name: 'Issue' } } }] })
			],
			null,
			ctx
		);
		expect(out.items.map((i) => [i.id, i.epicId, i.outcome])).toEqual([
			['issue', 'e1', null],
			['task', 'e1', null]
		]);
		expect(out.epics).toEqual([{ id: 'e1', title: 'Big thing' }]);
	});

	it('leaves out what this GitLab does not have', () => {
		const off = Object.fromEntries(Object.keys(caps).map((k) => [k, false])) as unknown as typeof caps;
		const out = normalizeWrapped([raw()], null, { ...ctx, caps: off });
		expect(out.items[0]).toMatchObject({ author: null, closedBy: null, discussions: null, upvotes: null, emoji: null, timeSpent: null, closingMrs: null, blocking: null });
	});

	it('GITLAB_LABEL_FILTER keeps only matching items and their epics', () => {
		const out = normalizeWrapped(
			[raw({ id: 'a' }), raw({ id: 'b', widgets: [] }), raw({ id: 'e1', workItemType: { name: 'Epic' }, widgets: [] })].map((r) =>
				r.id === 'a' ? { ...r, widgets: [...(r.widgets ?? []), { type: 'HIERARCHY', parent: { id: 'e1', title: 'E', workItemType: { name: 'Epic' } } }] } : r
			),
			null,
			{ ...ctx, labelFilter: 'BUG' }
		);
		expect(out.items.map((i) => i.id).sort()).toEqual(['a', 'e1']);
	});

	it('merge requests: count, time to merge and line counts', () => {
		const out = normalizeWrapped([], { first: { count: 7, totalTimeToMerge: 3600 }, nodes: [{ mergedAt: '2026-05-01T00:00:00Z', author: user(3), diffStatsSummary: { additions: 5, deletions: 2 } }, null], capped: false }, ctx);
		expect(out.mergeRequests).toEqual({
			count: 7,
			totalTimeToMerge: 3600,
			capped: false,
			items: [{ author: 'u3', mergedAt: '2026-05-01T00:00:00Z', additions: 5, deletions: 2 }]
		});
	});
});

describe('validYear', () => {
	const now = new Date('2026-12-16T12:00:00Z');
	it.each([
		['2026', 2026],
		['2019', 2019],
		['2027', null],
		['1999', null],
		['20x6', null],
		[null, null]
	])('%s → %s', (text, want) => {
		expect(validYear(text, now)).toBe(want);
	});
});

describe('more groups (WRAPPED_GROUPS)', () => {
	it('reads each group once, and not a group inside another one on the list', () => {
		expect(groupsToRead('acme/platform', ['old-team', 'acme/platform', 'acme/platform/legacy', 'old-team', 'Old-Team/sub'])).toEqual([
			'acme/platform',
			'old-team'
		]);
		expect(groupsToRead('acme/platform/new', ['acme'])).toEqual(['acme']);
	});

	it('adds up merge requests across groups', () => {
		const one = { first: { count: 3, totalTimeToMerge: 60 }, nodes: [{ mergedAt: '2026-01-01T00:00:00Z' }], capped: false };
		const two = { first: { count: 2, totalTimeToMerge: 40 }, nodes: [{ mergedAt: '2026-02-01T00:00:00Z' }], capped: true };
		expect(mergeMrs([one, null, two])).toEqual({ first: { count: 5, totalTimeToMerge: 100 }, nodes: [...one.nodes, ...two.nodes], capped: true });
		expect(mergeMrs([one, { ...two, first: { count: 2, totalTimeToMerge: null } }])?.first?.totalTimeToMerge).toBeNull();
		expect(mergeMrs([null])).toBeNull();
	});
});
