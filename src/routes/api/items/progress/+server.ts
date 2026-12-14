import { loadBoard } from '$lib/server/gitlab/load';
import { progressSince } from '$lib/server/gitlab/progress';
import { statusOption } from '$lib/fields/registry';
import { answer, ITEM_ID, refuse } from '$lib/server/write/respond';
import type { RequestHandler } from './$types';

const IDS_MAX = 80;

/**
 * GET ?ids=<gid>,<gid>… → { ok, since: { [id]: ISO | null } }: since when each item has been in an
 * In progress category status, from its activity (src/lib/server/gitlab/progress.ts). Only items on the
 * viewer's own board that are In progress now; others are left out. Signed-in users and the kiosk.
 */
export const GET: RequestHandler = async ({ locals, url }) => {
	const session = locals.session;
	if (!session) return refuse('Not signed in', 401);
	const ids = (url.searchParams.get('ids') ?? '').split(',').filter(Boolean);
	if (ids.length > IDS_MAX || !ids.every((i) => ITEM_ID.test(i))) return refuse('Invalid request', 400);

	const board = await loadBoard(session);
	const statusField = board.registry.fields.find((f) => f.key === 'native:status');
	const byId = new Map(board.items.map((i) => [i.id, i]));
	const wanted = ids.flatMap((id) => {
		const item = byId.get(id);
		const st = item ? statusOption(board.registry, item) : null;
		return item && st?.category === 'inProgress' ? [{ id, statusId: st.id }] : [];
	});
	const since = statusField?.options ? await progressSince(session, wanted, statusField.options) : {};
	return answer({ ok: true, since });
};
