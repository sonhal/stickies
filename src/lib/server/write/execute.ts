/**
 * Runs a validated write against GitLab with the user's own token, then updates the viewer's
 * cache entry in place (no full refetch). GitLab still enforces permissions.
 */
import type { WorkItem } from '$lib/fields/types';
import { serverConfig } from '../config';
import type { Session } from '../session';
import { credentialFor, GitLabError, graphql } from '../gitlab/client';
import { capabilitiesFor, updateCachedItem } from '../gitlab/load';
import { mutationOutcome } from '../gitlab/mutations';
import type { RawWorkItem } from '../gitlab/normalize';
import { createWorkItemMutation, updateWorkItemMutation } from '../gitlab/queries';
import { missingAfterCreate, planCreate, planFollowUp, planUpdate } from './validate';
import { descriptionVersion, fetchDescription } from './description';
import { answer, boardForWrite, gitlabRefusal, guarded } from './respond';

interface Payload {
	errors?: string[] | null;
	workItem?: RawWorkItem | null;
}

/**
 * `conflict`: a description changed in GitLab after the editor loaded it (409).
 * `warning`: saved, but not everything asked for (a create whose follow-up update failed).
 */
export type WriteResponse =
	| { ok: true; item: WorkItem; warning?: string }
	| { ok: false; error: string; conflict?: true };

const reply = (body: WriteResponse, status = 200) => answer(body, status);

const FORBIDDEN = "You don't have permission to change this in GitLab.";

type Outcome = { ok: true; item: WorkItem } | { ok: false; error: string; status: number };

/** One mutation with the viewer's own token; GitLab's returned item goes into the viewer's cache. */
async function mutate(session: Session, kind: 'update' | 'create', input: Record<string, unknown>): Promise<Outcome> {
	try {
		const cfg = serverConfig();
		const caps = await capabilitiesFor(session);
		const doc = kind === 'update' ? updateWorkItemMutation(caps) : createWorkItemMutation(caps);
		const { data, errors: topLevel } = await graphql<Record<string, Payload | null>>(cfg, credentialFor(session, cfg), doc, { input });
		const outcome = mutationOutcome(data[kind === 'update' ? 'workItemUpdate' : 'workItemCreate'], topLevel);
		if (!outcome.ok) {
			console.warn(`[write] ${kind} rejected by GitLab:`, outcome.log);
			return { ok: false, error: outcome.error, status: outcome.status };
		}
		return { ok: true, item: updateCachedItem(session, outcome.workItem) };
	} catch (err) {
		if (err instanceof GitLabError) return { ok: false, ...gitlabRefusal(err, FORBIDDEN) };
		console.error('[write]', err);
		return { ok: false, error: 'Unexpected error while saving.', status: 500 };
	}
}

const respond = (o: Outcome) => (o.ok ? reply({ ok: true, item: o.item }) : reply({ ok: false, error: o.error }, o.status));

async function run(session: Session, kind: 'update' | 'create', input: Record<string, unknown>) {
	return respond(await mutate(session, kind, input));
}

export async function executeUpdate(session: Session, body: unknown) {
	const b = await boardForWrite(session);
	if (b.error) return b.error;
	const plan = planUpdate(body, b.board.registry, b.board.items);
	if (!plan.ok) return reply({ ok: false, error: plan.error }, plan.status);
	if (!plan.baseVersion) return run(session, 'update', plan.input);
	return guarded('[write]', 'Unexpected error while saving.', async () => {
		// Don't save over a description someone changed after this editor loaded it
		const current = await fetchDescription(session, plan.item.id);
		if (descriptionVersion(current) !== plan.baseVersion) {
			const error = 'Someone changed this description in GitLab while you were editing. Your text has not been saved.';
			return reply({ ok: false, conflict: true, error }, 409);
		}
		return run(session, 'update', plan.input);
	});
}

export async function executeCreate(session: Session, body: unknown) {
	const b = await boardForWrite(session);
	if (b.error) return b.error;
	// The group path comes from the loaded board (GITLAB_GROUP resolved to a path), never from the request.
	const plan = planCreate(body, b.board.registry, b.board.items, b.board.groupLabel);
	if (!plan.ok) return reply({ ok: false, error: plan.error }, plan.status);
	const created = await mutate(session, 'create', plan.input);
	if (!created.ok) return respond(created);
	// Some GitLab versions create the item but skip its custom fields or status without an error:
	// set what's missing with an update, the same write a drag on the board makes.
	const missing = missingAfterCreate(created.item, plan.requested);
	if (!missing.length) return respond(created);
	const names = missing.map((m) => m.field.name).join(', ');
	console.warn(`[write] create skipped ${names}; setting them with an update`);
	const followUp = planFollowUp(b.board.registry, b.board.items, created.item, missing);
	const updated = followUp.ok ? await mutate(session, 'update', followUp.input) : null;
	if (updated?.ok) return respond(updated);
	const why = updated ? updated.error : followUp.ok ? '' : followUp.error;
	return reply({ ok: true, item: created.item, warning: `Created ${created.item.ref}, but ${names} couldn't be set: ${why}` });
}
