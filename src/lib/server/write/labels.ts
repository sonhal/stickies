/**
 * Label management: listing, creating, renaming / recolouring / describing, and deleting the labels
 * of the board's group and of its projects (the /labels page, and "Create label" in a label picker).
 *
 * Where: only the board's own group (GITLAB_GROUP) and the projects on the viewer's board. The
 * browser names one of those (`group`, or a project's full path); the GitLab path sent is the
 * server's own, never the browser's string. Labels of ancestor groups and subgroups are left alone:
 * changing those would reach beyond this board.
 *
 * Who: signed-in users only, with their own token, so GitLab decides (normally Planner/Reporter and
 * up may manage labels). The kiosk never manages labels, even with KIOSK_EDIT: its token is shared
 * by everyone in front of the screen. Writes go through guardWrite on the route first (same origin,
 * JSON, rate limit).
 *
 * Which label: an update or delete names a numeric label id. Before changing it, the server lists
 * that group's or project's OWN labels (no inherited ones) and checks the id is one of them, so a
 * project-page request can't touch a group label and vice versa.
 *
 * Afterwards every viewer's cached schema is marked out of date (invalidateSchemas), so the change
 * shows on everyone's next refresh instead of after SCHEMA_CACHE_SECONDS.
 *
 * GitLab's REST labels API is used because GraphQL can't update or delete a label.
 */
import { json } from '@sveltejs/kit';
import * as v from 'valibot';
import {
	LABEL_COLOR,
	LABEL_DESCRIPTION_MAX,
	checkLabelName,
	textColorOn,
	type LabelNamespace,
	type LabelNamespaceKey,
	type ManagedLabel
} from '$lib/labels';
import type { ProjectRef } from '$lib/fields/types';
import type { Session } from '../session';
import { serverConfig } from '../config';
import { credentialFor, GitLabError, groupPath, rest, type Credential } from '../gitlab/client';
import { invalidateSchemas, loadBoard } from '../gitlab/load';
import type { ServerConfig } from '../config';
import type { WriteError } from './validate';

/** Pages of 100; a namespace with more labels than this is cut (and says so) */
export const LABELS_PAGE = 100;
export const LABELS_MAX = 2000;

/** A project's full path: at least group/project. Only paths of the board's own projects are accepted. */
const PROJECT_PATH = /^[\w.-]+(?:\/[\w.-]+)+$/;

// ---- Where labels can be managed ---------------------------------------------------------------

/** The group, then the board's projects by name. Archived projects are already left out of the registry. */
export function labelNamespaces(group: string, projects: ProjectRef[]): LabelNamespace[] {
	return [
		{ key: 'group', kind: 'group', name: group.split('/').pop() || group, fullPath: group },
		...[...projects]
			.sort((a, b) => a.name.localeCompare(b.name))
			.map((p): LabelNamespace => ({ key: p.fullPath, kind: 'project', name: p.name, fullPath: p.fullPath }))
	];
}

/** /groups/<path>/labels or /projects/<path>/labels, each segment encoded as one id */
export function labelsPath(ns: LabelNamespace, labelId?: number): string {
	const base = `/${ns.kind === 'group' ? 'groups' : 'projects'}/${encodeURIComponent(ns.fullPath)}/labels`;
	return labelId === undefined ? base : `${base}/${labelId}`;
}

// ---- GitLab's answers → ManagedLabel -------------------------------------------------------------

interface RawRestLabel {
	id?: unknown;
	name?: unknown;
	color?: unknown;
	text_color?: unknown;
	description?: unknown;
	open_issues_count?: unknown;
	/** Present on project label lists: false for a label inherited from a group */
	is_project_label?: unknown;
}

/** One REST label → ManagedLabel, or null when malformed. Colours that aren't hex are replaced, never passed on. */
export function normalizeRestLabel(raw: RawRestLabel | null | undefined): ManagedLabel | null {
	if (!raw || !Number.isSafeInteger(raw.id) || (raw.id as number) <= 0 || typeof raw.name !== 'string') return null;
	const color = typeof raw.color === 'string' && LABEL_COLOR.test(raw.color) ? raw.color : '#808080';
	const text = typeof raw.text_color === 'string' && LABEL_COLOR.test(raw.text_color) ? raw.text_color : textColorOn(color);
	return {
		id: raw.id as number,
		name: raw.name.slice(0, 300),
		color,
		textColor: text,
		description: typeof raw.description === 'string' ? raw.description.slice(0, LABEL_DESCRIPTION_MAX * 2) : '',
		openIssues: Number.isSafeInteger(raw.open_issues_count) ? (raw.open_issues_count as number) : null
	};
}

/**
 * The namespace's OWN labels, every page up to LABELS_MAX, sorted by name. Inherited group labels
 * are left out (include_ancestor_groups=false, and is_project_label as a second check).
 */
export async function fetchOwnLabels(cfg: ServerConfig, cred: Credential, ns: LabelNamespace): Promise<{ labels: ManagedLabel[]; capped: boolean }> {
	const out: ManagedLabel[] = [];
	const query = (page: number) => {
		const q = new URLSearchParams({ per_page: String(LABELS_PAGE), page: String(page), with_counts: 'true', include_ancestor_groups: 'false' });
		if (ns.kind === 'group') {
			q.set('include_descendant_groups', 'false');
			q.set('only_group_labels', 'true');
		}
		return `${labelsPath(ns)}?${q}`;
	};
	let page: number | null = 1;
	let capped = false;
	for (let n = 0; page && n < Math.ceil(LABELS_MAX / LABELS_PAGE); n++) {
		const res: { data: RawRestLabel[] | null; nextPage: number | null } = await rest<RawRestLabel[]>(cfg, cred, 'GET', query(page));
		for (const raw of Array.isArray(res.data) ? res.data : []) {
			if (ns.kind === 'project' && raw?.is_project_label === false) continue;
			const l = normalizeRestLabel(raw);
			if (l) out.push(l);
		}
		page = res.nextPage;
	}
	if (page) capped = true;
	out.sort((a, b) => a.name.localeCompare(b.name));
	return { labels: out, capped };
}

// ---- Planning writes (pure; unit-tested) ---------------------------------------------------------

const Namespace = v.union([v.literal('group'), v.pipe(v.string(), v.maxLength(500), v.regex(PROJECT_PATH))]);
const LabelId = v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(Number.MAX_SAFE_INTEGER));
const Name = v.pipe(v.string(), v.maxLength(1000));
const Color = v.pipe(v.string(), v.regex(LABEL_COLOR));
const Description = v.pipe(v.string(), v.maxLength(LABEL_DESCRIPTION_MAX));

const CreateSchema = v.strictObject({ namespace: Namespace, name: Name, color: Color, description: v.optional(Description) });
const UpdateSchema = v.strictObject({
	namespace: Namespace,
	labelId: LabelId,
	name: v.optional(Name),
	color: v.optional(Color),
	description: v.optional(Description)
});
const DeleteSchema = v.strictObject({ namespace: Namespace, labelId: LabelId });

export interface LabelCreatePlan {
	ok: true;
	ns: LabelNamespace;
	body: { name: string; color: string; description?: string };
}
export interface LabelUpdatePlan {
	ok: true;
	ns: LabelNamespace;
	labelId: number;
	body: { new_name?: string; color?: string; description?: string };
}
export interface LabelDeletePlan {
	ok: true;
	ns: LabelNamespace;
	labelId: number;
}

const invalid: WriteError = { ok: false, status: 400, error: 'Invalid request' };
const elsewhere: WriteError = { ok: false, status: 404, error: 'That group or project is not on your board' };

function find(namespaces: LabelNamespace[], key: string): LabelNamespace | null {
	return namespaces.find((n) => n.key === key) ?? null;
}

/** Browser input → POST /…/labels */
export function planLabelCreate(raw: unknown, namespaces: LabelNamespace[]): LabelCreatePlan | WriteError {
	const parsed = v.safeParse(CreateSchema, raw);
	if (!parsed.success) return invalid;
	const ns = find(namespaces, parsed.output.namespace);
	if (!ns) return elsewhere;
	const name = checkLabelName(parsed.output.name);
	if (!name.ok) return { ok: false, status: 400, error: name.error };
	const description = parsed.output.description?.trim();
	return { ok: true, ns, body: { name: name.name, color: parsed.output.color, ...(description ? { description } : {}) } };
}

/** Browser input → PUT /…/labels/:id. Only the parts sent are changed; an empty description clears it. */
export function planLabelUpdate(raw: unknown, namespaces: LabelNamespace[]): LabelUpdatePlan | WriteError {
	const parsed = v.safeParse(UpdateSchema, raw);
	if (!parsed.success) return invalid;
	const p = parsed.output;
	const ns = find(namespaces, p.namespace);
	if (!ns) return elsewhere;
	const body: LabelUpdatePlan['body'] = {};
	if (p.name !== undefined) {
		const name = checkLabelName(p.name);
		if (!name.ok) return { ok: false, status: 400, error: name.error };
		body.new_name = name.name;
	}
	if (p.color !== undefined) body.color = p.color;
	if (p.description !== undefined) body.description = p.description.trim();
	if (!Object.keys(body).length) return { ok: false, status: 400, error: 'Nothing to change' };
	return { ok: true, ns, labelId: p.labelId, body };
}

/** Browser input → DELETE /…/labels/:id */
export function planLabelDelete(raw: unknown, namespaces: LabelNamespace[]): LabelDeletePlan | WriteError {
	const parsed = v.safeParse(DeleteSchema, raw);
	if (!parsed.success) return invalid;
	const ns = find(namespaces, parsed.output.namespace);
	if (!ns) return elsewhere;
	return { ok: true, ns, labelId: parsed.output.labelId };
}

// ---- Running them --------------------------------------------------------------------------------

const headers = { 'cache-control': 'private, no-store' };
export type LabelReply =
	| { ok: true; namespaces: LabelNamespace[]; namespace: LabelNamespaceKey; labels: ManagedLabel[]; capped: boolean }
	| { ok: true; label: ManagedLabel }
	| { ok: true; deleted: number }
	| { ok: false; error: string };
const answer = (body: LabelReply, status = 200) => json(body, { status, headers });

const KIOSK_REFUSED = 'Labels can only be managed when you are signed in with your own GitLab account.';

function gitlabFailure(err: GitLabError) {
	const status = [400, 401, 403, 404, 409, 422, 429].includes(err.status) ? (err.status === 409 ? 422 : err.status) : 502;
	const error = err.status === 401 ? 'GitLab no longer accepts your sign-in. Please sign in again.' : err.message;
	return answer({ ok: false, error }, status);
}

async function guarded(run: () => Promise<Response>) {
	try {
		return await run();
	} catch (err) {
		if (err instanceof GitLabError) return gitlabFailure(err);
		console.error('[labels]', err);
		return answer({ ok: false, error: 'Unexpected error while working on labels.' }, 500);
	}
}

/** The viewer's namespaces: the group's path resolved with their token, and their board's projects. */
async function namespacesFor(session: Session): Promise<{ namespaces: LabelNamespace[]; cfg: ServerConfig; cred: Credential } | { error: Response }> {
	const board = await loadBoard(session);
	if (board.problem && !board.stale) return { error: answer({ ok: false, error: board.problem.message }, 503) };
	const cfg = serverConfig();
	const cred = credentialFor(session, cfg);
	const group = await groupPath(cfg, cred);
	return { namespaces: labelNamespaces(group, board.registry.projects), cfg, cred };
}

/** GET: the namespaces, and the labels of one of them (`group` when not named). */
export async function readLabels(session: Session | null, namespace: string | null) {
	if (!session) return answer({ ok: false, error: 'Not signed in' }, 401);
	if (session.kind !== 'user') return answer({ ok: false, error: KIOSK_REFUSED }, 403);
	return guarded(async () => {
		const n = await namespacesFor(session);
		if ('error' in n) return n.error;
		const ns = find(n.namespaces, namespace ?? 'group');
		if (!ns) return answer({ ok: false, error: elsewhere.error }, 404);
		const { labels, capped } = await fetchOwnLabels(n.cfg, n.cred, ns);
		return answer({ ok: true, namespaces: n.namespaces, namespace: ns.key, labels, capped });
	});
}

/** The label must be one of the namespace's own (see the top of this file). */
async function ownLabel(cfg: ServerConfig, cred: Credential, ns: LabelNamespace, id: number): Promise<ManagedLabel | null> {
	const { labels } = await fetchOwnLabels(cfg, cred, ns);
	return labels.find((l) => l.id === id) ?? null;
}
const notHere = () => answer({ ok: false, error: 'That label is gone, or belongs to another group or project. Reload and try again.' }, 404);

function created(raw: RawRestLabel | null) {
	const label = normalizeRestLabel(raw);
	if (!label) return answer({ ok: false, error: 'GitLab returned no label.' }, 502);
	invalidateSchemas();
	return answer({ ok: true, label });
}

export async function executeLabelCreate(session: Session, body: unknown) {
	if (session.kind !== 'user') return answer({ ok: false, error: KIOSK_REFUSED }, 403);
	return guarded(async () => {
		const n = await namespacesFor(session);
		if ('error' in n) return n.error;
		const plan = planLabelCreate(body, n.namespaces);
		if (!plan.ok) return answer({ ok: false, error: plan.error }, plan.status);
		const res = await rest<RawRestLabel>(n.cfg, n.cred, 'POST', labelsPath(plan.ns), plan.body);
		return created(res.data);
	});
}

export async function executeLabelUpdate(session: Session, body: unknown) {
	if (session.kind !== 'user') return answer({ ok: false, error: KIOSK_REFUSED }, 403);
	return guarded(async () => {
		const n = await namespacesFor(session);
		if ('error' in n) return n.error;
		const plan = planLabelUpdate(body, n.namespaces);
		if (!plan.ok) return answer({ ok: false, error: plan.error }, plan.status);
		if (!(await ownLabel(n.cfg, n.cred, plan.ns, plan.labelId))) return notHere();
		const res = await rest<RawRestLabel>(n.cfg, n.cred, 'PUT', labelsPath(plan.ns, plan.labelId), plan.body);
		return created(res.data);
	});
}

export async function executeLabelDelete(session: Session, body: unknown) {
	if (session.kind !== 'user') return answer({ ok: false, error: KIOSK_REFUSED }, 403);
	return guarded(async () => {
		const n = await namespacesFor(session);
		if ('error' in n) return n.error;
		const plan = planLabelDelete(body, n.namespaces);
		if (!plan.ok) return answer({ ok: false, error: plan.error }, plan.status);
		if (!(await ownLabel(n.cfg, n.cred, plan.ns, plan.labelId))) return notHere();
		await rest(n.cfg, n.cred, 'DELETE', labelsPath(plan.ns, plan.labelId));
		invalidateSchemas();
		return answer({ ok: true, deleted: plan.labelId });
	});
}
