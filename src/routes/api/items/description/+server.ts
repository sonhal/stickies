import { serverConfig } from '$lib/server/config';
import { loadBoard } from '$lib/server/gitlab/load';
import { descriptionVersion, fetchDescription } from '$lib/server/write/description';
import { answer, guarded, ITEM_ID, NOT_ON_BOARD, refuse } from '$lib/server/write/respond';
import { DESCRIPTION_MAX } from '$lib/server/write/validate';
import type { RequestHandler } from './$types';

/**
 * GET ?id=<work item gid> → { ok, description, version, editable } for the description editor.
 * Signed-in users, and the kiosk when KIOSK_EDIT is on. Only for items on the viewer's own board,
 * like every write.
 */
export const GET: RequestHandler = async ({ locals, url }) => {
	const session = locals.session;
	if (!session) return refuse('Not signed in', 401);
	if (session.kind === 'kiosk' && !serverConfig().kioskEdit) return refuse('The kiosk screen is read-only', 403);
	const id = url.searchParams.get('id') ?? '';
	if (!ITEM_ID.test(id)) return refuse('Invalid request', 400);

	const board = await loadBoard(session);
	if (!board.items.some((i) => i.id === id)) return refuse(NOT_ON_BOARD, 404);
	return guarded('[description]', 'Unexpected error while loading the description.', async () => {
		const description = await fetchDescription(session, id);
		return answer({ ok: true, description, version: descriptionVersion(description), editable: description.length <= DESCRIPTION_MAX });
	});
};
