import { json } from '@sveltejs/kit';
import { loadBoard } from '$lib/server/gitlab/load';
import { progressSince } from '$lib/server/gitlab/progress';
import { statusOption } from '$lib/fields/registry';
import type { RequestHandler } from './$types';

const ITEM_ID = /^gid:\/\/gitlab\/WorkItem\/\d+$/;
const IDS_MAX = 80;
const headers = { 'cache-control': 'private, no-store' };

/**
 * GET ?ids=<gid>,<gid>… → { ok, since: { [id]: ISO | null } }: since when each item has been in an
 * In progress category status, from its activity (src/lib/server/gitlab/progress.ts). Only items on the
 * viewer's own board that are In progress now; others are left out. Signed-in users and the kiosk.
 */
export const GET: RequestHandler = async ({ locals, url }) => {
	const session = locals.session;
	if (!session) return json({ ok: false, error: 'Not signed in' }, { status: 401, headers });
	const ids = (url.searchParams.get('ids') ?? '').split(',').filter(Boolean);
	if (ids.length > IDS_MAX || !ids.every((i) => ITEM_ID.test(i))) return json({ ok: false, error: 'Invalid request' }, { status: 400, headers });

	const board = await loadBoard(session);
	const statusField = board.registry.fields.find((f) => f.key === 'native:status');
	const byId = new Map(board.items.map((i) => [i.id, i]));
	const wanted = ids.flatMap((id) => {
		const item = byId.get(id);
		const st = item ? statusOption(board.registry, item) : null;
		return item && st?.category === 'inProgress' ? [{ id, statusId: st.id }] : [];
	});
	const since = statusField?.options ? await progressSince(session, wanted, statusField.options) : {};
	return json({ ok: true, since }, { headers });
};
