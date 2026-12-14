import { serverConfig } from '$lib/server/config';
import { guardWrite, writeLimiter } from '$lib/server/write/guard';
import { reply } from '$lib/server/write/execute';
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

const write =
	(run: typeof executeLabelCreate): RequestHandler =>
	async ({ request, locals, url }) => {
		const cfg = serverConfig();
		// kioskEdit is passed as false: a kiosk session gets the guard's "read-only" answer
		const g = await guardWrite(request, locals.session, url.origin, writeLimiter(cfg.writeRatePerMinute), false);
		if (!g.ok) return reply({ ok: false, error: g.error }, g.status);
		return run(locals.session!, g.body);
	};

export const POST = write(executeLabelCreate);
export const PATCH = write(executeLabelUpdate);
export const DELETE = write(executeLabelDelete);
