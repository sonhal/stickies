/**
 * The numbers behind /wrapped: what a team finished in a year, when, and how. Pure functions over
 * WrappedData, run in the browser: "Thursday" and "after 22:00" are in the viewer's own time zone.
 *
 * "Work" is issues and tasks (anything but epics). Epics count on their own slide, so finishing
 * one epic with ten issues isn't counted eleven times.
 */
import type { WrappedData, WrappedItem, WrappedPerson } from './types';

const DAY_MS = 86_400_000;

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const MONTH_NAMES = [
	'January',
	'February',
	'March',
	'April',
	'May',
	'June',
	'July',
	'August',
	'September',
	'October',
	'November',
	'December'
];
/** Monday first */
export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export interface Ranked<T> {
	item: T;
	count: number;
}

export interface Personality {
	key: string;
	name: string;
	/** One line under the name */
	blurb: string;
	/** Short traits shown as chips, the strongest first */
	traits: string[];
	/** Two CSS colors for the slide's gradient */
	colors: [string, string];
}

export interface Award {
	key: string;
	/** "Merge Machine" */
	title: string;
	person: WrappedPerson;
	/** A second person, for a duo */
	partner?: WrappedPerson;
	/** "86 merge requests merged" */
	value: string;
	/** One playful line */
	blurb: string;
}

export interface Reactions {
	/** Every emoji reaction on the year's items */
	total: number;
	topEmoji: Ranked<string>[];
	mostLoved: { item: WrappedItem; upvotes: number } | null;
}

export interface MergeStats {
	count: number;
	additions: number | null;
	deletions: number | null;
	/** Average hours from opening to merging */
	avgHoursToMerge: number | null;
	byMonth: number[];
}

export interface YearStats {
	year: number;
	/** Issues and tasks completed (done) in the year */
	closed: number;
	canceled: number;
	/** Issues and tasks created in the year */
	opened: number;
	/** closed + canceled − opened: > 0 means the backlog shrank */
	net: number;
	epicsLanded: WrappedItem[];
	/** Done per month, Jan…Dec */
	byMonth: number[];
	busiestMonth: number | null;
	/** Done per weekday, Monday first */
	byWeekday: number[];
	topWeekday: number | null;
	/** Done per hour of the day, 0–23 */
	byHour: number[];
	peakHour: number | null;
	/** Closed 22:00–04:59 */
	lateNight: number;
	/** Closed on a Saturday or Sunday */
	weekend: number;
	/** Closed on a Friday from 15:00 */
	fridayAfternoon: number;
	busiestDay: { date: Date; count: number } | null;
	/** Longest run of consecutive working days (Mon–Fri) with something closed. Weekends don't break it. */
	streak: { days: number; start: Date; end: Date } | null;
	/** Median days from created to done */
	medianDays: number | null;
	fastest: { item: WrappedItem; ms: number } | null;
	longest: { item: WrappedItem; ms: number } | null;
	/** The open item created longest ago */
	oldestOpen: WrappedItem | null;
	firstClose: WrappedItem | null;
	lastClose: WrappedItem | null;
	topLabels: Ranked<{ id: string; label: string; color: string | null }>[];
	topProjects: Ranked<{ id: string; name: string }>[];
	epicOfYear: (Ranked<{ id: string; title: string }> & { landed: boolean }) | null;
	/** Everyone with finished work, most first */
	lineup: Ranked<WrappedPerson>[];
	/** Share of done work closed by a merge request, 0–1; null when GitLab doesn't say */
	closedByMr: number | null;
	/** Hours logged with time tracking on the year's items; null when none */
	hoursLogged: number | null;
	reactions: Reactions | null;
	mostDiscussed: { item: WrappedItem; count: number } | null;
	totalDiscussions: number | null;
	mergeRequests: MergeStats | null;
	/** Individual highlights, each for something different */
	awards: Award[];
	personality: Personality;
}

const ms = (iso: string | null) => (iso ? Date.parse(iso) : NaN);
const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
/** Monday = 0 */
const weekday = (d: Date) => (d.getDay() + 6) % 7;

function rank<T extends { id: string }>(counts: Map<string, number>, byId: Map<string, T>, limit = Infinity): Ranked<T>[] {
	return [...counts]
		.filter(([id]) => byId.has(id))
		.map(([id, count]) => ({ item: byId.get(id)!, count }))
		.sort((a, b) => b.count - a.count || String(a.item.id).localeCompare(String(b.item.id)))
		.slice(0, limit);
}

function tally<T>(list: T[], keys: (t: T) => (string | null)[]): Map<string, number> {
	const m = new Map<string, number>();
	for (const t of list) for (const k of keys(t)) if (k) m.set(k, (m.get(k) ?? 0) + 1);
	return m;
}

/** Index of the largest value; null when every value is 0. Ties go to the earliest. */
export function argMax(values: number[]): number | null {
	let best: number | null = null;
	values.forEach((v, i) => {
		if (v > 0 && (best === null || v > values[best])) best = i;
	});
	return best;
}

export function median(values: number[]): number | null {
	if (!values.length) return null;
	const s = [...values].sort((a, b) => a - b);
	const mid = s.length >> 1;
	return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Longest run of working days with a close; Saturdays and Sundays are skipped, not breaks. */
export function longestStreak(dates: Date[], year: number): YearStats['streak'] {
	const days = new Set(dates.map(dayKey));
	let best: YearStats['streak'] = null;
	let run = 0;
	let start: Date | null = null;
	for (let d = new Date(year, 0, 1); d.getFullYear() === year; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
		if (weekday(d) >= 5) continue;
		if (days.has(dayKey(d))) {
			if (run === 0) start = d;
			run++;
			if (!best || run > best.days) best = { days: run, start: start!, end: d };
		} else run = 0;
	}
	return best;
}

/**
 * The team's "personality" for the year, from how it worked rather than what it worked on. Each
 * candidate scores how far past its threshold the team is; the highest wins, and the next ones
 * become traits. A team that is past none of them is steady, which is a compliment.
 */
export function personalityOf(s: Omit<YearStats, 'personality'>): Personality {
	const finished = s.closed + s.canceled;
	const total = Math.max(1, s.closed);
	const topProjectShare = s.topProjects[0] ? s.topProjects[0].count / total : 0;
	const candidates: (Omit<Personality, 'traits' | 'key'> & { key: string; score: number; trait: string })[] = [
		{
			key: 'night',
			name: 'The Night Shift',
			blurb: 'Your best work happened after dark. The coffee machine knows your name.',
			trait: 'Night owls',
			colors: ['#1b1464', '#7b2ff7'],
			score: s.lateNight / total / 0.12
		},
		{
			key: 'weekend',
			name: 'The Weekend Warriors',
			blurb: 'Saturday? Sunday? Just two more days to close issues on.',
			trait: 'Weekend warriors',
			colors: ['#ff4e50', '#f9d423'],
			score: s.weekend / total / 0.12
		},
		{
			key: 'speed',
			name: 'The Speedrunners',
			blurb: 'Open, fix, close, next. Issues barely had time to get comfortable.',
			trait: 'Fast closers',
			colors: ['#00c9a7', '#1e3cff'],
			score: s.medianDays !== null && s.closed >= 5 ? 3 / Math.max(0.25, s.medianDays) : 0
		},
		{
			key: 'marathon',
			name: 'The Marathoners',
			blurb: 'Big problems, patiently solved. You play the long game.',
			trait: 'Long game',
			colors: ['#134e5e', '#71b280'],
			score: s.medianDays !== null && s.closed >= 5 ? s.medianDays / 30 : 0
		},
		{
			key: 'slayer',
			name: 'The Backlog Slayers',
			blurb: 'You finished more than you started. The backlog is genuinely smaller than in January.',
			trait: 'Backlog shrinkers',
			colors: ['#e1306c', '#fd8d32'],
			score: s.opened > 0 && finished > 0 ? finished / s.opened / 1.15 : 0
		},
		{
			key: 'dreamer',
			name: 'The Dreamers',
			blurb: 'Ideas arrived faster than anyone could close them. A backlog full of ambition.',
			trait: 'Idea machine',
			colors: ['#a18cd1', '#fbc2eb'],
			score: finished > 0 ? s.opened / finished / 1.5 : s.opened > 0 ? 1.01 : 0
		},
		{
			key: 'editor',
			name: 'The Ruthless Editors',
			blurb: 'You know the most underrated status is Canceled. Saying no is shipping too.',
			trait: 'Says no',
			colors: ['#232526', '#ff6a00'],
			score: finished >= 5 ? s.canceled / finished / 0.2 : 0
		},
		{
			key: 'specialist',
			name: 'The Specialists',
			blurb: 'One project, total focus. You know every corner of it.',
			trait: 'Deep focus',
			colors: ['#0f2027', '#2ca5ff'],
			score: s.topProjects.length > 1 || s.closed >= 10 ? topProjectShare / 0.7 : 0
		}
	];
	const ranked = candidates.filter((c) => c.score >= 1).sort((a, b) => b.score - a.score);
	const steadyTrait = 'Steady rhythm';
	if (!ranked.length) {
		return {
			key: 'steady',
			name: 'The Steady Hands',
			blurb: 'No drama, no heroics: week after week, work got done. Every team wishes it were you.',
			traits: [steadyTrait],
			colors: ['#11998e', '#38ef7d']
		};
	}
	const [top, ...rest] = ranked;
	return { key: top.key, name: top.name, blurb: top.blurb, colors: top.colors, traits: [top.trait, ...rest.slice(0, 2).map((c) => c.trait)] };
}

/** Thousands separators: 12345 → "12,345" */
export const fmt = (n: number) => Math.round(n).toLocaleString('en-US');

const plural = (n: number, one: string, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;

/**
 * Individual highlights: each award goes to whoever leads in one thing, with a minimum so nobody
 * wins "Night Owl" for a single late close. Awards celebrate; nothing here ranks the whole team.
 */
export function awardsFor(
	data: WrappedData,
	done: WrappedItem[],
	canceled: WrappedItem[],
	touched: WrappedItem[],
	mrs: NonNullable<WrappedData['mergeRequests']>['items'],
	peopleById: Map<string, WrappedPerson>
): Award[] {
	const out: Award[] = [];
	const winners = new Set<string>();
	/**
	 * Spread the awards around: one goes to the first person who hasn't won one yet, as long as they
	 * have at least half of the leader's count (and the minimum). Otherwise the leader takes it.
	 */
	const lead = (counts: Map<string, number>, min: number) => {
		const ranked = rank(counts, peopleById).filter((r) => r.count >= min);
		if (!ranked.length) return null;
		const fresh = ranked.find((r) => !winners.has(r.item.id) && r.count >= ranked[0].count / 2);
		const pick = fresh ?? ranked[0];
		winners.add(pick.item.id);
		return pick;
	};
	const add = (key: string, title: string, counts: Map<string, number>, min: number, value: (n: number) => string, blurb: string) => {
		const top = lead(counts, min);
		if (top) out.push({ key, title, person: top.item, value: value(top.count), blurb });
	};

	add('headliner', 'The Headliner', tally(done, (i) => i.assignees), 1, (n) => plural(n, 'issue') + ' closed', 'Top of the bill, every month of the year.');

	const merged = new Map<string, number>();
	const deleted = new Map<string, number>();
	for (const m of mrs) {
		if (!m.author) continue;
		merged.set(m.author, (merged.get(m.author) ?? 0) + 1);
		if (m.deletions) deleted.set(m.author, (deleted.get(m.author) ?? 0) + m.deletions);
	}
	add('merge', 'Merge Machine', merged, 2, (n) => plural(n, 'merge request') + ' merged', 'Green pipelines, approved, merged. Repeat.');
	add('declutter', 'The Declutterer', deleted, 100, (n) => plural(n, 'line') + ' deleted', 'The best code is no code. This code sparks no joy.');

	const unblocked = new Map<string, number>();
	for (const i of done) for (const a of i.assignees) if (i.blocking) unblocked.set(a, (unblocked.get(a) ?? 0) + i.blocking);
	add('unblocker', 'The Unblocker', unblocked, 2, (n) => `Unblocked ${plural(n, 'issue')}`, 'Others were waiting. Not for long.');

	const created = data.year;
	const ideas = tally(
		touched.filter((i) => new Date(i.created).getFullYear() === created),
		(i) => [i.author]
	);
	add('ideas', 'Idea Factory', ideas, 3, (n) => plural(n, 'issue') + ' opened', 'Never met a problem they didn’t write down.');

	const loved = new Map<string, number>();
	for (const i of touched) if (i.author && i.upvotes) loved.set(i.author, (loved.get(i.author) ?? 0) + i.upvotes);
	add('crowd', 'Crowd Favourite', loved, 3, (n) => plural(n, '👍', '👍') + ' on their issues', 'When they write an issue, people react.');

	add('gardener', 'Backlog Gardener', tally(canceled, (i) => [i.closedBy]), 2, (n) => plural(n, 'issue') + ' canceled', 'Pruned what wasn’t going to happen. The backlog thanks them.');

	const late = done.filter((i) => {
		const h = new Date(ms(i.closed)).getHours();
		return h >= 22 || h < 5;
	});
	add('night', 'Night Owl', tally(late, (i) => (i.closedBy ? [i.closedBy] : i.assignees)), 2, (n) => plural(n, 'issue') + ' closed after 22:00', 'Moonlight, a terminal, and one more fix.');

	// The pair most often assigned to the same finished work
	const pairs = new Map<string, number>();
	for (const i of done) {
		const a = [...new Set(i.assignees)].sort();
		for (let x = 0; x < a.length; x++) for (let y = x + 1; y < a.length; y++) pairs.set(`${a[x]}|${a[y]}`, (pairs.get(`${a[x]}|${a[y]}`) ?? 0) + 1);
	}
	const duo = [...pairs].sort((p, q) => q[1] - p[1] || p[0].localeCompare(q[0]))[0];
	if (duo && duo[1] >= 2) {
		const [p, q] = duo[0].split('|').map((id) => peopleById.get(id));
		if (p && q)
			out.push({ key: 'duo', title: 'Dynamic Duo', person: p, partner: q, value: `${plural(duo[1], 'issue')} together`, blurb: 'Better together. Pair programming, but make it a whole year.' });
	}
	return out;
}

export function yearStats(data: WrappedData): YearStats {
	const { year } = data;
	const inYear = (iso: string | null) => {
		const t = ms(iso);
		return !Number.isNaN(t) && new Date(t).getFullYear() === year;
	};
	const work = data.items.filter((i) => !i.isEpic);
	const done = work.filter((i) => i.outcome === 'done' && inYear(i.closed)).sort((a, b) => ms(a.closed) - ms(b.closed));
	const canceled = work.filter((i) => i.outcome === 'canceled' && inYear(i.closed)).length;
	const opened = work.filter((i) => inYear(i.created)).length;
	const epicsLanded = data.items
		.filter((i) => i.isEpic && i.outcome === 'done' && inYear(i.closed))
		.sort((a, b) => ms(a.closed) - ms(b.closed));
	const closedAt = done.map((i) => new Date(ms(i.closed)));

	const byMonth = Array<number>(12).fill(0);
	const byWeekday = Array<number>(7).fill(0);
	const byHour = Array<number>(24).fill(0);
	let lateNight = 0;
	let weekend = 0;
	let fridayAfternoon = 0;
	const perDay = new Map<string, { date: Date; count: number }>();
	for (const d of closedAt) {
		byMonth[d.getMonth()]++;
		byWeekday[weekday(d)]++;
		byHour[d.getHours()]++;
		const h = d.getHours();
		if (h >= 22 || h < 5) lateNight++;
		if (weekday(d) >= 5) weekend++;
		if (weekday(d) === 4 && h >= 15) fridayAfternoon++;
		const k = dayKey(d);
		const e = perDay.get(k) ?? { date: new Date(d.getFullYear(), d.getMonth(), d.getDate()), count: 0 };
		e.count++;
		perDay.set(k, e);
	}
	let busiestDay: YearStats['busiestDay'] = null;
	for (const e of perDay.values()) if (!busiestDay || e.count > busiestDay.count) busiestDay = e;

	const cycles = done
		.map((item) => ({ item, ms: ms(item.closed) - ms(item.created) }))
		.filter((c) => Number.isFinite(c.ms) && c.ms > 0);
	const fastest = cycles.reduce<YearStats['fastest']>((b, c) => (!b || c.ms < b.ms ? c : b), null);
	const longest = cycles.reduce<YearStats['longest']>((b, c) => (!b || c.ms > b.ms ? c : b), null);
	const oldestOpen = work
		.filter((i) => !i.closed && i.outcome === null)
		.reduce<WrappedItem | null>((b, i) => (!b || ms(i.created) < ms(b.created) ? i : b), null);

	const labelsById = new Map(data.labels.map((l) => [l.id, l]));
	const projectsById = new Map(data.projects.map((p) => [p.id, p]));
	const epicsById = new Map(data.epics.map((e) => [e.id, e]));
	const peopleById = new Map(data.people.map((p) => [p.id, p]));

	const epicCounts = tally(done, (i) => [i.epicId]);
	const topEpic = rank(epicCounts, epicsById, 1)[0] ?? null;
	const landedIds = new Set(epicsLanded.map((e) => e.id));

	const topProjects = rank(tally(done, (i) => [i.projectId]), projectsById, 5);
	const base = {
		year,
		closed: done.length,
		canceled,
		opened,
		net: done.length + canceled - opened,
		epicsLanded,
		byMonth,
		busiestMonth: argMax(byMonth),
		byWeekday,
		topWeekday: argMax(byWeekday),
		byHour,
		peakHour: argMax(byHour),
		lateNight,
		weekend,
		fridayAfternoon,
		busiestDay,
		streak: longestStreak(closedAt, year),
		medianDays: median(cycles.map((c) => c.ms / DAY_MS)),
		fastest,
		longest,
		oldestOpen,
		firstClose: done[0] ?? null,
		lastClose: done[done.length - 1] ?? null,
		topLabels: rank(tally(done, (i) => i.labels), labelsById, 5),
		topProjects,
		epicOfYear: topEpic ? { ...topEpic, landed: landedIds.has(topEpic.item.id) } : null,
		lineup: rank(tally(done, (i) => i.assignees), peopleById)
	};

	// The year's items: anything finished, canceled or opened in the year
	const touched = work.filter((i) => inYear(i.created) || (i.closed && inYear(i.closed)));
	const known = <K extends keyof WrappedItem>(k: K) => touched.filter((i) => i[k] !== null);

	const withMr = done.filter((i) => i.closingMrs !== null);
	const closedByMr = withMr.length ? withMr.filter((i) => (i.closingMrs ?? 0) > 0).length / withMr.length : null;
	const logged = known('timeSpent').reduce((n, i) => n + (i.timeSpent ?? 0), 0);

	let reactions: Reactions | null = null;
	const reacted = known('emoji');
	if (reacted.length) {
		const emoji = tally(reacted, (i) => i.emoji ?? []);
		const loved = reacted.reduce<Reactions['mostLoved']>(
			(b, i) => ((i.upvotes ?? 0) > (b?.upvotes ?? 0) ? { item: i, upvotes: i.upvotes ?? 0 } : b),
			null
		);
		reactions = {
			total: [...emoji.values()].reduce((a, b) => a + b, 0),
			topEmoji: [...emoji].map(([item, count]) => ({ item, count })).sort((a, b) => b.count - a.count || a.item.localeCompare(b.item)).slice(0, 3),
			mostLoved: loved
		};
	}
	const talked = known('discussions');
	const mostDiscussed = talked.reduce<YearStats['mostDiscussed']>(
		(b, i) => ((i.discussions ?? 0) > (b?.count ?? 0) ? { item: i, count: i.discussions ?? 0 } : b),
		null
	);

	let mergeRequests: MergeStats | null = null;
	const mrsInYear = (data.mergeRequests?.items ?? []).filter((m) => inYear(m.mergedAt));
	if (data.mergeRequests) {
		const mr = data.mergeRequests;
		const sum = (k: 'additions' | 'deletions') => {
			const vals = mrsInYear.map((m) => m[k]).filter((v): v is number => v !== null);
			return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
		};
		const mrMonths = Array<number>(12).fill(0);
		for (const m of mrsInYear) mrMonths[new Date(ms(m.mergedAt)).getMonth()]++;
		// GitLab's count is for a few days either side of the year; the list is exact unless it was cut
		const count = mr.capped ? mr.count : mrsInYear.length;
		mergeRequests = {
			count,
			additions: sum('additions'),
			deletions: sum('deletions'),
			avgHoursToMerge: mr.totalTimeToMerge !== null && mr.count > 0 ? mr.totalTimeToMerge / mr.count / 3600 : null,
			byMonth: mrMonths
		};
		if (!count) mergeRequests = null;
	}

	const extras = {
		closedByMr,
		hoursLogged: logged > 0 ? logged / 3600 : null,
		reactions,
		mostDiscussed,
		totalDiscussions: talked.length ? talked.reduce((n, i) => n + (i.discussions ?? 0), 0) : null,
		mergeRequests,
		awards: awardsFor(data, done, work.filter((i) => i.outcome === 'canceled' && inYear(i.closed)), touched, mrsInYear, peopleById)
	};
	const full = { ...base, ...extras };
	return { ...full, personality: personalityOf(full) };
}

// ---- Formatting ---------------------------------------------------------------------------------

/** "4 minutes", "3 hours", "12 days", "1.5 years" */
export function duration(msValue: number): string {
	const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;
	const s = msValue / 1000;
	if (s < 60) return plural(Math.max(1, Math.round(s)), 'second');
	if (s < 3600) return plural(Math.round(s / 60), 'minute');
	if (s < 86_400) return plural(Math.round(s / 3600), 'hour');
	const days = s / 86_400;
	if (days < 548) return plural(Math.round(days), 'day');
	return `${(days / 365).toFixed(1)} years`;
}

/** "14:00" */
export const hourLabel = (h: number) => `${String(h).padStart(2, '0')}:00`;

/** A plain-text summary for pasting into chat */
export function summaryText(s: YearStats, groupLabel: string): string {
	const lines = [
		`${groupLabel} — Wrapped ${s.year}`,
		`${plural(s.closed, 'issue')} closed, ${fmt(s.canceled)} canceled, ${fmt(s.opened)} opened`,
		s.epicsLanded.length ? `${plural(s.epicsLanded.length, 'epic')} landed` : null,
		s.busiestMonth !== null ? `Busiest month: ${MONTH_NAMES[s.busiestMonth]}` : null,
		s.topWeekday !== null ? `Favourite day to ship: ${WEEKDAYS[s.topWeekday]}` : null,
		s.medianDays !== null ? `Typical issue: ${duration(s.medianDays * DAY_MS)} from open to done` : null,
		s.topLabels[0] ? `Top label: ${s.topLabels[0].item.label}` : null,
		s.streak ? `Longest streak: ${s.streak.days} working days` : null,
		s.mergeRequests ? `${plural(s.mergeRequests.count, 'merge request')} merged` : null,
		s.mergeRequests?.additions != null ? `+${fmt(s.mergeRequests.additions)} / −${fmt(s.mergeRequests.deletions ?? 0)} lines` : null,
		`Team personality: ${s.personality.name}`
	];
	return lines.filter(Boolean).join('\n');
}
