import { writeRoute } from '$lib/server/write/respond';
import { executeLabelCreate, executeLabelDelete, executeLabelUpdate, readLabels } from '$lib/server/write/labels';
import type { RequestHandler } from './$types';

/**
 * Labels of the board's group and its projects. See src/lib/server/write/labels.ts.
 *   GET    ?namespace=group|<project full path>                         → { ok, namespaces, namespace, labels, capped }
 *   POST   { namespace, name, color, description? }               → creates a label
 *   PATCH  { namespace, labelId, name?, color?, description? }    → renames / recolours / describes one
 *   DELETE { namespace, labelId }                                 → deletes one (GitLab removes it from every item)
 * Signed-in users only: the kiosk can't manage labels, even with KIOSK_EDIT.
 */
export const GET: RequestHandler = async ({ locals, url }) => readLabels(locals.session, url.searchParams.get('namespace'));

// kiosk: false: a kiosk session gets the guard's "read-only" answer, even with KIOSK_EDIT
export const POST = writeRoute(executeLabelCreate, { kiosk: false });
export const PATCH = writeRoute(executeLabelUpdate, { kiosk: false });
export const DELETE = writeRoute(executeLabelDelete, { kiosk: false });
