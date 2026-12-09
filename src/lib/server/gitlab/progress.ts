/**
 * How long an item has been In progress, for the tally marks on the sticky notes.
 *
 * GitLab's status widget has no "since" date, but every status change adds a system note to the
 * item's activity ("set status to **In progress**"). For the items the board asks about (those in an
 * In progress category status now) we read that activity and find when the current stretch in the
 * category began: moving between In progress statuses (In progress → In review) doesn't restart it;
 * leaving the category (To do, Done…) does.
 *
 * The note wording isn't a stable API, so the parser only relies on the word "status" followed by a
 * status name the board knows. No match → null, and the note shows no marks rather than a guess.
 *
 * Results are cached per item and status (a status change asks again), shared between viewers: the
 * route only answers for items on the viewer's own board.
 */
import type { OptionDef } from '$lib/fields/types';
import type { Session } from '../session';
import { serverConfig } from '../config';
import { credentialFor, graphql } from './client';
import { STATUS_HISTORY_MAX, STATUS_HISTORY_QUERY } from './queries';

export interface ActivityNote {
	body: string;
	createdAt: string;
	system: boolean;
}

/** The status a system note set, if it's a status change: the status name that comes last after "status". */
export function statusSetBy(body: string, statuses: OptionDef[]): OptionDef | null {
	const at = body.search(/\bstatus\b/i);
	if (at === -1) return null;
	const tail = body
		.slice(at + 6)
		.replace(/[*_`]/g, '')
		.toLowerCase();
	let best: { o: OptionDef; pos: number } | null = null;
	for (const o of statuses) {
		const label = o.label.toLowerCase();
		const pos = tail.lastIndexOf(label);
		if (pos === -1) continue;
		// "from To do to In progress": the later name is the new status; at the same spot, the longer name
		if (!best || pos > best.pos || (pos === best.pos && label.length > best.o.label.length)) best = { o, pos };
	}
	return best?.o ?? null;
}

/** When the item's current stretch in the In progress category began, or null if its activity doesn't say. */
export function inProgressSince(notes: ActivityNote[], statuses: OptionDef[]): string | null {
	let since: string | null = null;
	const sorted = notes.filter((n) => n.system).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
	for (const n of sorted) {
		const o = statusSetBy(n.body, statuses);
		if (!o) continue;
		if (o.category === 'inProgress') since ??= n.createdAt;
		else since = null;
	}
	return since;
}

interface RawHistory {
	workItem: {
		widgets?: { discussions?: { nodes?: ({ notes?: { nodes?: (ActivityNote | null)[] } } | null)[] } }[];
	} | null;
}

const cache = new Map<string, { since: string | null; at: number }>();
/** Long enough to cover a standup; a status change is a new key anyway. */
const TTL_MS = 30 * 60_000;
const CACHE_MAX = 2000;

async function readSince(session: Session, id: string, statuses: OptionDef[]): Promise<string | null> {
	const cfg = serverConfig();
	const { data } = await graphql<RawHistory>(cfg, credentialFor(session, cfg), STATUS_HISTORY_QUERY, { id, last: STATUS_HISTORY_MAX });
	const notes = (data.workItem?.widgets ?? [])
		.flatMap((w) => w.discussions?.nodes ?? [])
		.flatMap((d) => d?.notes?.nodes ?? [])
		.filter((n): n is ActivityNote => !!n && typeof n.body === 'string' && typeof n.createdAt === 'string');
	return inProgressSince(notes, statuses);
}

/** For each item id (with its current status id): since when it has been In progress. A few at a time. */
export async function progressSince(
	session: Session,
	items: { id: string; statusId: string }[],
	statuses: OptionDef[]
): Promise<Record<string, string | null>> {
	const out: Record<string, string | null> = {};
	const todo: typeof items = [];
	const now = Date.now();
	for (const i of items) {
		const hit = cache.get(`${i.id}|${i.statusId}`);
		if (hit && now - hit.at < TTL_MS) out[i.id] = hit.since;
		else todo.push(i);
	}
	const run = async () => {
		for (let i = todo.shift(); i; i = todo.shift()) {
			try {
				const since = await readSince(session, i.id, statuses);
				out[i.id] = since;
				if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
				cache.set(`${i.id}|${i.statusId}`, { since, at: Date.now() });
			} catch (err) {
				// One item's history failing shouldn't cost the others theirs: no marks for it
				console.warn('[progress]', i.id, err instanceof Error ? err.message : err);
				out[i.id] = null;
			}
		}
	};
	await Promise.all([run(), run(), run(), run()]);
	return out;
}
