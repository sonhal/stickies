/**
 * The per-viewer caches in loadBoard: when the board answers from memory, when it goes back to
 * GitLab, and how Refresh (`fresh`) and a label change (invalidateSchemas) get GitLab's changes on
 * screen without waiting for SCHEMA_CACHE_SECONDS. GitLab is a stub that counts operations.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Session } from '../session';

const cfg = {
	gitlabUrl: 'https://gitlab.example.com',
	group: 'acme/platform',
	labelFilter: undefined,
	cacheMs: 30_000,
	schemaCacheMs: 600_000,
	closedDaysMax: 0,
	itemsMax: 5000,
	itemsMode: 'group'
};
vi.mock('../config', () => ({ serverConfig: () => cfg, ConfigError: class extends Error {} }));

import { _resetCaches, FRESH_MIN_MS, invalidateSchemas, loadBoard, removeCachedItem, updateCachedItem } from './load';
import type { RawWorkItem } from './normalize';

const fixtures = join(__dirname, 'fixtures');
const caps = JSON.parse(readFileSync(join(fixtures, 'capabilities.json'), 'utf8'));
const user: Session = { v: 1, kind: 'user', user: { id: 7, username: 'a', name: 'A' }, accessToken: 't', refreshToken: 'r', expiresAt: 0, issuedAt: 0 };
const other: Session = { ...user, user: { id: 8, username: 'b', name: 'B' } };

/** Stub GitLab. `bug` is the title GitLab currently has for label 301. */
function gitlab() {
	const calls: Record<string, number> = {};
	const state: { bug: string; items: RawWorkItem[]; hold: Promise<void> | null } = { bug: 'bug', items: [], hold: null };
	vi.stubGlobal(
		'fetch',
		vi.fn(async (_url: string, init: { body: string }) => {
			const { query } = JSON.parse(init.body) as { query: string };
			const op = /(?:query|mutation)\s+(\w+)/.exec(query)?.[1] ?? 'unknown';
			calls[op] = (calls[op] ?? 0) + 1;
			let data: unknown;
			if (op === 'BoardCapabilities') data = caps;
			else if (op === 'BoardSchema') {
				const schema = JSON.parse(readFileSync(join(fixtures, 'schema.json'), 'utf8'));
				schema.group.labels.nodes[0].title = state.bug;
				data = schema;
			} else {
				// What GitLab has when the request arrives; `hold` delays only the answer
				const nodes = structuredClone(state.items);
				if (state.hold) await state.hold;
				data = { group: { workItems: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } };
			}
			return { ok: true, status: 200, json: async () => ({ data }) };
		})
	);
	return { calls, state };
}

const labelNames = async (s: Session, opts?: { fresh?: boolean }) =>
	(await loadBoard(s, opts)).registry.fields.find((f) => f.key === 'native:labels')!.options!.map((o) => o.label);

beforeEach(() => {
	_resetCaches();
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('loadBoard caches', () => {
	it('answers from memory within CACHE_SECONDS, and reloads only items after it', async () => {
		const { calls } = gitlab();
		await loadBoard(user);
		await loadBoard(user);
		expect(calls).toMatchObject({ BoardSchema: 1, BoardGroupWorkItems: 1 });
		vi.setSystemTime(Date.now() + cfg.cacheMs);
		await loadBoard(user);
		expect(calls).toMatchObject({ BoardSchema: 1, BoardGroupWorkItems: 2 });
	});

	it('a label renamed in GitLab stays old until the schema cache ends: the bug being fixed', async () => {
		const g = gitlab();
		expect(await labelNames(user)).toContain('bug');
		g.state.bug = 'defect';
		vi.setSystemTime(Date.now() + cfg.cacheMs); // items reload, the schema doesn't
		expect(await labelNames(user)).toContain('bug');
	});
});

describe('Refresh (fresh) goes back to GitLab for items and labels', () => {
	it('shows a label renamed in GitLab at once', async () => {
		const g = gitlab();
		await loadBoard(user);
		g.state.bug = 'defect';
		vi.setSystemTime(Date.now() + FRESH_MIN_MS);
		const names = await labelNames(user, { fresh: true });
		expect(names).toContain('defect');
		expect(names).not.toContain('bug');
		expect(g.calls).toMatchObject({ BoardSchema: 2, BoardGroupWorkItems: 2 });
	});

	it('is throttled: a second Refresh within FRESH_MIN_MS is answered from memory', async () => {
		const { calls } = gitlab();
		await loadBoard(user, { fresh: true });
		vi.setSystemTime(Date.now() + FRESH_MIN_MS - 1);
		await loadBoard(user, { fresh: true });
		expect(calls).toMatchObject({ BoardSchema: 1, BoardGroupWorkItems: 1 });
	});

	it('only reloads the viewer who asked', async () => {
		const g = gitlab();
		await loadBoard(user);
		await loadBoard(other);
		g.state.bug = 'defect';
		vi.setSystemTime(Date.now() + FRESH_MIN_MS);
		expect(await labelNames(user, { fresh: true })).toContain('defect');
		expect(await labelNames(other)).toContain('bug');
	});

	it('a Refresh during a normal load waits for it, then loads the schema again', async () => {
		const g = gitlab();
		await loadBoard(user);
		vi.setSystemTime(Date.now() + cfg.cacheMs); // items stale: a normal load starts
		const normal = loadBoard(user);
		g.state.bug = 'defect';
		const fresh = labelNames(user, { fresh: true });
		await normal;
		expect(await fresh).toContain('defect');
	});
});

describe('invalidateSchemas (a label changed from the board)', () => {
	it('makes every viewer reload the schema on their next load', async () => {
		const g = gitlab();
		await loadBoard(user);
		await loadBoard(other);
		g.state.bug = 'defect';
		vi.setSystemTime(Date.now() + 1);
		invalidateSchemas();
		vi.setSystemTime(Date.now() + 1);
		expect(await labelNames(user)).toContain('defect');
		expect(await labelNames(other)).toContain('defect');
		expect(g.calls.BoardSchema).toBe(4);
		// …and only once: after that the cache is good again
		await loadBoard(user);
		expect(g.calls.BoardSchema).toBe(4);
	});

	it('applies to a load that started in the same millisecond (it may have read the old schema)', async () => {
		const g = gitlab();
		let release!: () => void;
		g.state.hold = new Promise((r) => (release = r));
		// A load starts and reads the schema; its items are still on their way
		const running = loadBoard(user);
		// (Not vi.waitFor: with fake timers it moves the clock, and the point is that it doesn't move)
		while (!g.calls.BoardSchema) await new Promise((r) => setTimeout(r, 1));
		// The label is renamed and the schemas invalidated, all within the same millisecond
		g.state.bug = 'defect';
		invalidateSchemas();
		const next = labelNames(user);
		release();
		await running;
		expect(await next).toContain('defect');
	});

	it('also applies within FRESH_MIN_MS of a Refresh', async () => {
		const g = gitlab();
		await loadBoard(user, { fresh: true });
		g.state.bug = 'defect';
		vi.setSystemTime(Date.now() + 1);
		invalidateSchemas();
		vi.setSystemTime(Date.now() + 1);
		expect(await labelNames(user, { fresh: true })).toContain('defect');
	});
});

describe('a write while a load is running', () => {
	const raw = (id: number, title: string): RawWorkItem => ({
		id: `gid://gitlab/WorkItem/${id}`,
		iid: id,
		title,
		state: 'OPEN',
		createdAt: '2026-11-01T00:00:00Z',
		updatedAt: '2026-11-01T00:00:00Z',
		widgets: []
	});
	const titles = async () => (await loadBoard(user)).items.map((i) => i.title).sort();

	it('is not overwritten in the cache by the older data that load read', async () => {
		const g = gitlab();
		g.state.items = [raw(1, 'Old'), raw(2, 'Doomed')];
		await loadBoard(user);
		vi.setSystemTime(Date.now() + cfg.cacheMs); // items stale: the next load goes to GitLab
		let release!: () => void;
		g.state.hold = new Promise((r) => (release = r));
		const running = loadBoard(user); // reads the items as they are now
		await vi.waitFor(() => expect(g.calls.BoardGroupWorkItems).toBe(2));
		vi.setSystemTime(Date.now() + 1);
		updateCachedItem(user, raw(1, 'New')); // saved from the board meanwhile
		removeCachedItem(user, 'gid://gitlab/WorkItem/2');
		release();
		await running;
		expect(await titles()).toEqual(['New']);
	});
});
