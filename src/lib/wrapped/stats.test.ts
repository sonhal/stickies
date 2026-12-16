import { describe, expect, it } from 'vitest';
import { argMax, duration, longestStreak, median, summaryText, yearStats } from './stats';
import type { WrappedData, WrappedItem } from './types';

/** Local time, so the tests read the same in every time zone */
const at = (m: number, d: number, h = 12, y = 2026) => new Date(y, m, d, h).toISOString();

let n = 0;
function item(over: Partial<WrappedItem> = {}): WrappedItem {
	n++;
	return {
		id: `w${n}`,
		ref: `g/p#${n}`,
		title: `Item ${n}`,
		url: null,
		isEpic: false,
		created: at(11, 1, 12, 2025),
		closed: null,
		outcome: null,
		projectId: 'p1',
		epicId: null,
		assignees: [],
		labels: [],
		author: null,
		closedBy: null,
		discussions: null,
		upvotes: null,
		emoji: null,
		timeSpent: null,
		closingMrs: null,
		blocking: null,
		...over
	};
}
/** The first Wednesday of month `m`, at hour `h` */
function wed(m: number, h: number) {
	const d = new Date(2026, m, 1, h);
	while (d.getDay() !== 3) d.setDate(d.getDate() + 1);
	return d.toISOString();
}
const done = (closed: string, over: Partial<WrappedItem> = {}) => item({ closed, outcome: 'done', ...over });

function data(items: WrappedItem[], over: Partial<WrappedData> = {}): WrappedData {
	return {
		year: 2026,
		groupLabel: 'Team',
		groups: ['team'],
		items,
		people: [
			{ id: 'u1', name: 'Ada', username: 'ada', avatarUrl: null },
			{ id: 'u2', name: 'Bo', username: 'bo', avatarUrl: null },
			{ id: 'u3', name: 'Cy', username: 'cy', avatarUrl: null }
		],
		labels: [
			{ id: 'l1', label: 'bug', color: '#f00' },
			{ id: 'l2', label: 'feature', color: null }
		],
		projects: [
			{ id: 'p1', name: 'API' },
			{ id: 'p2', name: 'Web' }
		],
		epics: [{ id: 'e1', title: 'Payments' }],
		mergeRequests: null,
		warnings: [],
		...over
	};
}

describe('helpers', () => {
	it('argMax ignores all-zero lists and keeps the first of a tie', () => {
		expect(argMax([0, 0])).toBeNull();
		expect(argMax([1, 3, 3])).toBe(1);
	});
	it('median', () => {
		expect(median([])).toBeNull();
		expect(median([5, 1, 3])).toBe(3);
		expect(median([1, 2, 3, 4])).toBe(2.5);
	});
	it('duration picks a readable unit', () => {
		expect(duration(4 * 60_000)).toBe('4 minutes');
		expect(duration(3 * 3_600_000)).toBe('3 hours');
		expect(duration(86_400_000)).toBe('1 day');
		expect(duration(600 * 86_400_000)).toBe('1.6 years');
	});
	it('a streak skips weekends without breaking', () => {
		// 2026-03-05 is a Thursday: Thu, Fri, (weekend), Mon, Tue = 4 working days
		const days = [5, 6, 9, 10].map((d) => new Date(2026, 2, d, 10));
		const s = longestStreak([...days, new Date(2026, 2, 12, 10)], 2026)!;
		expect(s.days).toBe(4);
		expect(s.start.getDate()).toBe(5);
		expect(s.end.getDate()).toBe(10);
	});
});

describe('yearStats', () => {
	it('counts only this year, and epics apart from work', () => {
		const s = yearStats(
			data([
				done(at(2, 3), { created: at(2, 1) }),
				done(at(2, 4)),
				item({ closed: at(5, 1), outcome: 'canceled' }),
				done(at(11, 20, 12, 2025)), // last year
				item({ created: at(4, 4) }), // opened this year, still open
				item({ isEpic: true, closed: at(6, 1), outcome: 'done' })
			])
		);
		expect(s.closed).toBe(2);
		expect(s.canceled).toBe(1);
		expect(s.epicsLanded).toHaveLength(1);
		expect(s.opened).toBe(2); // the first one and the open one; the rest were created last year
	});

	it('finds the busiest month, weekday and hour, and late-night and Friday closes', () => {
		// 2026-10-09 is a Friday
		const s = yearStats(data([done(at(9, 9, 16)), done(at(9, 9, 23)), done(at(9, 9, 16)), done(at(1, 3, 9))]));
		expect(s.busiestMonth).toBe(9);
		expect(s.topWeekday).toBe(4);
		expect(s.peakHour).toBe(16);
		expect(s.lateNight).toBe(1);
		expect(s.fridayAfternoon).toBe(3);
		expect(s.busiestDay?.count).toBe(3);
	});

	it('ranks labels, projects, epics and the lineup', () => {
		const s = yearStats(
			data([
				done(at(1, 1), { labels: ['l1'], assignees: ['u1'], epicId: 'e1' }),
				done(at(1, 2), { labels: ['l1', 'l2'], assignees: ['u1', 'u2'], projectId: 'p2', epicId: 'e1' }),
				done(at(1, 3), { labels: ['l2', 'unknown'], assignees: ['u2', 'u1'] })
			])
		);
		expect(s.topLabels.map((l) => [l.item.label, l.count])).toEqual([
			['bug', 2],
			['feature', 2]
		]);
		expect(s.topProjects[0].item.name).toBe('API');
		expect(s.epicOfYear).toMatchObject({ item: { title: 'Payments' }, count: 2, landed: false });
		expect(s.lineup.map((p) => p.item.name)).toEqual(['Ada', 'Bo']);
		const duo = s.awards.find((a) => a.key === 'duo');
		expect([duo?.person.name, duo?.partner?.name]).toEqual(['Ada', 'Bo']);
	});

	it('spreads awards: a close runner-up who has none yet gets the next one', () => {
		const s = yearStats(
			data([done(at(1, 1), { assignees: ['u1'] }), done(at(1, 2), { assignees: ['u1'] })], {
				mergeRequests: {
					count: 5,
					totalTimeToMerge: null,
					capped: false,
					items: [
						...[1, 2, 3].map((d) => ({ author: 'u1', mergedAt: at(2, d), additions: 1, deletions: 1 })),
						...[4, 5].map((d) => ({ author: 'u2', mergedAt: at(2, d), additions: 1, deletions: 1 }))
					]
				}
			})
		);
		expect(s.awards.find((a) => a.key === 'headliner')?.person.name).toBe('Ada');
		expect(s.awards.find((a) => a.key === 'merge')).toMatchObject({ person: { name: 'Bo' }, value: '2 merge requests merged' });
	});

	it('cycle times: median, fastest and longest', () => {
		const s = yearStats(
			data([
				done(at(3, 2, 12), { created: at(3, 1, 12) }), // 1 day
				done(at(3, 10, 12), { created: at(3, 1, 12) }), // 9 days
				done(new Date(2026, 3, 1, 12, 5).toISOString(), { created: at(3, 1, 12) }) // 5 minutes
			])
		);
		expect(s.medianDays).toBe(1);
		expect(duration(s.fastest!.ms)).toBe('5 minutes');
		expect(duration(s.longest!.ms)).toBe('9 days');
	});

	it('reactions, discussions and the oldest open item', () => {
		const s = yearStats(
			data([
				done(at(2, 2), { emoji: ['thumbsup', 'tada', 'tada'], upvotes: 1, discussions: 3 }),
				done(at(2, 3), { emoji: ['thumbsup', 'thumbsup'], upvotes: 2, discussions: 9 }),
				item({ created: at(3, 3, 12, 2022), emoji: [], upvotes: 0 })
			])
		);
		expect(s.reactions?.total).toBe(5);
		expect(s.reactions?.topEmoji[0]).toEqual({ item: 'thumbsup', count: 3 });
		expect(s.reactions?.mostLoved?.upvotes).toBe(2);
		expect(s.mostDiscussed?.count).toBe(9);
		expect(s.oldestOpen?.created).toBe(at(3, 3, 12, 2022));
	});

	it('leaves out what GitLab did not report', () => {
		const s = yearStats(data([done(at(2, 2))]));
		expect(s.reactions).toBeNull();
		expect(s.mostDiscussed).toBeNull();
		expect(s.hoursLogged).toBeNull();
		expect(s.closedByMr).toBeNull();
		expect(s.mergeRequests).toBeNull();
	});

	it('merge requests: only this year, with lines and the Merge Machine', () => {
		const s = yearStats(
			data([done(at(2, 2))], {
				mergeRequests: {
					count: 4,
					totalTimeToMerge: 4 * 7200,
					capped: false,
					items: [
						{ author: 'u3', mergedAt: at(1, 1), additions: 10, deletions: 300 },
						{ author: 'u3', mergedAt: at(1, 2), additions: 5, deletions: 1 },
						{ author: 'u1', mergedAt: at(1, 3), additions: 1, deletions: 1 },
						{ author: 'u1', mergedAt: at(11, 30, 12, 2025), additions: 99, deletions: 99 }
					]
				}
			})
		);
		expect(s.mergeRequests).toMatchObject({ count: 3, additions: 16, deletions: 302, avgHoursToMerge: 2 });
		expect(s.awards.find((a) => a.key === 'merge')?.person.name).toBe('Cy');
		expect(s.awards.find((a) => a.key === 'declutter')?.value).toBe('301 lines deleted');
	});

	it('personality: a team that finishes much more than it opens slays the backlog', () => {
		// Twelve closed in the first full week of January, opened last year; one new one
		const items = Array.from({ length: 12 }, (_, i) => done(at(0, 5 + (i % 5), 11), { created: at(11, 29, 12, 2025), projectId: i % 2 ? 'p1' : 'p2' }));
		items.push(item({ created: at(4, 1) }));
		expect(yearStats(data(items)).personality.key).toBe('slayer');
	});

	it('personality: steady when nothing stands out', () => {
		// One a month on a Wednesday morning, two weeks each, two projects, about as many in as out
		const items = Array.from({ length: 10 }, (_, i) =>
			done(wed(i, 11), { created: new Date(Date.parse(wed(i, 11)) - 14 * 86_400_000).toISOString(), projectId: i % 2 ? 'p1' : 'p2' })
		);
		items.push(item({ created: at(4, 2) }), item({ created: at(5, 2) }));
		expect(yearStats(data(items)).personality.key).toBe('steady');
	});

	it('summary text', () => {
		const text = summaryText(yearStats(data([done(at(2, 2), { labels: ['l1'] })])), 'Team');
		expect(text).toContain('Team — Wrapped 2026');
		expect(text).toContain('1 issue closed, 0 canceled');
		expect(text).toContain('Top label: bug');
	});
});
