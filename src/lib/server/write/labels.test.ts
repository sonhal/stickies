/**
 * Label management: what the browser may ask for, where it may ask for it, and what reaches GitLab.
 * GitLab (REST, through fetch) and the board cache are stubs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectRef } from '$lib/fields/types';
import type { Session } from '../session';

const h = vi.hoisted(() => ({ loadBoard: vi.fn(), invalidateSchemas: vi.fn() }));
vi.mock('../config', () => ({ serverConfig: () => ({ writeRatePerMinute: 1000, gitlabUrl: 'https://gitlab.test', group: 'acme/platform', kioskEdit: true }) }));
vi.mock('../gitlab/load', () => ({ loadBoard: h.loadBoard, invalidateSchemas: h.invalidateSchemas }));

import {
	executeLabelCreate,
	executeLabelDelete,
	executeLabelUpdate,
	fetchOwnLabels,
	labelNamespaces,
	labelsPath,
	normalizeRestLabel,
	planLabelCreate,
	planLabelDelete,
	planLabelUpdate,
	readLabels
} from './labels';
import { restErrorMessage } from '../gitlab/client';
import { _resetLimiter } from './guard';
import { DELETE, PATCH, POST } from '../../../routes/api/labels/+server';

const projects: ProjectRef[] = [
	// As normalizeSchema builds them: a project's id is its full path
	{ id: 'acme/platform/web', name: 'Web', fullPath: 'acme/platform/web', url: null },
	{ id: 'acme/platform/api', name: 'API', fullPath: 'acme/platform/api', url: null }
];
const ns = labelNamespaces('acme/platform', projects);
const user: Session = { v: 1, kind: 'user', user: { id: 7, username: 'a', name: 'A' }, accessToken: 't', refreshToken: 'r', expiresAt: 0, issuedAt: 0 };
const kiosk: Session = { v: 1, kind: 'kiosk', issuedAt: 0 };

describe('labelNamespaces and labelsPath', () => {
	it('lists the group first, then the board’s projects by name', () => {
		expect(ns.map((n) => n.key)).toEqual(['group', 'acme/platform/api', 'acme/platform/web']);
		expect(ns[0]).toEqual({ key: 'group', kind: 'group', name: 'platform', fullPath: 'acme/platform' });
	});

	it('encodes the full path as one id', () => {
		expect(labelsPath(ns[0])).toBe('/groups/acme%2Fplatform/labels');
		expect(labelsPath(ns[1], 42)).toBe('/projects/acme%2Fplatform%2Fapi/labels/42');
	});
});

describe('normalizeRestLabel', () => {
	it('keeps what the page shows', () => {
		expect(normalizeRestLabel({ id: 5, name: 'bug', color: '#dc143c', text_color: '#FFFFFF', description: 'Broken', open_issues_count: 3 })).toEqual({
			id: 5,
			name: 'bug',
			color: '#dc143c',
			textColor: '#FFFFFF',
			description: 'Broken',
			openIssues: 3
		});
	});

	it('never passes on a colour that is not hex', () => {
		const l = normalizeRestLabel({ id: 5, name: 'x', color: 'javascript:alert(1)', text_color: 'red;background:url(x)' });
		expect(l?.color).toBe('#808080');
		expect(l?.textColor).toMatch(/^#[0-9a-f]{6}$/i);
	});

	it('drops malformed labels', () => {
		for (const raw of [null, {}, { id: '5', name: 'x' }, { id: 0, name: 'x' }, { id: 1.5, name: 'x' }, { id: 5 }])
			expect(normalizeRestLabel(raw as never), JSON.stringify(raw)).toBeNull();
	});
});

describe('planLabelCreate', () => {
	it('accepts a name, hex colour and description in a namespace on the board', () => {
		expect(planLabelCreate({ namespace: 'group', name: '  area::data ', color: '#8f6fd6', description: ' Data work ' }, ns)).toEqual({
			ok: true,
			ns: ns[0],
			body: { name: 'area::data', color: '#8f6fd6', description: 'Data work' }
		});
		expect(planLabelCreate({ namespace: 'acme/platform/api', name: 'flaky', color: '#abc' }, ns)).toMatchObject({
			ok: true,
			ns: { fullPath: 'acme/platform/api' },
			body: { name: 'flaky', color: '#abc' }
		});
	});

	it('refuses a project that is not on the viewer’s board with 404', () => {
		expect(planLabelCreate({ namespace: 'acme/platform/elsewhere', name: 'x', color: '#ffffff' }, ns)).toMatchObject({ ok: false, status: 404 });
		// Only exact paths of the board's projects: anything path-like but different is "not on your board"
		for (const namespace of ['acme/platform/api/../../other', 'acme/platform/API', 'acme/platform/api/sub'])
			expect(planLabelCreate({ namespace, name: 'x', color: '#ffffff' }, ns), namespace).toMatchObject({ ok: false, status: 404 });
	});

	it('refuses bad names with a reason', () => {
		expect(planLabelCreate({ namespace: 'group', name: '   ', color: '#ffffff' }, ns)).toMatchObject({ ok: false, status: 400, error: 'A label needs a name' });
		expect(planLabelCreate({ namespace: 'group', name: 'a'.repeat(256), color: '#ffffff' }, ns)).toMatchObject({ ok: false, status: 400 });
		expect(planLabelCreate({ namespace: 'group', name: 'two\nlines', color: '#ffffff' }, ns)).toMatchObject({ ok: false, status: 400 });
	});

	it('refuses anything else with 400', () => {
		for (const body of [
			{ namespace: 'group', name: 'x', color: 'red' },
			{ namespace: 'group', name: 'x', color: 'javascript:alert(1)' },
			{ namespace: 'group', name: 'x', color: '#12345' },
			{ namespace: 'group', name: 'x' },
			{ namespace: 'gid://gitlab/Project/21', name: 'x', color: '#ffffff' },
			{ namespace: 'acme', name: 'x', color: '#ffffff' },
			{ namespace: '/acme/platform/api', name: 'x', color: '#ffffff' },
			{ namespace: 'group', name: 'x', color: '#ffffff', priority: 1 },
			{ namespace: 'group', name: 'x', color: '#ffffff', description: 'd'.repeat(1001) },
			{ namespace: 'group', name: 5, color: '#ffffff' },
			null,
			'nope'
		])
			expect(planLabelCreate(body, ns), JSON.stringify(body)).toMatchObject({ ok: false, status: 400 });
	});
});

describe('planLabelUpdate', () => {
	it('sends only what changed, with GitLab’s new_name', () => {
		expect(planLabelUpdate({ namespace: 'group', labelId: 301, name: ' defect ' }, ns)).toEqual({ ok: true, ns: ns[0], labelId: 301, body: { new_name: 'defect' } });
		expect(planLabelUpdate({ namespace: 'group', labelId: 301, color: '#000000', description: '' }, ns)).toMatchObject({ body: { color: '#000000', description: '' } });
	});

	it('refuses an empty change, a bad id and a bad name', () => {
		expect(planLabelUpdate({ namespace: 'group', labelId: 301 }, ns)).toMatchObject({ ok: false, status: 400, error: 'Nothing to change' });
		expect(planLabelUpdate({ namespace: 'group', labelId: 301, name: '' }, ns)).toMatchObject({ ok: false, status: 400 });
		for (const labelId of ['301', 0, -1, 1.5, 'gid://gitlab/GroupLabel/301'])
			expect(planLabelUpdate({ namespace: 'group', labelId, name: 'x' }, ns), String(labelId)).toMatchObject({ ok: false, status: 400 });
	});
});

describe('planLabelDelete', () => {
	it('takes a namespace and a numeric id only', () => {
		expect(planLabelDelete({ namespace: 'acme/platform/web', labelId: 7 }, ns)).toEqual({ ok: true, ns: ns[2], labelId: 7 });
		expect(planLabelDelete({ namespace: 'group', labelId: 7, name: 'x' }, ns)).toMatchObject({ ok: false, status: 400 });
		expect(planLabelDelete({ namespace: 'other/project', labelId: 7 }, ns)).toMatchObject({ ok: false, status: 404 });
	});
});

describe('restErrorMessage', () => {
	it('turns GitLab’s validation answers into one line', () => {
		expect(restErrorMessage({ message: { title: ['has already been taken'] } })).toBe('title has already been taken');
		expect(restErrorMessage({ message: { color: ['must be a valid color code'], title: ['is invalid'] } })).toBe('color must be a valid color code; title is invalid');
		expect(restErrorMessage({ message: 'Label already exists' })).toBe('Label already exists');
		expect(restErrorMessage({ error: 'name is missing' })).toBe('name is missing');
		expect(restErrorMessage({ message: 'a\u0000b\nc' })).toBe('a b c');
		expect(restErrorMessage({ message: 'x'.repeat(500) })).toHaveLength(200);
		expect(restErrorMessage(null)).toBeNull();
		expect(restErrorMessage({})).toBeNull();
	});
});

// ---- Against a stub GitLab -------------------------------------------------------------------------

interface Call {
	method: string;
	url: string;
	body: unknown;
	auth: string | null;
}

/** A stub REST GitLab with labels per path. `reply` overrides the answer to a write. */
function gitlab(own: Record<string, object[]>, reply?: (c: Call) => { status: number; body?: unknown } | undefined) {
	const calls: Call[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init: { method: string; body?: string; headers: Record<string, string> }) => {
			const c: Call = { method: init.method, url, body: init.body ? JSON.parse(init.body) : undefined, auth: init.headers.Authorization ?? null };
			calls.push(c);
			const out = reply?.(c) ?? { status: 200, body: undefined };
			let status = out.status;
			let body = out.body;
			if (init.method === 'GET') {
				const path = decodeURIComponent(new URL(url).pathname.replace(/^\/api\/v4\/(groups|projects)\//, '').replace(/\/labels$/, ''));
				body = own[path] ?? [];
				status = 200;
			} else if (body === undefined && init.method !== 'DELETE') body = { id: 1, name: 'x', color: '#ffffff' };
			const text = body === undefined ? '' : JSON.stringify(body);
			return { ok: status < 400, status, headers: new Headers(), text: async () => text };
		})
	);
	return calls;
}

const groupLabels = [
	{ id: 301, name: 'bug', color: '#dc143c', open_issues_count: 2 },
	{ id: 302, name: 'area::backend', color: '#6699cc' }
];
const apiLabels = [
	{ id: 601, name: 'flaky', color: '#ed9121', is_project_label: true },
	{ id: 301, name: 'bug', color: '#dc143c', is_project_label: false }
];

beforeEach(() => {
	h.loadBoard.mockReset().mockResolvedValue({ problem: null, stale: false, items: [], registry: { projects } });
	h.invalidateSchemas.mockReset();
	_resetLimiter();
});
afterEach(() => vi.unstubAllGlobals());

describe('fetchOwnLabels', () => {
	it('asks for the namespace’s own labels only, and leaves out inherited ones', async () => {
		const calls = gitlab({ 'acme/platform/api': apiLabels });
		const { labels } = await fetchOwnLabels({ gitlabUrl: 'https://gitlab.test' } as never, { kind: 'oauth', token: 't' }, ns[1]);
		expect(labels.map((l) => l.name)).toEqual(['flaky']);
		const q = new URL(calls[0].url).searchParams;
		expect(q.get('include_ancestor_groups')).toBe('false');
		expect(calls[0].auth).toBe('Bearer t');
	});

	it('follows x-next-page', async () => {
		let n = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				n++;
				const headers = new Headers(n < 3 ? { 'x-next-page': String(n + 1) } : {});
				return { ok: true, status: 200, headers, text: async () => JSON.stringify([{ id: n, name: `l${n}`, color: '#ffffff' }]) };
			})
		);
		const { labels, capped } = await fetchOwnLabels({ gitlabUrl: 'https://gitlab.test' } as never, { kind: 'oauth', token: 't' }, ns[0]);
		expect(labels).toHaveLength(3);
		expect(capped).toBe(false);
	});
});

describe('reading labels', () => {
	it('answers with the namespaces and the group’s labels', async () => {
		gitlab({ 'acme/platform': groupLabels });
		const res = await readLabels(user, null);
		const body = await res.json();
		expect(res.status).toBe(200);
		expect(body.namespace).toBe('group');
		expect(body.namespaces).toHaveLength(3);
		expect(body.labels.map((l: { name: string }) => l.name)).toEqual(['area::backend', 'bug']);
	});

	it('is for signed-in users only: never the kiosk', async () => {
		const calls = gitlab({});
		expect((await readLabels(kiosk, null)).status).toBe(403);
		expect((await readLabels(null, null)).status).toBe(401);
		expect(calls).toHaveLength(0);
	});

	it('refuses a namespace that is not on the board', async () => {
		gitlab({});
		expect((await readLabels(user, 'acme/platform/elsewhere')).status).toBe(404);
	});
});

describe('writing labels', () => {
	it('creates a group label, then marks every viewer’s schema out of date', async () => {
		const calls = gitlab({}, (c) => (c.method === 'POST' ? { status: 201, body: { id: 307, name: 'tech debt', color: '#e2a03f', text_color: '#1F1E1C' } } : undefined));
		const res = await executeLabelCreate(user, { namespace: 'group', name: 'tech debt', color: '#e2a03f' });
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ ok: true, label: { id: 307, name: 'tech debt' } });
		expect(calls.at(-1)).toMatchObject({ method: 'POST', url: 'https://gitlab.test/api/v4/groups/acme%2Fplatform/labels', body: { name: 'tech debt', color: '#e2a03f' } });
		expect(h.invalidateSchemas).toHaveBeenCalledOnce();
	});

	it('renames a project’s own label with PUT new_name', async () => {
		const calls = gitlab({ 'acme/platform/api': apiLabels }, (c) => (c.method === 'PUT' ? { status: 200, body: { id: 601, name: 'flaky test', color: '#ed9121' } } : undefined));
		const res = await executeLabelUpdate(user, { namespace: 'acme/platform/api', labelId: 601, name: 'flaky test' });
		expect(res.status).toBe(200);
		expect(calls.at(-1)).toMatchObject({ method: 'PUT', url: 'https://gitlab.test/api/v4/projects/acme%2Fplatform%2Fapi/labels/601', body: { new_name: 'flaky test' } });
		expect(h.invalidateSchemas).toHaveBeenCalledOnce();
	});

	it('won’t change a group label through a project, or another group’s label', async () => {
		const calls = gitlab({ 'acme/platform/api': apiLabels, 'acme/platform': groupLabels });
		// 301 is inherited by the project, not its own
		expect((await executeLabelUpdate(user, { namespace: 'acme/platform/api', labelId: 301, name: 'x' })).status).toBe(404);
		expect((await executeLabelDelete(user, { namespace: 'acme/platform/api', labelId: 301 })).status).toBe(404);
		// 999 isn't one of the group's
		expect((await executeLabelDelete(user, { namespace: 'group', labelId: 999 })).status).toBe(404);
		expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
		expect(h.invalidateSchemas).not.toHaveBeenCalled();
	});

	it('deletes a group label', async () => {
		const calls = gitlab({ 'acme/platform': groupLabels }, (c) => (c.method === 'DELETE' ? { status: 204 } : undefined));
		const res = await executeLabelDelete(user, { namespace: 'group', labelId: 301 });
		expect(await res.json()).toEqual({ ok: true, deleted: 301 });
		expect(calls.at(-1)).toMatchObject({ method: 'DELETE', url: 'https://gitlab.test/api/v4/groups/acme%2Fplatform/labels/301' });
		expect(h.invalidateSchemas).toHaveBeenCalledOnce();
	});

	it('passes on GitLab’s reason for a refused name, and maps permissions to 403', async () => {
		gitlab({}, (c) => (c.method === 'POST' ? { status: 409, body: { message: 'Label already exists' } } : undefined));
		const taken = await executeLabelCreate(user, { namespace: 'group', name: 'bug', color: '#ffffff' });
		expect(taken.status).toBe(422);
		expect((await taken.json()).error).toBe('GitLab rejected the change: Label already exists');

		gitlab({}, (c) => (c.method === 'POST' ? { status: 403, body: { message: '403 Forbidden' } } : undefined));
		const denied = await executeLabelCreate(user, { namespace: 'group', name: 'new', color: '#ffffff' });
		expect(denied.status).toBe(403);
		expect((await denied.json()).error).toBe("You don't have permission to do that in GitLab.");
		expect(h.invalidateSchemas).not.toHaveBeenCalled();
	});

	it('refuses the kiosk without calling GitLab', async () => {
		const calls = gitlab({});
		expect((await executeLabelCreate(kiosk, { namespace: 'group', name: 'x', color: '#ffffff' })).status).toBe(403);
		expect(calls).toHaveLength(0);
	});
});

describe('the /api/labels route', () => {
	const req = (method: string, body: unknown, origin = 'http://board.test') =>
		new Request('http://board.test/api/labels', { method, headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });
	const event = (request: Request, session: Session | null) => ({ request, locals: { session }, url: new URL(request.url) }) as never;

	it('refuses a cross-site write before anything else', async () => {
		const calls = gitlab({});
		const res = await POST(event(req('POST', { namespace: 'group', name: 'x', color: '#ffffff' }, 'https://evil.test'), user));
		expect(res.status).toBe(403);
		expect(calls).toHaveLength(0);
	});

	it('refuses the kiosk even with KIOSK_EDIT on', async () => {
		const calls = gitlab({});
		for (const [handler, method] of [[POST, 'POST'], [PATCH, 'PATCH'], [DELETE, 'DELETE']] as const) {
			const res = await handler(event(req(method, { namespace: 'group', labelId: 1, name: 'x', color: '#ffffff' }), kiosk));
			expect(res.status, method).toBe(403);
		}
		expect(calls).toHaveLength(0);
	});

	it('runs a same-origin write for a signed-in user', async () => {
		gitlab({}, (c) => (c.method === 'POST' ? { status: 201, body: { id: 9, name: 'x', color: '#ffffff' } } : undefined));
		const res = await POST(event(req('POST', { namespace: 'group', name: 'x', color: '#ffffff' }), user));
		expect(res.status).toBe(200);
	});
});
