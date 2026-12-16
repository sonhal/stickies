/**
 * The data behind /wrapped, the team's year in review: every open item, every item closed since
 * 1 January, and the merge requests merged in the year. Loaded with the viewer's own token (so it
 * shows only what they may see), slimmed to WrappedData, and cached per viewer and year: a year is
 * many more pages than the board's window, and the page is opened rarely.
 *
 * Like normalize.ts, this file reads GitLab's raw shapes (from the Wrapped* queries in queries.ts).
 */
import { isEpicType } from '$lib/fields/registry';
import type { FieldRegistry } from '$lib/fields/types';
import type { WrappedData, WrappedItem, WrappedMergeRequests, WrappedPerson } from '$lib/wrapped/types';
import { ConfigError, serverConfig, type ServerConfig } from '../config';
import type { Session } from '../session';
import { credentialFor, GitLabError, graphql, groupLabelFor, groupPath, viewerKey, type Credential } from './client';
import { capabilities, fetchConnection, inParallel, loadBoard } from './load';
import { avatarUrl, safeUrl, statusCategory } from './normalize';
import {
	parseWrappedCapabilities,
	WRAPPED_CAPABILITIES,
	wrappedGroupWorkItemsQuery,
	wrappedMergeRequestsQuery,
	wrappedProjectWorkItemsQuery,
	type WrappedCapabilities
} from './queries';

const DAY_MS = 86_400_000;
const CACHE_MS = 15 * 60_000;
const CAPS_MS = 3_600_000;
const MAX_ENTRIES = 50;
/** Most merged MRs read one by one (for authors and line counts); GitLab's count covers the rest */
export const MR_MAX = 3000;
const MR_PAGE = 100;
/** Fetch a little either side of the year: the browser decides "this year" in its own time zone */
const MARGIN_MS = 2 * DAY_MS;

// ---- Raw shapes ---------------------------------------------------------------------------------

interface RawUser {
	id?: string | null;
	username?: string | null;
	name?: string | null;
	avatarUrl?: string | null;
}

interface RawWidget {
	type?: string;
	assignees?: { nodes?: (RawUser | null)[] | null } | null;
	labels?: { nodes?: ({ id?: string; title?: string; color?: string | null } | null)[] | null } | null;
	parent?: { id?: string; title?: string | null; workItemType?: { name?: string } | null } | null;
	status?: { id?: string; category?: string | null } | null;
	upvotes?: number | null;
	awardEmoji?: { nodes?: ({ name?: string } | null)[] | null } | null;
	totalTimeSpent?: number | null;
	closingMergeRequestsCount?: number | null;
	blockingCount?: number | null;
}

export interface RawWrappedItem {
	id: string;
	title?: string;
	state?: string;
	createdAt: string;
	updatedAt: string;
	closedAt?: string | null;
	webUrl?: string | null;
	reference?: string;
	workItemType?: { name?: string } | null;
	namespace?: { fullPath?: string; name?: string } | null;
	author?: RawUser | null;
	closedBy?: RawUser | null;
	userDiscussionsCount?: number | null;
	widgets?: (RawWidget | null)[] | null;
}

export interface RawMergeRequests {
	count?: number | null;
	totalTimeToMerge?: number | null;
	pageInfo?: { hasNextPage?: boolean; endCursor?: string | null } | null;
	nodes?: ({ mergedAt?: string | null; author?: RawUser | null; diffStatsSummary?: { additions?: number; deletions?: number } | null } | null)[] | null;
}

// ---- Capabilities -------------------------------------------------------------------------------

const ALL_WRAPPED: WrappedCapabilities = {
	author: true,
	closedBy: true,
	discussions: true,
	awardEmoji: true,
	timeTracking: true,
	closingMrs: true,
	blocking: true,
	timeToMerge: true
};
let wcaps: { at: number; value: WrappedCapabilities } | null = null;

async function wrappedCapabilities(cfg: ServerConfig, cred: Credential): Promise<WrappedCapabilities> {
	if (wcaps && Date.now() - wcaps.at < CAPS_MS) return wcaps.value;
	try {
		const { data } = await graphql<unknown>(cfg, cred, WRAPPED_CAPABILITIES);
		wcaps = { at: Date.now(), value: parseWrappedCapabilities(data) };
	} catch (err) {
		// Introspection switched off: assume a current GitLab, as capabilities() does
		if (!(err instanceof GitLabError) || (err.status !== 422 && err.status !== 403)) throw err;
		wcaps = { at: Date.now(), value: ALL_WRAPPED };
	}
	return wcaps.value;
}

// ---- Normalizing --------------------------------------------------------------------------------

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export interface NormalizeContext {
	year: number;
	gitlabUrl: string;
	registry: Pick<FieldRegistry, 'fields' | 'projects'>;
	caps: WrappedCapabilities;
	/** GITLAB_LABEL_FILTER, as on the board */
	labelFilter?: string;
}

/** GitLab's raw items and merge requests → WrappedData (without groupLabel and warnings). */
export function normalizeWrapped(
	raw: RawWrappedItem[],
	mrs: { first: RawMergeRequests | null; nodes: NonNullable<RawMergeRequests['nodes']>; capped: boolean } | null,
	ctx: NormalizeContext
): Omit<WrappedData, 'groupLabel' | 'groups' | 'warnings'> {
	const { caps } = ctx;
	const start = Date.UTC(ctx.year, 0, 1) - MARGIN_MS;
	const people = new Map<string, WrappedPerson>();
	const labels = new Map<string, { id: string; label: string; color: string | null }>();
	const projects = new Map<string, { id: string; name: string }>();
	const epics = new Map<string, { id: string; title: string }>();
	const projectByPath = new Map(ctx.registry.projects.map((p) => [p.fullPath, p]));
	const categoryOf = new Map(
		(ctx.registry.fields.find((f) => f.key === 'native:status')?.options ?? []).map((o) => [o.id, o.category])
	);

	const person = (u: RawUser | null | undefined): string | null => {
		if (!u?.id) return null;
		if (!people.has(u.id))
			people.set(u.id, {
				id: u.id,
				name: String(u.name ?? u.username ?? 'Someone'),
				username: String(u.username ?? ''),
				avatarUrl: avatarUrl(u.avatarUrl, ctx.gitlabUrl)
			});
		return u.id;
	};

	const parentOf = new Map<string, { id: string; isEpic: boolean }>();
	const items: WrappedItem[] = [];
	const seen = new Set<string>();
	for (const r of raw) {
		if (!r?.id || seen.has(r.id)) continue;
		seen.add(r.id);
		const closed = r.state === 'CLOSED' || r.state === 'closed';
		const closedAt = closed ? (r.closedAt ?? r.updatedAt) : null;
		if (closed && Date.parse(closedAt!) < start) continue;
		const w = (type: string) => (r.widgets ?? []).find((x) => x?.type === type) ?? null;
		const hierarchy = w('HIERARCHY');
		const parent = hierarchy?.parent;
		if (parent?.id) {
			const parentIsEpic = isEpicType(String(parent.workItemType?.name ?? ''));
			parentOf.set(r.id, { id: parent.id, isEpic: parentIsEpic });
			if (parentIsEpic && parent.title) epics.set(parent.id, { id: parent.id, title: parent.title });
		}
		const isEpic = isEpicType(String(r.workItemType?.name ?? ''));
		if (isEpic && r.title) epics.set(r.id, { id: r.id, title: r.title });
		const path = r.namespace?.fullPath ?? '';
		const project = projectByPath.get(path);
		let projectId: string | null = null;
		if (!isEpic && path) {
			projectId = project?.id ?? path;
			projects.set(projectId, { id: projectId, name: project?.name ?? r.namespace?.name ?? path });
		}
		// The item's own category; else the board's statuses (an older GitLab without categories)
		const status = w('STATUS')?.status;
		const cat = statusCategory(status?.category) ?? categoryOf.get(status?.id ?? '');
		const award = w('AWARD_EMOJI');
		items.push({
			id: r.id,
			ref: String(r.reference ?? ''),
			title: String(r.title ?? ''),
			url: safeUrl(r.webUrl),
			isEpic,
			created: r.createdAt,
			closed: closedAt,
			outcome: closed ? (cat === 'canceled' ? 'canceled' : 'done') : null,
			projectId,
			epicId: null,
			assignees: (w('ASSIGNEES')?.assignees?.nodes ?? []).map(person).filter((x): x is string => !!x),
			labels: (w('LABELS')?.labels?.nodes ?? [])
				.filter((l): l is { id: string; title: string; color?: string | null } => !!l?.id && !!l.title)
				.map((l) => {
					labels.set(l.id, { id: l.id, label: l.title, color: l.color && /^#[0-9a-f]{3,8}$/i.test(l.color) ? l.color : null });
					return l.id;
				}),
			author: caps.author ? person(r.author) : null,
			closedBy: caps.closedBy ? person(r.closedBy) : null,
			discussions: caps.discussions ? num(r.userDiscussionsCount) : null,
			upvotes: caps.awardEmoji ? (num(award?.upvotes) ?? 0) : null,
			emoji: caps.awardEmoji ? (award?.awardEmoji?.nodes ?? []).map((e) => String(e?.name ?? '')).filter(Boolean) : null,
			timeSpent: caps.timeTracking ? num(w('TIME_TRACKING')?.totalTimeSpent) : null,
			closingMrs: caps.closingMrs ? num(w('DEVELOPMENT')?.closingMergeRequestsCount) : null,
			blocking: caps.blocking ? num(w('LINKED_ITEMS')?.blockingCount) : null
		});
	}

	// The nearest epic above each item: its parent, or (a task) its parent's parent
	for (const item of items) {
		const p = parentOf.get(item.id);
		if (!p) continue;
		if (p.isEpic) item.epicId = p.id;
		else {
			const gp = parentOf.get(p.id);
			if (gp?.isEpic) item.epicId = gp.id;
		}
	}

	let kept = items;
	if (ctx.labelFilter) {
		const wanted = ctx.labelFilter
			.split(',')
			.map((s) => s.trim().toLowerCase())
			.filter(Boolean);
		const match = items.filter((i) => {
			const titles = new Set(i.labels.map((id) => labels.get(id)?.label.toLowerCase()));
			return wanted.every((x) => titles.has(x));
		});
		const parents = new Set(match.map((i) => i.epicId));
		kept = items.filter((i) => match.includes(i) || parents.has(i.id));
	}

	let mergeRequests: WrappedMergeRequests | null = null;
	if (mrs) {
		mergeRequests = {
			count: num(mrs.first?.count) ?? mrs.nodes.length,
			totalTimeToMerge: num(mrs.first?.totalTimeToMerge),
			capped: mrs.capped,
			items: mrs.nodes
				.filter((m): m is NonNullable<typeof m> & { mergedAt: string } => !!m?.mergedAt)
				.map((m) => ({
					author: person(m.author),
					mergedAt: m.mergedAt,
					additions: num(m.diffStatsSummary?.additions),
					deletions: num(m.diffStatsSummary?.deletions)
				}))
		};
	}

	return {
		year: ctx.year,
		items: kept,
		people: [...people.values()],
		labels: [...labels.values()],
		projects: [...projects.values()],
		epics: [...epics.values()],
		mergeRequests
	};
}

// ---- Loading ------------------------------------------------------------------------------------

type RawMrs = { first: RawMergeRequests | null; nodes: NonNullable<RawMergeRequests['nodes']>; capped: boolean };

async function fetchMergeRequests(cfg: ServerConfig, cred: Credential, w: WrappedCapabilities, group: string, year: number): Promise<RawMrs> {
	const query = wrappedMergeRequestsQuery(w);
	const vars = {
		fullPath: group,
		mergedAfter: new Date(Date.UTC(year, 0, 1) - MARGIN_MS).toISOString(),
		mergedBefore: new Date(Date.UTC(year + 1, 0, 1) + MARGIN_MS).toISOString()
	};
	let first: RawMergeRequests | null = null;
	const nodes: NonNullable<RawMergeRequests['nodes']> = [];
	let after: string | null = null;
	for (let page = 0; page < MR_MAX / MR_PAGE; page++) {
		const res: { data: { group?: { mergeRequests?: RawMergeRequests | null } | null } } = await graphql(cfg, cred, query, {
			...vars,
			after,
			first: MR_PAGE
		});
		const conn: RawMergeRequests | null | undefined = res.data.group?.mergeRequests;
		if (!conn) break;
		first ??= conn;
		nodes.push(...(conn.nodes ?? []));
		if (!conn.pageInfo?.hasNextPage || !conn.pageInfo.endCursor) return { first, nodes, capped: false };
		after = conn.pageInfo.endCursor;
	}
	return { first, nodes, capped: !!first };
}

/** Several groups' merge requests as one: counts and times added up. */
export function mergeMrs(list: (RawMrs | null)[]): RawMrs | null {
	const got = list.filter((m): m is RawMrs => !!m?.first);
	if (!got.length) return null;
	const times = got.map((m) => m.first?.totalTimeToMerge).filter((t): t is number => typeof t === 'number');
	return {
		first: {
			count: got.reduce((n, m) => n + (m.first?.count ?? m.nodes.length), 0),
			totalTimeToMerge: times.length === got.length ? times.reduce((a, b) => a + b, 0) : null
		},
		nodes: got.flatMap((m) => m.nodes),
		capped: got.some((m) => m.capped)
	};
}

/**
 * The groups to read: GITLAB_GROUP first, then WRAPPED_GROUPS. Every group is read with its
 * subgroups, so a group inside another one on the list is dropped (it would count twice), and so
 * is a repeat.
 */
export function groupsToRead(main: string, extra: string[]): string[] {
	const all = [main, ...extra.filter((g) => g !== main)];
	const unique = all.filter((g, i) => all.indexOf(g) === i);
	return unique.filter((g) => !unique.some((o) => o !== g && g.toLowerCase().startsWith(`${o.toLowerCase()}/`)));
}

async function fetchWrapped(session: Session, baseCfg: ServerConfig, year: number): Promise<WrappedData> {
	// The board's own load gives the field registry (status categories, project names), from its cache
	const board = await loadBoard(session);
	if (board.problem && !board.stale) {
		const p = board.problem;
		if (p.kind === 'config') throw new ConfigError(p.message);
		throw new GitLabError(p.message, p.kind === 'auth' ? 401 : p.status);
	}
	const cred = credentialFor(session, baseCfg);
	const cfg: ServerConfig = { ...baseCfg, group: await groupPath(baseCfg, cred) };
	const [c, w] = await Promise.all([capabilities(cfg, cred), wrappedCapabilities(cfg, cred)]);
	const stopBefore = Date.UTC(year, 0, 1) - MARGIN_MS;
	const warnings: string[] = [];

	// WRAPPED_GROUPS: numeric ids become paths; a group this viewer can't see is left out, with a note
	const extra: string[] = [];
	for (const g of cfg.wrappedGroups) {
		try {
			extra.push(await groupPath({ ...cfg, group: g }, cred));
		} catch (err) {
			if (!(err instanceof GitLabError) || (err.status !== 404 && err.status !== 403)) throw err;
			warnings.push(`Group ${g} was left out: it doesn't exist, or you can't see it.`);
		}
	}
	const groups = groupsToRead(cfg.group, extra);

	type Result = { group: string; state: 'opened' | 'closed'; nodes: RawWrappedItem[]; capped: boolean };
	const list =
		(query: string, root: 'group' | 'project', path: string, state: 'opened' | 'closed', group: string) =>
		async (): Promise<Result> => ({
			group,
			state,
			...((await fetchConnection(cfg, cred, query, root, path, state, state === 'closed' ? stopBefore : null)) as unknown as {
				nodes: RawWrappedItem[];
				capped: boolean;
			})
		});
	const gq = wrappedGroupWorkItemsQuery(c, w);
	const tasks = groups.flatMap((g) => [list(gq, 'group', g, 'opened', g), list(gq, 'group', g, 'closed', g)]);
	if (cfg.itemsMode !== 'group') {
		// Project mode (GITLAB_GROUP only): the group list gives the epics, each project its issues and tasks
		const pq = wrappedProjectWorkItemsQuery(c, w);
		for (const p of board.registry.projects)
			tasks.push(list(pq, 'project', p.fullPath, 'opened', cfg.group), list(pq, 'project', p.fullPath, 'closed', cfg.group));
	}
	const mrP = Promise.all(
		groups.map((g) =>
			fetchMergeRequests(cfg, cred, w, g, year).catch((err) => {
				// Merge requests are a bonus: no access to repositories, or an older GitLab, leaves them out
				console.warn('[wrapped] merge requests not loaded for', g, err instanceof Error ? err.message : err);
				return null;
			})
		)
	).then(mergeMrs);
	const results = await inParallel(tasks, cfg.itemsMode === 'group' ? 2 : 3);
	const mrs = await mrP;

	// A group that gave nothing (a path GitLab doesn't know, or one this viewer can't see) only gets a note
	const empty = new Set(groups.slice(1).filter((g) => !results.some((r) => r.group === g && r.nodes.length)));
	for (const g of empty) warnings.push(`Nothing was found in group ${g}: it may be empty, or you can't see it.`);
	const data = normalizeWrapped(
		results.flatMap((r) => r.nodes),
		mrs,
		{ year, gitlabUrl: cfg.gitlabUrl, registry: board.registry, caps: w, labelFilter: cfg.labelFilter }
	);
	if (results.some((r) => r.capped && r.state === 'closed'))
		warnings.push(`Only the ${cfg.itemsMax} most recently updated closed items per group were loaded, so the earliest months may be missing some.`);
	if (data.mergeRequests?.capped)
		warnings.push(`Lines of code and merge request authors are from the ${MR_MAX} most recent merge requests per group.`);
	return { ...data, groupLabel: groupLabelFor(cfg), groups: groups.filter((g) => !empty.has(g)), warnings };
}

const cache = new Map<string, { at: number; data: WrappedData }>();
const inFlight = new Map<string, Promise<WrappedData>>();

/**
 * The team's year for this viewer. Throws GitLabError or ConfigError; the API route answers them.
 */
export async function loadWrapped(session: Session, year: number): Promise<WrappedData> {
	const cfg = serverConfig();
	const key = `${viewerKey(session)}|${year}`;
	const hit = cache.get(key);
	if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;
	let p = inFlight.get(key);
	if (!p) {
		p = fetchWrapped(session, cfg, year).finally(() => inFlight.delete(key));
		inFlight.set(key, p);
	}
	const data = await p;
	cache.delete(key);
	cache.set(key, { at: Date.now(), data });
	while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value!);
	return data;
}

/** The years /wrapped can show: from 2000 up to the current one. */
export function validYear(text: string | null | undefined, now = new Date()): number | null {
	if (!text || !/^\d{4}$/.test(text)) return null;
	const y = Number(text);
	return y >= 2000 && y <= now.getUTCFullYear() ? y : null;
}

/** Test hook */
export function _resetWrapped() {
	cache.clear();
	inFlight.clear();
	wcaps = null;
}
