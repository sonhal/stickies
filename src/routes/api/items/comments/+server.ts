import { writeRoute } from '$lib/server/write/respond';
import { executeComment, executeDeleteComment, executeEditComment, readComments } from '$lib/server/write/comments';
import type { RequestHandler } from './$types';

/**
 * Comments on one item. See src/lib/server/write/comments.ts.
 *   GET    ?id=<work item gid>               → { ok, threads, more }, oldest first (the kiosk too, without internal notes)
 *   POST   { itemId, body, discussionId? }   → adds a comment, or a reply to a thread
 *   PATCH  { itemId, noteId, body }          → edits a comment
 *   DELETE { itemId, noteId }                → deletes a comment
 * Writes: signed-in users, and the kiosk when KIOSK_EDIT is on (as GITLAB_TOKEN's user).
 */
export const GET: RequestHandler = async ({ locals, url }) => readComments(locals.session, url.searchParams.get('id') ?? '');

export const POST = writeRoute(executeComment, { kiosk: true });
export const PATCH = writeRoute(executeEditComment, { kiosk: true });
export const DELETE = writeRoute(executeDeleteComment, { kiosk: true });
