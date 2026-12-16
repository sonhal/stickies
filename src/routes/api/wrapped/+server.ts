import { ConfigError } from '$lib/server/config';
import { GitLabError } from '$lib/server/gitlab/client';
import { loadWrapped, validYear } from '$lib/server/gitlab/wrapped';
import { answer, gitlabRefusal, refuse } from '$lib/server/write/respond';
import type { RequestHandler } from './$types';

/**
 * GET ?year=YYYY → the team's year in review (WrappedData) for the /wrapped page. Read-only, like
 * /api/board: the kiosk may call it too. hooks.server.ts answers 401 when there is no session.
 */
export const GET: RequestHandler = async ({ locals, url }) => {
	if (!locals.session) return refuse('Not signed in', 401);
	const year = validYear(url.searchParams.get('year'));
	if (year === null) return refuse('No such year', 404);
	try {
		return answer({ ok: true, wrapped: await loadWrapped(locals.session, year) });
	} catch (err) {
		if (err instanceof GitLabError) {
			const { error, status } = gitlabRefusal(err);
			return refuse(error, status);
		}
		if (err instanceof ConfigError) return refuse(err.message, 500);
		console.error('[wrapped]', err);
		return refuse('Unexpected error while loading the year.', 500);
	}
};
