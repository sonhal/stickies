/**
 * Runs a validated write against GitLab with the user's own token, then updates the viewer's
 * cache entry in place (no full refetch). GitLab still enforces permissions.
 */
import { json } from '@sveltejs/kit';
import type { WorkItem } from '$lib/fields/types';
import { serverConfig } from '../config';
import type { Session } from '../session';
import { credentialFor, GitLabError, graphql } from '../gitlab/client';
import { capabilitiesFor, loadBoard, updateCachedItem } from '../gitlab/load';
import { mutationOutcome } from '../gitlab/mutations';
import type { RawWorkItem } from '../gitlab/normalize';
import { createWorkItemMutation, updateWorkItemMutation } from '../gitlab/queries';
import { missingAfterCreate, planCreate, planFollowUp, planUpdate } from './validate';
import { descriptionVersion, fetchDescription } from './description';

interface Payload {
	errors?: string[] | null;
	workItem?: RawWorkItem | null;
}

/** `warning`: saved, but not everything asked for (a create whose follow-up update failed) */
export type WriteResponse = { ok: true; item: WorkItem; warning?: string } | { ok: false; error: string };

const reply = (body: WriteResponse, status = 200) => json(body, { status, headers: { 'cache-control': 'no-store' } });

type Outcome = { ok: true; item: WorkItem } | { ok: false; error: string; status: number };

/** One mutation with the viewer's own token; GitLab's returned item goes into the viewer's cache. */
async function mutate(session: Session, kind: 'update' | 'create', input: Record<string, unknown>): Promise<Outcome> {
	const cfg = serverConfig();
	const caps = await capabilitiesFor(session);
	const doc = kind === 'update' ? updateWorkItemMutation(caps) : createWorkItemMutation(caps);
	try {
		const { data, errors: topLevel } = await graphql<Record<string, Payload | null>>(cfg, credentialFor(session, cfg), doc, { input });
		const outcome = mutationOutcome(data[kind === 'update' ? 'workItemUpdate' : 'workItemCreate'], topLevel);
		if (!outcome.ok) {
			console.warn(`[write] ${kind} rejected by GitLab:`, outcome.log);
			return { ok: false, error: outcome.error, status: outcome.status };
		}
		const item = updateCachedItem(session, outcome.workItem);
		if (!item) return { ok: false, error: 'GitLab answered, but the result could not be read.', status: 502 };
		return { ok: true, item };
	} catch (err) {
		if (err instanceof GitLabError) {
			const status = err.status === 401 ? 401 : err.status === 403 ? 403 : 502;
			const error =
				err.status === 401
					? 'GitLab no longer accepts your sign-in. Please sign in again.'
					: err.status === 403
						? "You don't have permission to change this in GitLab."
						: err.message;
			return { ok: false, error, status };
		}
		console.error('[write]', err);
		return { ok: false, error: 'Unexpected error while saving.', status: 500 };
	}
}

const answer = (o: Outcome) => (o.ok ? reply({ ok: true, item: o.item }) : reply({ ok: false, error: o.error }, o.status));

async function run(session: Session, kind: 'update' | 'create', input: Record<string, unknown>) {
	return answer(await mutate(session, kind, input));
}

export async function executeUpdate(session: Session, body: unknown) {
	const board = await loadBoard(session);
	if (board.problem && !board.stale) return reply({ ok: false, error: board.problem.message }, 503);
	const plan = planUpdate(body, board.registry, board.items);
	if (!plan.ok) return reply({ ok: false, error: plan.error }, plan.status);
	if (plan.baseVersion) {
		// Don't save over a description someone changed after this editor loaded it
		try {
			const current = await fetchDescription(session, plan.item.id);
			if (descriptionVersion(current) !== plan.baseVersion) {
				return json(
					{ ok: false, conflict: true, error: 'Someone changed this description in GitLab while you were editing. Your text has not been saved.' },
					{ status: 409, headers: { 'cache-control': 'no-store' } }
				);
			}
		} catch (err) {
			if (err instanceof GitLabError) return reply({ ok: false, error: err.message }, [401, 403, 404].includes(err.status) ? err.status : 502);
			throw err;
		}
	}
	return run(session, 'update', plan.input);
}

export async function executeCreate(session: Session, body: unknown) {
	const board = await loadBoard(session);
	if (board.problem && !board.stale) return reply({ ok: false, error: board.problem.message }, 503);
	// The group path comes from the loaded board (GITLAB_GROUP resolved to a path), never from the request.
	const plan = planCreate(body, board.registry, board.items, board.groupLabel);
	if (!plan.ok) return reply({ ok: false, error: plan.error }, plan.status);
	const created = await mutate(session, 'create', plan.input);
	if (!created.ok) return answer(created);
	// Some GitLab versions create the item but skip its custom fields or status without an error:
	// set what's missing with an update, the same write a drag on the board makes.
	const missing = missingAfterCreate(created.item, plan.requested);
	if (!missing.length) return answer(created);
	const names = missing.map((m) => m.field.name).join(', ');
	console.warn(`[write] create skipped ${names}; setting them with an update`);
	const followUp = planFollowUp(board.registry, board.items, created.item, missing);
	const updated = followUp.ok ? await mutate(session, 'update', followUp.input) : null;
	if (updated?.ok) return answer(updated);
	const why = updated ? updated.error : followUp.ok ? '' : followUp.error;
	return reply({ ok: true, item: created.item, warning: `Created ${created.item.ref}, but ${names} couldn't be set: ${why}` });
}

export { reply };
