/**
 * What every API route that reads or writes for one viewer shares: the id format, JSON answers that
 * no cache keeps, turning a GitLabError into an answer, the "board must be loaded" check, and the
 * route wrapper that runs guardWrite before a write.
 */
import { json, type RequestHandler } from '@sveltejs/kit';
import type { BoardData } from '$lib/fields/types';
import { serverConfig } from '../config';
import type { Session } from '../session';
import { GitLabError } from '../gitlab/client';
import { loadBoard } from '../gitlab/load';
import { guardWrite, writeLimiter } from './guard';

export { ITEM_ID, ItemIdSchema } from './validate';

/** Issue data is private and per-viewer: never let a browser or proxy cache an answer. */
const headers = { 'cache-control': 'private, no-store' };

/** A JSON answer. `T` lets each module keep its answers to one shape. */
export const answer = <T extends object>(body: T, status = 200) => json(body, { status, headers });

/** `{ ok: false, error }` with that status. */
export const refuse = (error: string, status: number) => answer({ ok: false, error }, status);

export const SIGN_IN_AGAIN = 'GitLab no longer accepts your sign-in. Please sign in again.';
export const NOT_ON_BOARD = 'That item is not on your board (it may have been moved or you lost access)';

/** Statuses passed on as GitLab gave them (409 becomes 422); anything else is a 502. */
const PASSED_ON = new Set([400, 401, 403, 404, 422, 429]);

/**
 * A GitLabError as an answer. `forbidden` replaces GitLab's text for a 403 (e.g. "You don't have
 * permission to delete this in GitLab.").
 */
export function gitlabFailure(err: GitLabError, forbidden?: string): Response {
	const { error, status } = gitlabRefusal(err, forbidden);
	return refuse(error, status);
}

/** What gitlabFailure answers, as data: for a caller that decides itself what to send. */
export function gitlabRefusal(err: GitLabError, forbidden?: string): { error: string; status: number } {
	const status = err.status === 409 ? 422 : PASSED_ON.has(err.status) ? err.status : 502;
	const error = err.status === 401 ? SIGN_IN_AGAIN : err.status === 403 && forbidden ? forbidden : err.message;
	return { error, status };
}

/**
 * Runs `run`; a GitLabError becomes its answer (see gitlabFailure), anything else is logged under
 * `tag` and answered with `unexpected`.
 */
export async function guarded(tag: string, unexpected: string, run: () => Promise<Response>, forbidden?: string): Promise<Response> {
	try {
		return await run();
	} catch (err) {
		if (err instanceof GitLabError) return gitlabFailure(err, forbidden);
		console.error(tag, err);
		return refuse(unexpected, 500);
	}
}

/**
 * The viewer's board, which every write checks its input against. A board that couldn't be loaded
 * (and has no last good copy) answers 503 with the reason.
 */
export async function boardForWrite(session: Session): Promise<{ board: BoardData; error?: undefined } | { error: Response }> {
	const board = await loadBoard(session);
	if (board.problem && !board.stale) return { error: refuse(board.problem.message, 503) };
	return { board };
}

/**
 * A write route: guardWrite first (session, same origin, JSON, rate limit), then `run` with the
 * parsed body. `kiosk`: whether an editing kiosk (KIOSK_EDIT) may make this change at all.
 */
export function writeRoute(run: (session: Session, body: unknown) => Promise<Response>, opts: { kiosk: boolean }): RequestHandler {
	return async ({ request, locals, url }) => {
		const cfg = serverConfig();
		const g = await guardWrite(request, locals.session, url.origin, writeLimiter(cfg.writeRatePerMinute), opts.kiosk && cfg.kioskEdit);
		if (!g.ok) return refuse(g.error, g.status);
		return run(locals.session!, g.body);
	};
}
