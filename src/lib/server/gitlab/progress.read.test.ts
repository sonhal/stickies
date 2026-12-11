/**
 * progressSince against a mocked GitLab: which query it sends, and the fallback for GitLab before
 * 18.4 (no `sort` on discussions).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STATUS } from '$lib/testing/factory';
import type { Session } from '../session';

const h = vi.hoisted(() => ({ graphql: vi.fn() }));
vi.mock('../config', () => ({ serverConfig: () => ({ gitlabUrl: 'http://gitlab.test' }) }));
vi.mock('./client', async (orig) => ({ ...(await orig<typeof import('./client')>()), graphql: h.graphql, credentialFor: () => ({ kind: 'oauth', token: 't' }) }));

const statuses = STATUS.options!;
const session = {} as Session;
const note = (body: string, createdAt: string) => ({ id: 'n', body, createdAt, system: true });
const page = (notes: ReturnType<typeof note>[], pageInfo?: { hasNextPage: boolean; endCursor: string }) => ({
	data: { workItem: { id: 'w', widgets: [{ type: 'STATUS' }, { type: 'NOTES', discussions: { pageInfo, nodes: notes.map((n) => ({ id: 'd', notes: { nodes: [n] } })) } }] } },
	errors: []
});

let n = 0;
const item = () => ({ id: `gid://gitlab/WorkItem/${++n}`, statusId: 's-doing' });

describe('progressSince', () => {
	beforeEach(() => {
		h.graphql.mockReset();
		vi.resetModules(); // forget what the last test learnt about sort support
	});

	it('reads the newest activity first, with first + sort (discussions takes no `last`)', async () => {
		const { progressSince } = await import('./progress');
		h.graphql.mockResolvedValue(page([note('set status to **In progress**', '2026-11-15T10:00:00Z'), note('set status to **To do**', '2026-11-01T10:00:00Z')]));
		const i = item();
		expect(await progressSince(session, [i], statuses)).toEqual({ [i.id]: '2026-11-15T10:00:00Z' });
		const [, , query, vars] = h.graphql.mock.calls[0];
		expect(query).toContain('sort: CREATED_DESC');
		expect(query).not.toMatch(/\blast\b/);
		expect(vars).toEqual({ id: i.id, first: 100 });
	});

	it('on a GitLab that rejects sort, pages through the activity oldest first', async () => {
		const { progressSince } = await import('./progress');
		const { GitLabError } = await import('./client');
		h.graphql
			.mockRejectedValueOnce(new GitLabError("GitLab rejected the board's query.", 422))
			.mockResolvedValueOnce(page([note('set status to **In progress**', '2026-11-01T10:00:00Z')], { hasNextPage: true, endCursor: 'c1' }))
			.mockResolvedValueOnce(page([note('set status to **To do**', '2026-11-10T10:00:00Z'), note('set status to **In progress**', '2026-11-15T10:00:00Z')], { hasNextPage: false, endCursor: 'c2' }));
		const i = item();
		expect(await progressSince(session, [i], statuses)).toEqual({ [i.id]: '2026-11-15T10:00:00Z' });
		expect(h.graphql.mock.calls.map((c) => c[3].after ?? null)).toEqual([null, null, 'c1']);
		expect(h.graphql.mock.calls[1][2]).not.toContain('sort:');

		// Remembered: the next item goes straight to the fallback
		h.graphql.mockResolvedValueOnce(page([note('set status to **In progress**', '2026-12-01T10:00:00Z')], { hasNextPage: false, endCursor: 'c' }));
		const j = item();
		expect(await progressSince(session, [j], statuses)).toEqual({ [j.id]: '2026-12-01T10:00:00Z' });
		expect(h.graphql).toHaveBeenCalledTimes(4);
	});

	it('a permission or network error is not taken for an old GitLab', async () => {
		const { progressSince } = await import('./progress');
		const { GitLabError } = await import('./client');
		h.graphql.mockRejectedValue(new GitLabError('GitLab refused the request (permissions).', 403));
		const i = item();
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(await progressSince(session, [i], statuses)).toEqual({ [i.id]: null });
		expect(h.graphql).toHaveBeenCalledTimes(1);
	});
});
